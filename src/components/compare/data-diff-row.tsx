"use client";

import { memo } from "react";

import { Badge } from "@/components/ui/badge";
import type { DataDiffResult, DataDiffRow } from "@/lib/api/data-diff";
import { cn } from "@/lib/utils";

export interface DataDiffRowItemProps {
  row: DataDiffRow;
  diff: DataDiffResult;
  checked: boolean;
  onToggle: () => void;
}

/** 渲染单个单元格值：明确区分 NULL、空字符串（EMPTY）与普通文本值 */
function CellValue({ value }: { value: string | null }) {
  if (value === null) {
    return (
      <span className="rounded bg-muted px-1 py-0.25 font-mono text-[10px] italic text-muted-foreground">
        NULL
      </span>
    );
  }
  if (value === "") {
    return (
      <span className="rounded border border-dashed border-border px-1 py-0.25 font-mono text-[10px] text-muted-foreground">
        EMPTY
      </span>
    );
  }
  return <span className="font-mono break-all">{value}</span>;
}

/**
 * Data Diff 单行差异展示：
 * 使用 Inline Diff Chips 将每个变更列包装成独立圆角微卡，旧值删除线 → 新值高亮清晰可扫。
 */
export const DataDiffRowItem = memo(function DataDiffRowItem({
  row,
  diff,
  checked,
  onToggle,
}: DataDiffRowItemProps) {
  const badgeVariant =
    row.kind === "added"
      ? "success"
      : row.kind === "modified"
        ? "warning"
        : "danger";
  const badgeText =
    row.kind === "added" ? "+ 新增" : row.kind === "modified" ? "~ 修改" : "- 删除";

  const changedSet = new Set(row.changedColumns);

  return (
    <tr
      className={cn(
        "border-b border-grid-border align-top transition-colors hover:bg-accent/40",
        checked && "bg-primary-subtle/35",
      )}
    >
      <td className="w-9 px-2.5 py-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          aria-label={`选择主键 ${row.pkValues.map((v) => v ?? "NULL").join(", ")}`}
          className="size-3.5 cursor-pointer rounded accent-primary"
        />
      </td>
      <td className="w-18 px-2 py-2">
        <Badge variant={badgeVariant} size="xs">
          {badgeText}
        </Badge>
      </td>
      <td className="max-w-44 px-2 py-2 font-mono text-xs font-medium text-foreground tabular-nums">
        <span className="break-all">
          {row.pkValues.map((v) => v ?? "NULL").join(", ")}
        </span>
      </td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-1.5">
          {diff.sharedColumns.map((col, idx) => {
            const srcVal = row.sourceValues?.[idx] ?? null;
            const dstVal = row.destValues?.[idx] ?? null;
            if (row.kind === "modified" && !changedSet.has(idx)) {
              return null;
            }
            return (
              <span
                key={col}
                className={cn(
                  "inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]",
                  row.kind === "added" &&
                    "border-success/25 bg-success-subtle/40 text-foreground",
                  row.kind === "deleted" &&
                    "border-destructive/25 bg-danger-subtle/40 text-foreground",
                  row.kind === "modified" &&
                    "border-warning/30 bg-warning-subtle/35 text-foreground",
                )}
              >
                <span className="font-mono text-[10px] font-medium text-muted-foreground">
                  {col}
                </span>
                {row.kind === "added" && <CellValue value={srcVal} />}
                {row.kind === "deleted" && <CellValue value={dstVal} />}
                {row.kind === "modified" && (
                  <>
                    <span className="line-through opacity-60">
                      <CellValue value={dstVal} />
                    </span>
                    <span className="text-muted-foreground" aria-hidden="true">
                      →
                    </span>
                    <span className="font-medium text-warning-foreground">
                      <CellValue value={srcVal} />
                    </span>
                  </>
                )}
              </span>
            );
          })}
        </div>
      </td>
    </tr>
  );
});
