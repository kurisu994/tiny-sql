"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  Share2Icon,
  ShieldCheckIcon,
  ShieldIcon,
} from "lucide-react";

import { ConnectionSidebarItem } from "@/components/shell/connection-sidebar-item";
import { Button } from "@/components/ui/button";
import { useDragSort } from "@/hooks/use-drag-sort";
import {
  buildConnectionGroups,
  loadCollapsedGroups,
  reorderWithinGroup,
  saveCollapsedGroups,
  UNGROUPED_GROUP_KEY,
} from "@/lib/connection-groups";
import type { SecurityStatus, StoredConnection } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import {
  clampSidebarWidth,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "@/stores/settings-store";

export interface ConnectionSidebarProps {
  connections: StoredConnection[];
  loading: boolean;
  error: string | null;
  selectedId: string | null;
  openId: string | null;
  sessionStatus: "idle" | "connecting" | "connected" | "error";
  securityStatus: SecurityStatus;
  onSelectId: (id: string) => void;
  onStartCreate: () => void;
  onOpenEdit: (conn: StoredConnection) => void;
  onOpenSession: (conn: StoredConnection) => void;
  onReconnectSession: (conn: StoredConnection) => void;
  onCloseSession: () => void;
  onDuplicate: (conn: StoredConnection) => void;
  onDelete: (conn: StoredConnection) => void;
  onCreateDatabase: (conn: StoredConnection) => void;
  onReorder: (ids: string[]) => void;
  onOpenSecurity: () => void;
  onOpenShare: () => void;
  onOpenPalette: () => void;
  /** 后台仍保持打开的连接 ID（供对比台使用；可选，向后兼容） */
  openSessionIds?: string[];
  /** 是否收起侧栏（可选，默认展开） */
  collapsed?: boolean;
  /** 侧栏宽度（px，可选，默认 240） */
  width?: number;
  /** 拖拽或键盘调整侧栏宽度回调（可选） */
  onWidthChange?: (width: number) => void;
  /** 打开应用设置中心回调（可选） */
  onOpenSettings?: () => void;
}

const DEFAULT_WIDTH = 240;

/**
 * 左侧 Apple Finder / TablePlus 风格连接侧栏：
 * - 支持折叠、指针拖拽与键盘调宽（持久化于 settings-store）；
 * - 严格沿用 pointer 事件拖拽排序（`data-drag-id` / `data-drag-group`），不引入 HTML5 draggable；
 * - 清晰区分单选、当前激活会话、后台已打开会话、连接中与错误五态，生产环境始终展示完整文字胶囊。
 */
export function ConnectionSidebar({
  connections,
  loading,
  error,
  selectedId,
  openId,
  sessionStatus,
  securityStatus,
  onSelectId,
  onStartCreate,
  onOpenEdit,
  onOpenSession,
  onReconnectSession,
  onCloseSession,
  onDuplicate,
  onDelete,
  onCreateDatabase,
  onReorder,
  onOpenSecurity,
  onOpenShare,
  onOpenPalette,
  openSessionIds = [],
  collapsed = false,
  width = DEFAULT_WIDTH,
  onWidthChange,
  onOpenSettings,
}: ConnectionSidebarProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    () => loadCollapsedGroups(),
  );
  const [resizing, setResizing] = useState(false);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    saveCollapsedGroups(collapsedGroups);
  }, [collapsedGroups]);

  useEffect(
    () => () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    },
    [],
  );

  const groupPlan = useMemo(
    () => buildConnectionGroups(connections),
    [connections],
  );
  const openSessionSet = useMemo(
    () => new Set(openSessionIds),
    [openSessionIds],
  );

  const {
    containerRef: listRef,
    draggingId,
    activeGroup,
    dropIndex,
    startDrag,
    consumeClickSuppression,
  } = useDragSort<HTMLDivElement>(
    connections.map((c) => c.id),
    (nextGroupIds, groupKey) => {
      const merged = reorderWithinGroup(
        connections,
        groupKey ?? UNGROUPED_GROUP_KEY,
        nextGroupIds,
      );
      onReorder(merged);
    },
    { groupAttr: "data-drag-group" },
  );

  if (collapsed) return null;

  const effectiveWidth = clampSidebarWidth(liveWidth ?? width);

  function toggleGroup(key: string) {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function startResize(event: React.PointerEvent) {
    if (!onWidthChange || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = effectiveWidth;
    setResizing(true);

    const onMove = (e: PointerEvent) => {
      const next = clampSidebarWidth(startWidth + (e.clientX - startX));
      setLiveWidth(next);
    };
    const finish = (e: PointerEvent) => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      const next = clampSidebarWidth(startWidth + (e.clientX - startX));
      setResizing(false);
      setLiveWidth(null);
      onWidthChange(next);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    resizeCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }

  function handleResizeKeyDown(event: React.KeyboardEvent) {
    if (!onWidthChange) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onWidthChange(clampSidebarWidth(effectiveWidth - 16));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onWidthChange(clampSidebarWidth(effectiveWidth + 16));
    } else if (event.key === "Home") {
      event.preventDefault();
      onWidthChange(SIDEBAR_WIDTH_MIN);
    } else if (event.key === "End") {
      event.preventDefault();
      onWidthChange(SIDEBAR_WIDTH_MAX);
    }
  }

  function renderConnectionItems(
    items: StoredConnection[],
    groupKey: string,
  ) {
    const showDropLine = activeGroup === groupKey;
    return (
      <ul
        className={cn(
          "space-y-0.5 px-2 py-1",
          draggingId && "cursor-grabbing select-none",
        )}
      >
        {items.map((c, index) => (
          <ConnectionSidebarItem
            key={c.id}
            connection={c}
            groupKey={groupKey}
            isSelected={selectedId === c.id}
            isOpen={openId === c.id}
            isBackgroundOpen={openId !== c.id && openSessionSet.has(c.id)}
            sessionStatus={sessionStatus}
            isDragging={draggingId === c.id}
            showTopDropLine={showDropLine && dropIndex === index}
            showBottomDropLine={
              showDropLine &&
              dropIndex === items.length &&
              index === items.length - 1
            }
            onStartDrag={startDrag}
            consumeClickSuppression={consumeClickSuppression}
            onSelectId={onSelectId}
            onOpenEdit={onOpenEdit}
            onOpenSession={onOpenSession}
            onReconnectSession={onReconnectSession}
            onCloseSession={onCloseSession}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
            onCreateDatabase={onCreateDatabase}
          />
        ))}
      </ul>
    );
  }

  return (
    <aside
      style={{ width: `${effectiveWidth}px` }}
      className={cn(
        "relative flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        resizing && "select-none",
      )}
    >
      {/* 侧栏顶栏：分区标题与新建按钮 */}
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            连接
          </span>
          {connections.length > 0 && (
            <span className="rounded-full bg-sidebar-accent px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums">
              {connections.length}
            </span>
          )}
        </div>
        <Button
          type="button"
          size="xs"
          onClick={onStartCreate}
          className="h-6 rounded-md px-2 text-xs"
        >
          <PlusIcon data-icon="inline-start" strokeWidth={2} />
          新建
        </Button>
      </div>

      {/* Finder 风格快速过滤触发条 */}
      <div className="px-2.5 pb-2">
        <button
          type="button"
          disabled={securityStatus === "locked"}
          onClick={onOpenPalette}
          aria-label="搜索连接或表"
          className="flex h-7 w-full items-center gap-2 rounded-lg border border-sidebar-border bg-background/80 px-2 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 dark:bg-card/60"
        >
          <SearchIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate text-left">快速跳转…</span>
          <kbd className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* 连接列表区（保留 pointer 拖拽排序容器 ref） */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {loading && connections.length === 0 && (
          <div className="space-y-1.5 px-2.5 py-2">
            <div className="h-11 animate-pulse rounded-lg bg-sidebar-accent/70" />
            <div className="h-11 animate-pulse rounded-lg bg-sidebar-accent/50" />
            <div className="h-11 animate-pulse rounded-lg bg-sidebar-accent/40" />
          </div>
        )}
        {error && (
          <div className="mx-2.5 my-2 rounded-lg border border-destructive/20 bg-danger-subtle px-2.5 py-2 text-xs text-danger-foreground">
            {error}
          </div>
        )}
        {!loading && connections.length === 0 && !error && (
          <div className="mx-2.5 my-3 rounded-xl border border-dashed border-sidebar-border px-3 py-4 text-center">
            <p className="text-xs leading-relaxed text-muted-foreground text-balance">
              还没有保存的连接，点右上角「新建」开始。
            </p>
          </div>
        )}

        {!groupPlan.hasGroups &&
          groupPlan.buckets.length === 1 &&
          renderConnectionItems(
            groupPlan.buckets[0].connections,
            UNGROUPED_GROUP_KEY,
          )}

        {groupPlan.hasGroups &&
          groupPlan.buckets.map((bucket) => {
            const collapsedBucket = Boolean(collapsedGroups[bucket.key]);
            return (
              <div key={bucket.key} className="mb-1 last:mb-0">
                <button
                  type="button"
                  onClick={() => toggleGroup(bucket.key)}
                  aria-expanded={!collapsedBucket}
                  className="flex w-full items-center gap-1.5 px-3 py-1 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:bg-sidebar-accent focus-visible:outline-none"
                >
                  {collapsedBucket ? (
                    <ChevronRightIcon className="size-3 shrink-0" strokeWidth={2} />
                  ) : (
                    <ChevronDownIcon className="size-3 shrink-0" strokeWidth={2} />
                  )}
                  <span className="min-w-0 flex-1 truncate">{bucket.label}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground/80 tabular-nums">
                    {bucket.connections.length}
                  </span>
                </button>
                {!collapsedBucket &&
                  renderConnectionItems(bucket.connections, bucket.key)}
              </div>
            );
          })}
      </div>

      {/* 底部工具条：主密码状态、加密分享与应用设置 */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-t border-sidebar-border px-2">
        <button
          type="button"
          onClick={onOpenSecurity}
          disabled={securityStatus === "locked"}
          title={
            securityStatus === "unlocked"
              ? "主密码已启用并解锁"
              : "主密码安全设置"
          }
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
            securityStatus === "unlocked"
              ? "text-success-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {securityStatus === "unlocked" ? (
            <ShieldCheckIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          ) : (
            <ShieldIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          )}
          <span className="truncate">
            {securityStatus === "unlocked" ? "主密码保护中" : "安全设置"}
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="加密分享连接"
            aria-label="加密分享连接"
            disabled={securityStatus === "locked"}
            onClick={onOpenShare}
            className="text-muted-foreground hover:text-foreground"
          >
            <Share2Icon strokeWidth={1.75} />
          </Button>
          {onOpenSettings && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title="应用设置（⌘,）"
              aria-label="应用设置"
              disabled={securityStatus === "locked"}
              onClick={onOpenSettings}
              className="text-muted-foreground hover:text-foreground"
            >
              <SettingsIcon strokeWidth={1.75} />
            </Button>
          )}
        </div>
      </div>

      {/* 右侧隐形宽热区拖拽分隔条（§2.5 命中热区 >= 10px，支持方向键调宽与双击复位） */}
      {onWidthChange && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整连接侧栏宽度"
          aria-valuemin={SIDEBAR_WIDTH_MIN}
          aria-valuemax={SIDEBAR_WIDTH_MAX}
          aria-valuenow={effectiveWidth}
          onPointerDown={startResize}
          onKeyDown={handleResizeKeyDown}
          onDoubleClick={() => onWidthChange(DEFAULT_WIDTH)}
          title="拖动调整宽度，双击恢复默认"
          className={cn(
            "group absolute top-0 -right-1.5 z-20 h-full w-3 cursor-col-resize outline-none",
            "focus-visible:after:bg-primary-accent",
            "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:transition-colors after:content-['']",
            resizing
              ? "after:bg-primary-accent"
              : "hover:after:bg-primary-accent/60",
          )}
        />
      )}
    </aside>
  );
}
