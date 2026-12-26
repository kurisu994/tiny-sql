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
});
