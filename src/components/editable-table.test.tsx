import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// jsdom 无布局高度，Virtuoso 不会渲染行；mock 为简单列表逐行渲染 itemContent
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => React.ReactNode;
  }) => <div>{data.map((item, i) => itemContent(i, item))}</div>,
}));

import { EditableTable, type EditableTableProps } from "@/components/editable-table";
import { isMacPlatform } from "@/components/shared/shortcut-manager";
import type { RowSet } from "@/lib/tauri-api";
import type { PendingEdit } from "@/stores/session-store";

const rowSet: RowSet = {
  columns: ["id", "name", "note"],
  rows: [
    ["1", "alpha", null],
    ["2", "beta", "n2"],
  ],
  truncated: false,
};

function renderTable(
  pendingEdits: PendingEdit[] = [],
  extraProps: Partial<EditableTableProps> = {},
) {
  const onCellEdit = vi.fn();
  const onToggleDelete = vi.fn();
  const onAddRow = vi.fn();
  const view = render(
    <EditableTable
      rowSet={rowSet}
      connectionId="c1"
      pkColumns={["id"]}
      pendingEdits={pendingEdits}
      onCellEdit={onCellEdit}
      onToggleDelete={onToggleDelete}
      onAddRow={onAddRow}
      {...extraProps}
    />,
  );
  return { ...view, onCellEdit, onToggleDelete, onAddRow };
}

beforeEach(() => {
  localStorage.clear();
});

describe("EditableTable（FR-250）", () => {
  it("双击单元格进入编辑，Enter 保存为变更", () => {
    const { onCellEdit } = renderTable();
    // id 是主键列，不可编辑；双击 name 列
    fireEvent.doubleClick(screen.getByText("alpha"));
    const input = screen.getByDisplayValue("alpha");
    fireEvent.change(input, { target: { value: "gamma" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCellEdit).toHaveBeenCalledWith('"1"', "name", "gamma");
  });

  it("Shift+Enter 置为 NULL；Esc 取消不写回", () => {
    const { onCellEdit } = renderTable();
    fireEvent.doubleClick(screen.getByText("beta"));
    const input = screen.getByDisplayValue("beta");
    fireEvent.change(input, { target: { value: "whatever" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onCellEdit).toHaveBeenCalledWith('"2"', "name", null);

    // Esc：不产生调用
    onCellEdit.mockClear();
    fireEvent.doubleClick(screen.getByText("beta"));
    const input2 = screen.getByDisplayValue("beta");
    fireEvent.keyDown(input2, { key: "Escape" });
    expect(onCellEdit).not.toHaveBeenCalled();
  });

  it("主键列双击不进入编辑", () => {
    renderTable();
    // 数据单元格带 title（序号列无 title），精确定位 id 列的 "1"
    fireEvent.doubleClick(screen.getByTitle("1"));
    expect(screen.queryByDisplayValue("1")).toBeNull();
  });

  it("删除按钮触发 onToggleDelete；delete 行划线且不可编辑", () => {
    const deleted: PendingEdit[] = [
      {
        rowKey: '"2"',
        kind: "delete",
        original: { id: "2", name: "beta", note: "n2" },
        values: {},
      },
    ];
    const { onToggleDelete } = renderTable(deleted);
    const deleteButtons = screen.getAllByRole("button", { name: /删除行|撤销删除/ });
    fireEvent.click(deleteButtons[0]);
    expect(onToggleDelete).toHaveBeenCalledWith('"1"');

    // delete 行（第 2 行）双击不进入编辑
    fireEvent.doubleClick(screen.getByText("beta"));
    expect(screen.queryByDisplayValue("beta")).toBeNull();
  });

  it("update dirty 覆盖显示变更值并高亮", () => {
    const dirty: PendingEdit[] = [
      {
        rowKey: '"1"',
        kind: "update",
        original: { id: "1", name: "alpha", note: null },
        values: { name: "gamma" },
      },
    ];
    renderTable(dirty);
    expect(screen.getByText("gamma")).toBeTruthy();
    expect(screen.queryByText("alpha")).toBeNull();
  });

  it("新增草稿行可编辑并提交 insert 值；+ 新增行触发 onAddRow", () => {
    const drafts: PendingEdit[] = [
      { rowKey: "__new_1", kind: "insert", original: null, values: {} },
    ];
    const { onCellEdit, onAddRow } = renderTable(drafts);
    // 草稿行的 name 列（显示 NULL 占位）
    const nullCells = screen.getAllByText("NULL");
    // 草稿行有三列全 NULL；找最后一组（草稿行在最后）
    fireEvent.doubleClick(nullCells[nullCells.length - 1]);
    const input = screen.getByDisplayValue("");
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCellEdit).toHaveBeenCalledWith("__new_1", "note", "hello");

    fireEvent.click(screen.getByText("+ 新增行"));
    expect(onAddRow).toHaveBeenCalled();
  });

  it("新增行允许编辑主键列（已有行不允许）", () => {
    const drafts: PendingEdit[] = [
      { rowKey: "__new_1", kind: "insert", original: null, values: {} },
    ];
    const { onCellEdit } = renderTable(drafts);
    // 草稿行第一列是 id（主键列）：NULL 占位可双击
    const nullCells = screen.getAllByText("NULL");
    fireEvent.doubleClick(nullCells[nullCells.length - 3]);
    const input = screen.getByDisplayValue("");
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCellEdit).toHaveBeenCalledWith("__new_1", "id", "99");
  });

  it("原值 NULL 双击后未输入直接失焦不误改为空串；快捷置 NULL 按钮右键不误触、Tab 可达且点击仅提交一次", () => {
    const { onCellEdit } = renderTable();
    // 第 1 行 note 为 NULL：双击后直接 blur 不应写回 ""
    const nullCell = screen.getByText("NULL");
    fireEvent.doubleClick(nullCell);
    const input = screen.getByDisplayValue("");
    fireEvent.blur(input);
    expect(onCellEdit).not.toHaveBeenCalled();

    // 双击 beta：右键按下 NULL 按钮不应触发提交
    fireEvent.doubleClick(screen.getByText("beta"));
    const betaInput = screen.getByDisplayValue("beta");
    const nullBtn = screen.getByRole("button", { name: "置为 NULL" });
    fireEvent.mouseDown(nullBtn, { button: 2 });
    expect(onCellEdit).not.toHaveBeenCalled();

    // Tab 焦点从输入框移至同容器内的 NULL 按钮：编辑器保持挂载不提前卸载
    fireEvent.blur(betaInput, { relatedTarget: nullBtn });
    expect(screen.getByRole("button", { name: "置为 NULL" })).toBeInTheDocument();
    expect(onCellEdit).not.toHaveBeenCalled();

    // 左键点击 / 键盘激活「置为 NULL」按钮：严格仅回调一次 null
    fireEvent.click(nullBtn);
    expect(onCellEdit).toHaveBeenCalledTimes(1);
    expect(onCellEdit).toHaveBeenCalledWith('"2"', "name", null);
  });

  it("仅实际改动的单元格带 data-dirty-cell 标记，支持 F2 键盘进入编辑", () => {
    const dirty: PendingEdit[] = [
      {
        rowKey: '"1"',
        kind: "update",
        original: { id: "1", name: "alpha", note: null },
        values: { name: "gamma" },
      },
    ];
    const { container, onCellEdit } = (() => {
      const mocks = {
        onCellEdit: vi.fn(),
        onToggleDelete: vi.fn(),
        onAddRow: vi.fn(),
      };
      const view = render(
        <EditableTable
          rowSet={rowSet}
          connectionId="c1"
          pkColumns={["id"]}
          pendingEdits={dirty}
          {...mocks}
        />,
      );
      return { container: view.container, ...mocks };
    })();

    const dirtyCells = container.querySelectorAll('[data-dirty-cell="true"]');
    expect(dirtyCells).toHaveLength(1);
    expect(dirtyCells[0]?.textContent).toContain("gamma");

    // 聚焦单元格后按 F2 进入编辑
    const betaCell = screen.getByTitle("beta");
    fireEvent.keyDown(betaCell, { key: "F2" });
    const input = screen.getByDisplayValue("beta");
    fireEvent.change(input, { target: { value: "beta2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCellEdit).toHaveBeenCalledWith('"2"', "name", "beta2");
  });

  it("R2：CellInspector 支持多行文本与 JSON 校验/格式化/置 NULL 同步写回，且 textarea 内按键不触发网格快捷键", () => {
    const { onCellEdit } = renderTable();
    const noteCell = screen.getByTitle("n2");
    fireEvent.click(noteCell);
    fireEvent.click(screen.getByRole("button", { name: "检查器编辑" }));

    const textarea = screen.getByLabelText("单元格编辑区") as HTMLTextAreaElement;
    expect(textarea.value).toBe("n2");

    // 输入非法 JSON 提示语法错误，且仍同步写回 dirty
    fireEvent.change(textarea, { target: { value: '{"k":' } });
    expect(screen.getByText(/JSON 语法错误/)).toBeInTheDocument();
    expect(onCellEdit).toHaveBeenLastCalledWith('"2"', "note", '{"k":');
    const beautifyBtn = screen.getByRole("button", { name: "格式化 JSON" });
    expect(beautifyBtn).toBeDisabled();

    // 在 textarea 内按空格或 Cmd/Ctrl+A 不应触发网格快捷键或关闭/干扰
    fireEvent.keyDown(textarea, { key: " " });
    expect(screen.getByLabelText("单元格编辑区")).toBeInTheDocument();

    // 改为合法 JSON，校验通过并支持格式化美化
    fireEvent.change(textarea, { target: { value: '{"b":2,"a":1}' } });
    expect(screen.getByText("JSON 语法有效")).toBeInTheDocument();
    expect(beautifyBtn).not.toBeDisabled();
    fireEvent.click(beautifyBtn);
    expect(onCellEdit).toHaveBeenLastCalledWith(
      '"2"',
      "note",
      '{\n  "b": 2,\n  "a": 1\n}',
    );

    // 置为 NULL 写回 null
    fireEvent.click(screen.getByRole("button", { name: "置为 NULL" }));
    expect(onCellEdit).toHaveBeenLastCalledWith('"2"', "note", null);
  });

  it("R2：submitting、readOnly、已删除行与已有行主键列锁定检查器与内联输入", () => {
    // 1. submitting 锁定
    const { rerender } = renderTable([], { submitting: true });
    fireEvent.doubleClick(screen.getByTitle("alpha"));
    expect(screen.queryByDisplayValue("alpha")).toBeNull();

    fireEvent.click(screen.getByTitle("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "检查器编辑" }));
    expect(screen.queryByLabelText("单元格编辑区")).toBeNull();
    expect(screen.getByText("正在提交变更，暂不可编辑")).toBeInTheDocument();

    // 2. readOnly 锁定
    rerender(
      <EditableTable
        rowSet={rowSet}
        connectionId="c1"
        pkColumns={["id"]}
        pendingEdits={[]}
        onCellEdit={vi.fn()}
        onToggleDelete={vi.fn()}
        onAddRow={vi.fn()}
        readOnly={true}
      />,
    );
    fireEvent.doubleClick(screen.getByTitle("alpha"));
    expect(screen.queryByDisplayValue("alpha")).toBeNull();
    expect(screen.queryByLabelText("单元格编辑区")).toBeNull();
    expect(screen.getByText("当前连接处于只读模式")).toBeInTheDocument();

    // 3. 已有行主键列锁定检查器编辑
    rerender(
      <EditableTable
        rowSet={rowSet}
        connectionId="c1"
        pkColumns={["id"]}
        pendingEdits={[]}
        onCellEdit={vi.fn()}
        onToggleDelete={vi.fn()}
        onAddRow={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTitle("1"));
    expect(screen.queryByLabelText("单元格编辑区")).toBeNull();
    expect(screen.getByText("主键列不可修改")).toBeInTheDocument();
  });

  it("R1：支持多行选中（含新增草稿行与已修改单元格）并按方言复制为 INSERT / JSON", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const isMac = isMacPlatform();
    const mod = isMac ? { metaKey: true } : { ctrlKey: true };
    const edits: PendingEdit[] = [
      {
        rowKey: '"1"',
        kind: "update",
        original: { id: "1", name: "alpha", note: null },
        values: { name: "alpha_dirty" },
      },
      {
        rowKey: "__new_1",
        kind: "insert",
        original: null,
        values: { id: "9", name: "new_row" },
      },
    ];

    renderTable(edits, {
      driver: "mysql",
      database: "app",
      tableName: "users",
    });

    const cell = screen.getByTitle("alpha_dirty");
    fireEvent.click(cell);
    fireEvent.keyDown(cell, { key: "a", ...mod });
    expect(screen.getByText("已选 3 行")).toBeInTheDocument();

    fireEvent.keyDown(cell, { key: "i", shiftKey: true, ...mod });
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    expect(writeTextMock.mock.calls[0][0]).toBe(
      [
        "INSERT INTO `app`.`users` (`id`, `name`, `note`) VALUES ('1', 'alpha_dirty', NULL);",
        "INSERT INTO `app`.`users` (`id`, `name`, `note`) VALUES ('2', 'beta', 'n2');",
        "INSERT INTO `app`.`users` (`id`, `name`, `note`) VALUES ('9', 'new_row', NULL);",
      ].join("\n"),
    );
  });

  it("回归：submitting=true 时禁用并拦截新增行与删除行按钮；无 onOpenForeignKey 时检查器不渲染死链接跳转按钮", () => {
    const drafts: PendingEdit[] = [
      { rowKey: "__new_1", kind: "insert", original: null, values: { name: "x" } },
    ];
    const { onToggleDelete, onAddRow } = renderTable(drafts, {
      submitting: true,
      constraints: [
        {
          name: "fk_note",
          constraintType: "FOREIGN KEY",
          columns: ["note"],
          reference: "notes(id)",
        },
      ],
    });

    const addBtn = screen.getByRole("button", { name: "+ 新增行" });
    const removeDraftBtn = screen.getByRole("button", { name: "移除新增行" });
    const deleteButtons = screen.getAllByRole("button", { name: "删除行" });

    expect(addBtn).toBeDisabled();
    expect(removeDraftBtn).toBeDisabled();
    for (const btn of deleteButtons) {
      expect(btn).toBeDisabled();
    }

    fireEvent.click(addBtn);
    fireEvent.click(removeDraftBtn);
    fireEvent.click(deleteButtons[0]);
    expect(onAddRow).not.toHaveBeenCalled();
    expect(onToggleDelete).not.toHaveBeenCalled();

    // 打开存在外键约束的非 NULL 单元格检查器：因 EditableTable 未传入 onOpenForeignKey，不得渲染跳转按钮
    fireEvent.click(screen.getByTitle("n2"));
    fireEvent.click(screen.getByRole("button", { name: "检查器编辑" }));
    expect(screen.getByText("外键引用")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /打开引用行/ })).toBeNull();
  });

  it("枚举列双击渲染下拉选择并即选即写回，同时检查器也展示枚举下拉", () => {
    const enumRowSet: RowSet = {
      columns: ["id", "score_level"],
      rows: [
        ["1", "unqualified"],
        ["2", null],
      ],
      truncated: false,
    };
    const { onCellEdit } = renderTable([], {
      rowSet: enumRowSet,
      columnMetas: [
        {
          name: "id",
          dataType: "bigint",
          nullable: false,
          columnKey: "PRI",
          defaultValue: null,
          comment: null,
        },
        {
          name: "score_level",
          dataType: "enum('good','qualified','needs_improvement','unqualified')",
          nullable: true,
          columnKey: "",
          defaultValue: null,
          comment: null,
        },
      ],
    });

    // 双击已有枚举值 → 渲染下拉选择并直接选 "good"
    fireEvent.doubleClick(screen.getByText("unqualified"));
    const select = screen.getByLabelText("选择 score_level 枚举值") as HTMLSelectElement;
    expect(select.value).toBe("v:unqualified");
    fireEvent.change(select, { target: { value: "v:good" } });
    expect(onCellEdit).toHaveBeenCalledWith('"1"', "score_level", "good");

    // 双击 NULL 枚举单元格 → 选择 "qualified" 写回；也可切回 NULL
    onCellEdit.mockClear();
    fireEvent.doubleClick(screen.getByText("NULL"));
    const nullSelect = screen.getByLabelText("选择 score_level 枚举值") as HTMLSelectElement;
    expect(nullSelect.value).toBe("null");
    fireEvent.change(nullSelect, { target: { value: "v:qualified" } });
    expect(onCellEdit).toHaveBeenCalledWith('"2"', "score_level", "qualified");

    // 打开右侧检查器 → 展示 ENUM 徽章与下拉选择
    onCellEdit.mockClear();
    fireEvent.click(screen.getByText("unqualified"));
    fireEvent.click(screen.getByRole("button", { name: "检查器编辑" }));
    expect(screen.getByText("ENUM")).toBeInTheDocument();
    const inspectorSelect = screen.getByLabelText("枚举值选择") as HTMLSelectElement;
    fireEvent.change(inspectorSelect, { target: { value: "v:needs_improvement" } });
    expect(onCellEdit).toHaveBeenCalledWith('"1"', "score_level", "needs_improvement");
  });
});
