import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AlterTableDialog } from "@/components/alter-table-dialog";
import type { ColumnMeta } from "@/lib/tauri-api";

const originalColumns: ColumnMeta[] = [
  {
    name: "id",
    dataType: "int",
    nullable: false,
    defaultValue: null,
    columnKey: "PRI",
    comment: null,
  },
  {
    name: "title",
    dataType: "varchar(255)",
    nullable: true,
    defaultValue: null,
    columnKey: "",
    comment: null,
  },
];

describe("AlterTableDialog 列名编辑权限与软删除回归", () => {
  it("仅锁定已有主键列改名；已有非主键列可改名；新增列即使输入主键同名也不会被锁定", () => {
    render(
      <AlterTableDialog
        open
        driver="mysql"
        database="demo"
        schema={null}
        table="posts"
        original={originalColumns}
        onOpenChange={vi.fn()}
        onApplied={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const pkInput = screen.getByDisplayValue("id");
    const nonPkInput = screen.getByDisplayValue("title");
    expect(pkInput).toBeDisabled();
    expect(nonPkInput).not.toBeDisabled();

    // 非主键列可正常改名并实时生成 DDL 预览
    fireEvent.change(nonPkInput, { target: { value: "headline" } });
    expect(screen.getByDisplayValue("headline")).toBeInTheDocument();

    // 新增列即使输入 "id"（与主键同名）也绝不能被误锁
    fireEvent.click(screen.getByRole("button", { name: "添加列" }));
    const colNameInputs = screen.getAllByPlaceholderText("列名");
    const newColInput = colNameInputs[colNameInputs.length - 1];
    expect(newColInput).not.toBeDisabled();
    fireEvent.change(newColInput, { target: { value: "id" } });
    expect(newColInput).not.toBeDisabled();
  });

  it("删除已有非主键列进入待删删除线态并支持一键恢复", () => {
    render(
      <AlterTableDialog
        open
        driver="mysql"
        database="demo"
        schema={null}
        table="posts"
        original={originalColumns}
        onOpenChange={vi.fn()}
        onApplied={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const deleteButtons = screen.getAllByRole("button", { name: "删除列" });
    // 第 1 个是主键列（禁用），第 2 个是 title 列（可删）
    expect(deleteButtons[0]).toBeDisabled();
    expect(deleteButtons[1]).not.toBeDisabled();

    fireEvent.click(deleteButtons[1]);
    expect(screen.getByText(/DROP COLUMN `title`/)).toBeInTheDocument();

    const restoreBtn = screen.getByRole("button", { name: "恢复列 title" });
    fireEvent.click(restoreBtn);
    expect(screen.getByDisplayValue("title")).toBeInTheDocument();
  });

  it("含首尾空格的已有主键列按精确 originName 锁定，不与去空格同名普通列混淆", () => {
    const spacedColumns: ColumnMeta[] = [
      {
        name: " id",
        dataType: "int",
        nullable: false,
        defaultValue: null,
        columnKey: "PRI",
        comment: null,
      },
      {
        name: "id",
        dataType: "varchar(64)",
        nullable: true,
        defaultValue: null,
        columnKey: "",
        comment: null,
      },
    ];

    render(
      <AlterTableDialog
        open
        driver="mysql"
        database="demo"
        schema={null}
        table="weird_cols"
        original={spacedColumns}
        onOpenChange={vi.fn()}
        onApplied={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(
      screen.getByDisplayValue(" id", { normalizer: (s) => s }),
    ).toBeDisabled();
    expect(
      screen.getByDisplayValue("id", { normalizer: (s) => s }),
    ).not.toBeDisabled();
  });

  it("支持最大化/还原弹窗尺寸，并可通过指针拖拽 MySQL 非主键列生成 AFTER 排序语句", () => {
    const threeCols: ColumnMeta[] = [
      {
        name: "id",
        dataType: "int",
        nullable: false,
        defaultValue: null,
        columnKey: "PRI",
        comment: null,
      },
      {
        name: "alpha",
        dataType: "varchar(64)",
        nullable: true,
        defaultValue: null,
        columnKey: "",
        comment: null,
      },
      {
        name: "beta",
        dataType: "decimal(5,2)",
        nullable: false,
        defaultValue: "0.00",
        columnKey: "",
        comment: null,
      },
    ];

    render(
      <AlterTableDialog
        open
        driver="mysql"
        database="demo"
        schema={null}
        table="items"
        original={threeCols}
        onOpenChange={vi.fn()}
        onApplied={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    // 1) 最大化 / 还原尺寸切换
    const dialog = screen.getByRole("dialog");
    const maxBtn = screen.getByRole("button", { name: "最大化弹窗" });
    fireEvent.click(maxBtn);
    expect(dialog).toHaveStyle({ width: "calc(100vw - 2rem)" });
    const restoreBtn = screen.getByRole("button", { name: "还原弹窗尺寸" });
    fireEvent.click(restoreBtn);
    expect(dialog.style.width).toMatch(/^\d+px$/);

    // 2) 主键列手柄禁用，非主键列手柄可用
    expect(screen.getByRole("button", { name: "拖动排序列 id" })).toBeDisabled();
    const betaHandle = screen.getByRole("button", { name: "拖动排序列 beta" });
    expect(betaHandle).not.toBeDisabled();

    // 模拟 3 行垂直坐标：id [0..40], alpha [40..80], beta [80..120]
    const dragRows = Array.from(
      dialog.querySelectorAll<HTMLElement>("[data-drag-id]"),
    );
    expect(dragRows).toHaveLength(3);
    dragRows.forEach((rowEl, idx) => {
      vi.spyOn(rowEl, "getBoundingClientRect").mockReturnValue({
        top: idx * 40,
        bottom: (idx + 1) * 40,
        left: 0,
        right: 600,
        width: 600,
        height: 40,
        x: 0,
        y: idx * 40,
        toJSON: () => ({}),
      });
    });

    // 把 beta 从 y=100 向上拖到 y=45（落在 alpha 上半区 → 插在 id 之后、alpha 之前）
    fireEvent.pointerDown(betaHandle, { button: 0, clientY: 100 });
    fireEvent.pointerMove(window, { clientY: 45 });
    fireEvent.pointerUp(window, { clientY: 45 });

    expect(
      screen.getByText(/MODIFY COLUMN `beta` decimal\(5,2\) NOT NULL DEFAULT 0\.00 AFTER `id`/),
    ).toBeInTheDocument();
  });
});
