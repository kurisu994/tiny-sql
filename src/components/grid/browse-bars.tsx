"use client";

import {
  AlertCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Undo2Icon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";

const PAGE_SIZE_OPTIONS = [100, 500, 1000];

/** 退出编辑态但仍有未提交草稿时的顶部提醒条（闭环 P0-06） */
export function RetainedDraftBanner({
  pendingCount,
  insertCount,
  updateCount,
  deleteCount,
  submitting,
  onResumeEdit,
  onDiscard,
}: {
  pendingCount: number;
  insertCount: number;
  updateCount: number;
  deleteCount: number;
  submitting: boolean;
  onResumeEdit: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-warning/25 bg-warning-subtle/60 px-3 py-1.5 text-xs">
      <div className="flex items-center gap-1.5 text-warning-foreground">
        <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="tabular-nums">
          存在 {pendingCount} 条未提交草稿（新增 {insertCount} / 修改{" "}
          {updateCount} / 删除 {deleteCount}）
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onResumeEdit}
        >
          继续编辑
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={onDiscard}
          disabled={submitting}
        >
          放弃
        </Button>
      </div>
    </div>
  );
}

/** 浮动毛玻璃 Dirty Action Pill（编辑模式存在未提交变更时在底中浮起） */
export function DirtyActionPill({
  insertCount,
  updateCount,
  deleteCount,
  submitting,
  onDiscard,
  onCommit,
}: {
  insertCount: number;
  updateCount: number;
  deleteCount: number;
  submitting: boolean;
  onDiscard: () => void;
  onCommit: () => void;
}) {
  return (
    <div
      data-slot="dirty-action-pill"
      className="surface-frosted absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border px-3 py-1.5 text-xs shadow-xl"
    >
      <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium tabular-nums">
        {insertCount > 0 && (
          <Badge variant="success" size="xs">
            +{insertCount}
          </Badge>
        )}
        {updateCount > 0 && (
          <Badge variant="warning" size="xs">
            ~{updateCount}
          </Badge>
        )}
        {deleteCount > 0 && (
          <Badge variant="danger" size="xs">
            -{deleteCount}
          </Badge>
        )}
      </div>
      <span className="h-3.5 w-px bg-border" aria-hidden="true" />
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={onDiscard}
        disabled={submitting}
        className="rounded-full text-muted-foreground hover:text-foreground"
      >
        <Undo2Icon className="size-3" strokeWidth={1.75} />
        放弃
      </Button>
      <Button
        type="button"
        size="xs"
        variant="default"
        onClick={onCommit}
        disabled={submitting}
        className="rounded-full"
      >
        <CheckIcon className="size-3" strokeWidth={2} />
        {submitting ? "提交中…" : "提交变更"}
      </Button>
    </div>
  );
}

/** 表浏览底部分页栏（Apple 分段式翻页 + tabular-nums 统计 + 每页行数下拉） */
export function BrowsePaginationBar({
  page,
  total,
  totalPages,
  pageSize,
  hasNextPage,
  running,
  onPrevPage,
  onNextPage,
  onChangePageSize,
}: {
  page: number;
  total: number | null;
  totalPages: number | null;
  pageSize: number;
  hasNextPage: boolean;
  running: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onChangePageSize: (size: number) => void;
}) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-t border-border bg-sidebar/45 px-3 text-xs">
      <div className="inline-flex items-center rounded-lg border border-border bg-background shadow-2xs dark:bg-card/80">
        <button
          type="button"
          onClick={onPrevPage}
          disabled={page === 0 || running}
          className="inline-flex h-6 items-center gap-0.5 rounded-l-lg px-2 text-xs text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronLeftIcon className="size-3.5" strokeWidth={1.75} />
          上一页
        </button>
        <span className="h-3.5 w-px bg-border" aria-hidden="true" />
        <button
          type="button"
          onClick={onNextPage}
          disabled={!hasNextPage || running}
          className="inline-flex h-6 items-center gap-0.5 rounded-r-lg px-2 text-xs text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
        >
          下一页
          <ChevronRightIcon className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      <span className="text-muted-foreground tabular-nums">
        第 {page + 1}
        {totalPages !== null && ` / ${totalPages}`} 页
        {total !== null && `（共 ${total} 行）`}
        {total === null && "（总行数未知）"}
      </span>

      <NativeSelect
        sizeVariant="sm"
        wrapperClassName="ml-auto"
        value={pageSize}
        onChange={(e) => onChangePageSize(Number(e.target.value))}
        disabled={running}
        aria-label="每页行数"
        className="h-6 text-xs tabular-nums"
      >
        {PAGE_SIZE_OPTIONS.map((size) => (
          <option key={size} value={size}>
            {size} 行 / 页
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
