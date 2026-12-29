"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
  PencilIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";

const PAGE_SIZE_OPTIONS = [100, 500, 1000];

/** 只读浏览态双击可编辑表单元格时的温和内联引导条 */
export function ReadOnlyEditHintBanner({
  onEnterEdit,
  onDismiss,
}: {
  onEnterEdit: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      data-slot="readonly-edit-hint-banner"
      className="flex items-center justify-between gap-2 border-b border-info/25 bg-info-subtle/60 px-3 py-1.5 text-xs text-info-foreground"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <InfoIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span className="truncate">
          当前为只读浏览模式，进入编辑模式后可修改单元格
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onEnterEdit}
          className="h-6 gap-1 text-[11px]"
        >
          <PencilIcon className="size-3" strokeWidth={1.75} />
          进入编辑
        </Button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭只读编辑提示"
          className="inline-flex size-5 items-center justify-center rounded-md text-info-foreground/80 transition-colors hover:bg-info/15 hover:text-info-foreground"
        >
          <XIcon className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}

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

/** 表浏览底部分页栏（Apple 分段式翻页 + 紧凑页码直跳 + tabular-nums 统计 + 每页行数下拉） */
export function BrowsePaginationBar({
  page,
  total,
  totalPages,
  pageSize,
  hasNextPage,
  running,
  onPrevPage,
  onNextPage,
  onJumpPage,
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
  /** 跳转到指定 0 起页码（自动钳位 1..totalPages 或 ≥1） */
  onJumpPage?: (pageIndex: number) => void;
  onChangePageSize: (size: number) => void;
}) {
  const [pageInput, setPageInput] = useState(() => String(page + 1));
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    setPageInput(String(page + 1));
  }, [page]);

  /** 解析并钳位输入页码，合法且不同于当前页时触发跳页回调 */
  function commitJump() {
    if (!onJumpPage || running) {
      setPageInput(String(page + 1));
      return;
    }
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
      setPageInput(String(page + 1));
      return;
    }
    const clampedOneBased =
      totalPages !== null
        ? Math.min(totalPages, Math.max(1, parsed))
        : Math.max(1, parsed);
    setPageInput(String(clampedOneBased));
    const targetIndex = clampedOneBased - 1;
    if (targetIndex !== page) {
      onJumpPage(targetIndex);
    }
  }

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

      {onJumpPage && (
        <div className="inline-flex items-center gap-1 text-muted-foreground">
          <span>第</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label="跳转到页码"
            disabled={running}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                skipNextBlurRef.current = true;
                commitJump();
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                skipNextBlurRef.current = true;
                setPageInput(String(page + 1));
                e.currentTarget.blur();
              }
            }}
            onBlur={() => {
              if (skipNextBlurRef.current) {
                skipNextBlurRef.current = false;
                return;
              }
              commitJump();
            }}
            className="h-6 w-12 rounded-md border border-input bg-background px-1.5 text-center font-mono text-xs text-foreground tabular-nums outline-none transition-colors focus:border-primary-accent focus:ring-2 focus:ring-ring/40 disabled:opacity-50 dark:bg-card/80"
          />
          <span className="tabular-nums">
            {totalPages !== null ? `/ ${totalPages} 页` : "页"}
          </span>
        </div>
      )}

      <span className="text-muted-foreground tabular-nums">
        {!onJumpPage && (
          <>
            第 {page + 1}
            {totalPages !== null && ` / ${totalPages}`} 页
          </>
        )}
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
