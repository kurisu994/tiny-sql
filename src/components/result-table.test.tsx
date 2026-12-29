import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => React.ReactNode;
  }) => <div>{data.map((item, i) => itemContent(i, item))}</div>,
}));

import { ResultTable } from "@/components/result-table";
import { isMacPlatform } from "@/components/shared/shortcut-manager";
import type { RowSet } from "@/lib/tauri-api";

const rowSet: RowSet = {
  columns: ["id", "name", "note"],
  rows: [
    ["1", "alice", null],
    ["2", "bob", ""],
    ["3", "carol", "hello"],
  ],
  truncated: false,
};

let writeTextMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writeTextMock },
  });
});

describe("ResultTable（R1 多行复制 & 只读检查器）", () => {
  it("支持 Ctrl/Cmd+单击与 Shift+单击多行选中，并通过快捷键复制为 JSON / Markdown / 方言 INSERT", async () => {
    const isMac = isMacPlatform();
    const mod = isMac ? { metaKey: true } : { ctrlKey: true };

    render(
      <ResultTable
        rowSet={rowSet}
        connectionId="c1"
        driver="postgresql"
        schema="public"
        tableName="users"
      />,
    );

    const cell1 = screen.getByTitle("alice");
    const cell3 = screen.getByTitle("carol");

    // 单选第 1 行，再 Ctrl/Cmd+单击第 3 行
    fireEvent.click(cell1);
    fireEvent.click(cell3, mod);
    expect(screen.getByText("已选 2 行")).toBeInTheDocument();

    // 快捷键复制为 JSON（⇧⌘J / Ctrl+Shift+J）
    fireEvent.keyDown(cell3, { key: "j", shiftKey: true, ...mod });
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeTextMock.mock.calls[0][0] as string)).toEqual([
      { id: "1", name: "alice", note: null },
      { id: "3", name: "carol", note: "hello" },
    ]);

    // Shift+单击第 2 行从锚点连选 2..3，再 Cmd/Ctrl+A 全选 1..3 并复制为 INSERT
    fireEvent.click(screen.getByTitle("bob"), { shiftKey: true });
    fireEvent.keyDown(cell3, { key: "a", ...mod });
    expect(screen.getByText("已选 3 行")).toBeInTheDocument();

    fireEvent.keyDown(cell3, { key: "i", shiftKey: true, ...mod });
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(2));
    expect(writeTextMock.mock.calls[1][0]).toBe(
      [
        'INSERT INTO "public"."users" ("id", "name", "note") VALUES (\'1\', \'alice\', NULL);',
        'INSERT INTO "public"."users" ("id", "name", "note") VALUES (\'2\', \'bob\', \'\');',
        'INSERT INTO "public"."users" ("id", "name", "note") VALUES (\'3\', \'carol\', \'hello\');',
      ].join("\n"),
    );

    // 快捷键复制为 Markdown
    fireEvent.keyDown(cell3, { key: "m", shiftKey: true, ...mod });
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(3));
    expect(writeTextMock.mock.calls[2][0]).toContain("| 1 | alice | NULL |");
    expect(writeTextMock.mock.calls[2][0]).toContain("| 2 | bob |  |");
  });

  it("右键菜单保留既有选中行并支持复制到剪贴板", async () => {
    const isMac = isMacPlatform();
    const mod = isMac ? { metaKey: true } : { ctrlKey: true };

    render(
      <ResultTable
        rowSet={rowSet}
        connectionId="c1"
        driver="mysql"
        database="shop"
        tableName="users"
      />,
    );

    const cell1 = screen.getByTitle("alice");
    const cell2 = screen.getByTitle("bob");
    fireEvent.click(cell1);
    fireEvent.click(cell2, mod);

    // 在已选中的第 2 行右键，不应丢失第 1 行选中状态
    fireEvent.contextMenu(cell2);
    const jsonItem = await screen.findByText("复制为 JSON");
    fireEvent.click(jsonItem);

    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeTextMock.mock.calls[0][0] as string)).toHaveLength(2);
  });

  it("ResultTable 中打开的 CellInspector 严格保持只读", () => {
    render(<ResultTable rowSet={rowSet} connectionId="c1" />);

    fireEvent.doubleClick(screen.getByTitle("alice"));
    expect(screen.getByLabelText("单元格检查器：name")).toBeInTheDocument();
    expect(screen.queryByLabelText("单元格编辑区")).toBeNull();
    expect(screen.queryByRole("button", { name: "置为 NULL" })).toBeNull();
    expect(screen.queryByRole("button", { name: "格式化 JSON" })).toBeNull();
  });

  it("无外部 onSort 时支持客户端三态列头排序（数值排序、NULL 固定末尾且切换时清空选区）", () => {
    const sortableRowSet: RowSet = {
      columns: ["score", "name"],
      rows: [
        ["10", "ten"],
        [null, "empty"],
        ["2", "two"],
        ["100", "hundred"],
      ],
      truncated: false,
    };

    const { container } = render(
      <ResultTable rowSet={sortableRowSet} connectionId="c1" showChartToggle />,
    );

    // 先多选两行，确保切换排序时会清空多行选区
    const isMac = isMacPlatform();
    const mod = isMac ? { metaKey: true } : { ctrlKey: true };
    fireEvent.click(screen.getByTitle("ten"));
    fireEvent.click(screen.getByTitle("two"), mod);
    expect(screen.getByText("已选 2 行")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制选中行" })).toBeEnabled();

    const getNameOrder = () =>
      [...container.querySelectorAll('[data-cell-coord$=":1"]')].map(
        (el) => el.getAttribute("title"),
      );

    const scoreHeader = screen.getByTitle("score");
    // 1. 升序：2, 10, 100, NULL(末尾)
    fireEvent.click(scoreHeader);
    expect(scoreHeader).toHaveAttribute("aria-sort", "ascending");
    expect(screen.queryByText("已选 2 行")).toBeNull();
    expect(getNameOrder()).toEqual(["two", "ten", "hundred", "empty"]);

    // 升序后点击第 1 行 ("two") 并通过快捷键复制，确认复制内容与视觉排序行一致
    fireEvent.click(screen.getByTitle("two"));
    fireEvent.keyDown(screen.getByTitle("two"), { key: "j", shiftKey: true, ...mod });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writeTextMock.mock.calls[0][0] as string)).toEqual([
      { score: "2", name: "two" },
    ]);

    // 2. 降序：100, 10, 2, NULL(仍固定末尾)
    fireEvent.click(scoreHeader);
    expect(scoreHeader).toHaveAttribute("aria-sort", "descending");
    expect(getNameOrder()).toEqual(["hundred", "ten", "two", "empty"]);

    // 3. 恢复无序：回到原始行顺序
    fireEvent.click(scoreHeader);
    expect(scoreHeader).toHaveAttribute("aria-sort", "none");
    expect(getNameOrder()).toEqual(["ten", "empty", "two", "hundred"]);
  });

  it("双击列宽分隔线按样本自适应列宽并显示恢复默认列宽按钮", () => {
    const wideRowSet: RowSet = {
      columns: ["id", "description"],
      rows: [
        ["1", "a-very-long-description-text-that-should-expand-column-width"],
      ],
      truncated: false,
    };

    render(<ResultTable rowSet={wideRowSet} connectionId="c-autofit" />);

    expect(screen.queryByRole("button", { name: /恢复默认列宽/ })).toBeNull();
    const sep = screen.getByLabelText("拖拽调整 description 列宽");
    fireEvent.doubleClick(sep);

    expect(
      screen.getByRole("button", { name: /恢复默认列宽/ }),
    ).toBeInTheDocument();
  });

  it("支持 onCellDoubleClick 外部回调", () => {
    const onCellDoubleClick = vi.fn();
    render(
      <ResultTable
        rowSet={rowSet}
        connectionId="c1"
        onCellDoubleClick={onCellDoubleClick}
      />,
    );

    fireEvent.doubleClick(screen.getByTitle("alice"));
    expect(onCellDoubleClick).toHaveBeenCalledWith({
      ri: 0,
      ci: 1,
      column: "name",
      value: "alice",
    });
  });
});
