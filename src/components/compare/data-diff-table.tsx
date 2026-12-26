"use client";

import { useEffect, useRef } from "react";
import { SearchIcon, XIcon } from "lucide-react";

import { DataDiffRowItem } from "@/components/compare/data-diff-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DataDiffKind, DataDiffResult, DataDiffRow } from "@/lib/api/data-diff";
import type { DataDiffCounts } from "@/lib/data-diff";
import { cn } from "@/lib/utils";

export interface DataDiffTableProps {
  diff: DataDiffResult;
  counts: DataDiffCounts;
  visibleRows: DataDiffRow[];
  selectedKeys: ReadonlySet<string>;
  visibleSelectedCount: number;
  filterKind: DataDiffKind | "all";
  search: string;
  onFilterKindChange: (kind: DataDiffKind | "all") => void;
  onSearchChange: (value: string) => void;
  onClearSelection: () => void;
  onToggleAllVisible: () => void;
  onToggleRow: (key: string) => void;
}

/**
 * Data Diff 差异筛选胶囊条与三态全选表格视图：
 * 合并类型统计与筛选按钮，避免重复占行；表头 checkbox 准确反映全选 / 部分选中（indeterminate）态。
 */
export function DataDiffTable({
  diff,
  counts,
  visibleRows,
  selectedKeys,
  visibleSelectedCount,
  filterKind,
  search,
  onFilterKindChange,
  onSearchChange,
  onClearSelection,
  onToggleAllVisible,
  onToggleRow,
}: DataDiffTableProps) {
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = headerCheckboxRef.current;
    if (!el) return;
    el.indeterminate =
      visibleSelectedCount > 0 && visibleSelectedCount < visibleRows.length;
  }, [visibleRows.length, visibleSelectedCount]);

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { kind: "all", label: "全部", count: counts.totalDiffs, tone: "default" },
              { kind: "added", label: "+ 新增", count: counts.added, tone: "success" },
              { kind: "modified", label: "~ 修改", count: counts.modified, tone: "warning" },
              { kind: "deleted", label: "- 删除", count: counts.deleted, tone: "danger" },
            ] as const
          ).map((pill) => {
            const active = filterKind === pill.kind;
            return (
              <button
                key={pill.kind}
                type="button"
                onClick={() => onFilterKindChange(pill.kind)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums",
                  active
                    ? pill.tone === "success"
                      ? "border-success/40 bg-success-subtle text-success-foreground"
                      : pill.tone === "warning"
                        ? "border-warning/40 bg-warning-subtle text-warning-foreground"
                        : pill.tone === "danger"
                          ? "border-destructive/40 bg-danger-subtle text-danger-foreground"
                          : "border-primary/40 bg-primary-subtle text-primary-accent"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <span>{pill.label}</span>
                <span className="opacity-85">{pill.count}</span>
              </button>
            );
          })}
        </div>

        <div className="relative flex items-center">
          <SearchIcon
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            sizeVariant="sm"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="按主键或列值筛选…"
            aria-label="筛选差异行"
            className="h-7 w-48 pl-7 pr-6 text-xs"
          />
          {search && (
            <button
              type="button"
              aria-label="清除差异行搜索"
              onClick={() => onSearchChange("")}
              className="absolute right-1.5 flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
          <span>
            一致 {counts.unchanged} · 源 {diff.sourceTotal} / 目标 {diff.destTotal}
          </span>
          {selectedKeys.size > 0 && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={onClearSelection}
            >
              清空已选 ({selectedKeys.size})
            </Button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-2xs">
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 z-10 bg-sidebar/95 backdrop-blur-xs">
            <tr className="border-b border-border text-[11px] text-muted-foreground">
              <th className="w-9 px-2.5 py-2">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  aria-label="全选或取消全选当前可见差异行"
                  disabled={visibleRows.length === 0}
                  checked={
                    visibleRows.length > 0 &&
                    visibleSelectedCount === visibleRows.length
                  }
                  onChange={onToggleAllVisible}
                  className="size-3.5 cursor-pointer rounded accent-primary"
                />
              </th>
              <th className="w-18 px-2 py-2 font-medium">类型</th>
              <th className="px-2 py-2 font-medium">
                主键 ({diff.pkColumns.join(", ")})
              </th>
              <th className="px-2 py-2 font-medium">共享列差异详情</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <DataDiffRowItem
                key={row.key}
                row={row}
                diff={diff}
                checked={selectedKeys.has(row.key)}
                onToggle={() => onToggleRow(row.key)}
              />
            ))}
            {visibleRows.length === 0 && (
              <tr>
                <td
                  colSpan={4}
                  className="px-3 py-8 text-center text-xs text-muted-foreground"
                >
                  {diff.rows.length === 0
                    ? "两侧数据完全一致"
                    : "当前筛选条件下无差异行"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
