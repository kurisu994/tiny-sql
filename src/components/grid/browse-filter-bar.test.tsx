import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BrowseFilterBar } from "@/components/grid/browse-filter-bar";

describe("BrowseFilterBar", () => {
  it("选择 IN / NOT IN 时使用单行 textarea 保留换行，Enter 应用而 Shift+Enter 换行", () => {
    const onPatchDraft = vi.fn();
    const onApply = vi.fn();
    render(
      <BrowseFilterBar
        columns={["id", "status"]}
        drafts={[{ column: "id", op: "in", value: "1\n2\n3" }]}
        appliedFilters={[]}
        rawWhere=""
        appliedRawWhere=""
        running={false}
        onPatchDraft={onPatchDraft}
        onRemoveDraft={vi.fn()}
        onAddDraft={vi.fn()}
        onRawWhereChange={vi.fn()}
        onClearAll={vi.fn()}
        onApply={onApply}
      />,
    );

    const textarea = screen.getByLabelText("筛选值 1");
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea).toHaveAttribute("rows", "1");
    expect(textarea).toHaveValue("1\n2\n3");

    // Shift+Enter 不触发应用
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onApply).not.toHaveBeenCalled();

    // Enter 触发应用
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
    expect(onApply).toHaveBeenCalledTimes(1);

    // 切换操作符为 NOT IN
    fireEvent.change(screen.getByLabelText("筛选操作符 1"), {
      target: { value: "notIn" },
    });
    expect(onPatchDraft).toHaveBeenCalledWith(0, { op: "notIn" });
  });

  it("提供原生 WHERE 快捷输入条并在按 Enter 时触发 onApply", () => {
    const onRawWhereChange = vi.fn();
    const onApply = vi.fn();
    render(
      <BrowseFilterBar
        columns={["id", "status"]}
        drafts={[]}
        appliedFilters={[]}
        rawWhere="status = 'active'"
        appliedRawWhere=""
        running={false}
        onPatchDraft={vi.fn()}
        onRemoveDraft={vi.fn()}
        onAddDraft={vi.fn()}
        onRawWhereChange={onRawWhereChange}
        onClearAll={vi.fn()}
        onApply={onApply}
      />,
    );

    const input = screen.getByLabelText("原生 WHERE 条件");
    expect(input).toHaveValue("status = 'active'");

    fireEvent.change(input, { target: { value: "id > 10" } });
    expect(onRawWhereChange).toHaveBeenCalledWith("id > 10");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenCalledTimes(1);
  });
});
