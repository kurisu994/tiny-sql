"use client";

import { CornerDownLeftIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import type { FilterOp, TableFilter } from "@/lib/tauri-api";

/** 筛选操作符选项（FR-242）；needsValue=false 时隐藏值输入并忽略草稿值 */
export const BROWSE_FILTER_OP_OPTIONS: {
  value: FilterOp;
  label: string;
  needsValue: boolean;
}[] = [
  { value: "eq", label: "=", needsValue: true },
  { value: "notEq", label: "≠", needsValue: true },
  { value: "gt", label: ">", needsValue: true },
  { value: "gtEq", label: "≥", needsValue: true },
  { value: "lt", label: "<", needsValue: true },
  { value: "ltEq", label: "≤", needsValue: true },
  { value: "like", label: "包含", needsValue: true },
  { value: "notLike", label: "不包含", needsValue: true },
  { value: "in", label: "IN", needsValue: true },
  { value: "notIn", label: "NOT IN", needsValue: true },
  { value: "isNull", label: "为空", needsValue: false },
  { value: "isNotNull", label: "非空", needsValue: false },
];

/** 归一化筛选数组，用于精确比较草稿与已生效筛选是否存在差异 */
export function normalizeFilters(filters: readonly TableFilter[]): TableFilter[] {
  return filters
    .filter((draft) => draft.column)
    .map((draft) => {
      const option = BROWSE_FILTER_OP_OPTIONS.find((o) => o.value === draft.op);
      return option?.needsValue ? draft : { ...draft, value: "" };
    });
}

/** 比较两组筛选条件是否一致 */
export function areFiltersEqual(
  a: readonly TableFilter[],
  b: readonly TableFilter[],
): boolean {
  const normA = normalizeFilters(a);
  const normB = normalizeFilters(b);
  if (normA.length !== normB.length) return false;
  return normA.every(
    (item, idx) =>
      item.column === normB[idx]?.column &&
      item.op === normB[idx]?.op &&
      item.value === normB[idx]?.value,
  );
}

export interface BrowseFilterBarProps {
  columns: string[];
  drafts: TableFilter[];
  appliedFilters: TableFilter[];
  /** 原生 WHERE 快捷过滤草稿（R3） */
  rawWhere?: string;
  /** 已应用生效的原生 WHERE 条件 */
  appliedRawWhere?: string;
  running: boolean;
  onPatchDraft: (index: number, patch: Partial<TableFilter>) => void;
  onRemoveDraft: (index: number) => void;
  onAddDraft: () => void;
  onRawWhereChange?: (value: string) => void;
  onClearAll: () => void;
  onApply: () => void;
}

/**
 * 流式筛选条件条（Apple HIG §4.1 / R3）：
 * - 每个筛选条件以紧凑胶囊卡片呈现，支持多条件流式换行；
 * - IN / NOT IN 使用紧凑单行文本域以保留粘贴的多行换行符，Enter 应用、Shift+Enter 换行；
 * - 底部提供单行原生 WHERE (...) 快捷输入条，按 Enter 统一走受 dirty 守卫保护的 `onApply`；
 * - 仅在草稿与已生效筛选（含原生 WHERE）有差异时高亮「应用」主按钮。
 */
export function BrowseFilterBar({
  columns,
  drafts,
  appliedFilters,
  rawWhere = "",
  appliedRawWhere = "",
  running,
  onPatchDraft,
  onRemoveDraft,
  onAddDraft,
  onRawWhereChange,
  onClearAll,
  onApply,
}: BrowseFilterBarProps) {
  const hasDraftDiff =
    !areFiltersEqual(drafts, appliedFilters) ||
    rawWhere.trim() !== appliedRawWhere.trim();
  const hasAnyFilter =
    drafts.length > 0 ||
    appliedFilters.length > 0 ||
    rawWhere.trim().length > 0 ||
    appliedRawWhere.trim().length > 0;

  return (
    <div
      data-slot="browse-filter-bar"
      className="flex flex-col gap-1.5 border-b border-border bg-sidebar/55 px-3 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {drafts.map((draft, index) => {
          const option = BROWSE_FILTER_OP_OPTIONS.find(
            (o) => o.value === draft.op,
          );
          const isListOp = draft.op === "in" || draft.op === "notIn";
          return (
            <div
              key={index}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-2xs"
            >
              <NativeSelect
                sizeVariant="sm"
                value={draft.column}
                onChange={(e) =>
                  onPatchDraft(index, { column: e.target.value })
                }
                aria-label={`筛选列 ${index + 1}`}
                className="h-6 border-transparent bg-transparent pr-5 pl-1.5 font-mono text-xs shadow-none hover:bg-muted/60 focus-visible:border-primary/40"
              >
                {columns.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </NativeSelect>
              <NativeSelect
                sizeVariant="sm"
                value={draft.op}
                onChange={(e) =>
                  onPatchDraft(index, { op: e.target.value as FilterOp })
                }
                aria-label={`筛选操作符 ${index + 1}`}
                className="h-6 border-transparent bg-muted/60 pr-5 pl-1.5 text-xs font-medium shadow-none focus-visible:border-primary/40"
              >
                {BROWSE_FILTER_OP_OPTIONS.map((op) => (
                  <option key={op.value} value={op.value}>
                    {op.label}
                  </option>
                ))}
              </NativeSelect>
              {option?.needsValue &&
                (isListOp ? (
                  <textarea
                    rows={1}
                    value={draft.value}
                    onChange={(e) =>
                      onPatchDraft(index, { value: e.target.value })
                    }
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        onApply();
                      }
                    }}
                    placeholder="逗号或换行分隔值"
                    aria-label={`筛选值 ${index + 1}`}
                    className="h-6 w-44 resize-none overflow-y-auto rounded-md border border-transparent bg-muted/40 px-2 py-1 font-mono text-xs leading-4 text-foreground shadow-none outline-none placeholder:text-muted-foreground focus-visible:border-primary/50 focus-visible:bg-background"
                  />
                ) : (
                  <Input
                    sizeVariant="sm"
                    value={draft.value}
                    onChange={(e) =>
                      onPatchDraft(index, { value: e.target.value })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        onApply();
                      }
                    }}
                    placeholder={
                      draft.op === "like" || draft.op === "notLike"
                        ? "如 %关键字%"
                        : "输入值"
                    }
                    aria-label={`筛选值 ${index + 1}`}
                    className="h-6 w-36 border-transparent bg-muted/40 px-2 font-mono text-xs shadow-none focus-visible:border-primary/50 focus-visible:bg-background"
                  />
                ))}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => onRemoveDraft(index)}
                aria-label="删除筛选"
                className="size-6 text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3" strokeWidth={1.75} />
              </Button>
            </div>
          );
        })}

        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onAddDraft}
          disabled={columns.length === 0}
          className="text-muted-foreground hover:text-foreground"
        >
          <PlusIcon className="size-3" strokeWidth={1.75} />
          添加条件
        </Button>

        <div className="ml-auto flex items-center gap-1.5">
          {hasAnyFilter && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onClearAll}
              disabled={running}
              className="text-muted-foreground hover:text-foreground"
            >
              <RotateCcwIcon className="size-3" strokeWidth={1.75} />
              清空
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant={hasDraftDiff ? "default" : "outline"}
            onClick={onApply}
            disabled={running}
          >
            应用
            <CornerDownLeftIcon
              className="size-3 opacity-80"
              strokeWidth={1.75}
            />
          </Button>
        </div>
      </div>

      {/* 单行原生 WHERE (...) 快捷过滤条 */}
      <div className="flex items-center gap-1.5 border-t border-border/50 pt-1">
        <span className="shrink-0 font-mono text-[11px] font-medium text-muted-foreground">
          WHERE (
        </span>
        <Input
          sizeVariant="sm"
          value={rawWhere}
          onChange={(e) => onRawWhereChange?.(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onApply();
            }
          }}
          placeholder="如 status = 'active' AND age >= 18"
          aria-label="原生 WHERE 条件"
          className="h-6 flex-1 border-transparent bg-muted/40 px-2 font-mono text-xs shadow-none focus-visible:border-primary/50 focus-visible:bg-background"
        />
        <span className="shrink-0 font-mono text-[11px] font-medium text-muted-foreground">
          )
        </span>
      </div>
    </div>
  );
}
