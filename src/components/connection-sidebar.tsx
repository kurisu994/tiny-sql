"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  SearchIcon,
  Share2Icon,
  ShieldCheckIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useDragSort } from "@/hooks/use-drag-sort";
import {
  buildConnectionGroups,
  loadCollapsedGroups,
  reorderWithinGroup,
  saveCollapsedGroups,
  UNGROUPED_GROUP_KEY,
} from "@/lib/connection-groups";
import {
  connectionEnv,
  envDotClass,
  envLabel,
  isReadOnly,
} from "@/lib/connection-meta";
import {
  driverLabel,
  isFileBasedDriver,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { SecurityStatus } from "@/lib/tauri-api";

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
}

/**
 * 左侧连接列表侧栏（R3.2）：支持单层分组折叠、组内手动拖拽排序与右键操作菜单。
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
}: ConnectionSidebarProps) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(
    () => loadCollapsedGroups(),
  );

  // 同步外部 localStorage 变更兜底
  useEffect(() => {
    saveCollapsedGroups(collapsedGroups);
  }, [collapsedGroups]);

  const groupPlan = useMemo(
    () => buildConnectionGroups(connections),
    [connections],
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

  function toggleGroup(key: string) {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function renderConnectionItems(
    items: StoredConnection[],
    groupKey: string,
  ) {
    const showDropLine = activeGroup === groupKey;
    return (
      <ul className={cn(draggingId && "cursor-grabbing select-none")}>
        {items.map((c, index) => {
          const isOpen = openId === c.id;
          const isConnected = isOpen && sessionStatus === "connected";
          const connecting = sessionStatus === "connecting";
          return (
            <li
              key={c.id}
              data-drag-id={c.id}
              data-drag-group={groupKey}
              className={cn(
                "relative border-b border-neutral-100 dark:border-neutral-900",
                draggingId === c.id && "opacity-40",
              )}
            >
              {showDropLine && dropIndex === index && (
                <span className="pointer-events-none absolute inset-x-0 -top-px z-10 h-0.5 bg-blue-500" />
              )}
              {showDropLine &&
                dropIndex === items.length &&
                index === items.length - 1 && (
                  <span className="pointer-events-none absolute inset-x-0 -bottom-px z-10 h-0.5 bg-blue-500" />
                )}
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <button
                    onPointerDown={(e) => startDrag(c.id, e)}
                    onClick={() => {
                      if (consumeClickSuppression()) return;
                      onSelectId(c.id);
                    }}
                    onDoubleClick={() => onOpenSession(c)}
                    title="双击连接，组内拖动排序，右键更多操作"
                    className={cn(
                      "flex w-full min-w-0 flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-neutral-50 data-[state=open]:bg-blue-50 dark:hover:bg-neutral-900 dark:data-[state=open]:bg-blue-950",
                      selectedId === c.id && "bg-blue-50 dark:bg-blue-950",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate text-sm font-medium">
                      <span
                        className={cn(
                          "inline-block h-2 w-2 shrink-0 rounded-full",
                          envDotClass(connectionEnv(c)),
                        )}
                        title={envLabel(connectionEnv(c)) || "无环境标签"}
                      />
                      {c.name}
                      {isOpen && <span className="ml-1 text-green-600">●</span>}
                      {isReadOnly(c) && (
                        <span className="rounded bg-neutral-200 px-1 text-[10px] font-normal dark:bg-neutral-800">
                          只读
                        </span>
                      )}
                      {envLabel(connectionEnv(c)) && (
                        <span className="text-[10px] font-normal text-neutral-500">
                          {envLabel(connectionEnv(c))}
                        </span>
                      )}
                    </span>
                    <span className="truncate text-xs text-neutral-500">
                      {driverLabel(c.driver)} ·{" "}
                      {isFileBasedDriver(c.driver)
                        ? c.database
                        : `${c.host}:${c.port}`}
                      {c.ssh.enabled && !isFileBasedDriver(c.driver)
                        ? ` · SSH×${c.ssh.hops.length}`
                        : ""}
                    </span>
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent
                  className="w-44"
                  onCloseAutoFocus={(e) => e.preventDefault()}
                >
                  <ContextMenuItem
                    disabled={isOpen || connecting}
                    onSelect={() => onOpenSession(c)}
                  >
                    连接
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={!isOpen}
                    onSelect={() => onCloseSession()}
                  >
                    断开连接
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={!isOpen || connecting}
                    onSelect={() => onReconnectSession(c)}
                  >
                    重连
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    disabled={connecting}
                    onSelect={() => onOpenSession(c)}
                  >
                    进入命令列界面
                  </ContextMenuItem>
                  <ContextMenuItem
                    disabled={
                      !isConnected || c.driver !== "mysql" || isReadOnly(c)
                    }
                    onSelect={() => onCreateDatabase(c)}
                  >
                    新建数据库
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => onOpenEdit(c)}>
                    编辑连接
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => onDuplicate(c)}>
                    复制连接
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    variant="destructive"
                    onSelect={() => onDelete(c)}
                  >
                    删除连接
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <aside className="flex w-72 flex-col border-r border-neutral-200 dark:border-neutral-800">
      <div className="flex items-center justify-between border-b border-neutral-200 p-3 dark:border-neutral-800">
        <h1 className="flex min-w-0 items-center">
          <img
            src="/logo.svg"
            alt="tiny-sql"
            className="h-8 w-auto"
            draggable={false}
          />
        </h1>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            title="快速切换（⌘K）"
            aria-label="快速切换"
            disabled={securityStatus === "locked"}
            onClick={onOpenPalette}
          >
            <SearchIcon data-icon="inline-start" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            title={
              securityStatus === "unlocked"
                ? "安全设置（主密码已解锁）"
                : "安全设置"
            }
            onClick={onOpenSecurity}
            className={
              securityStatus === "unlocked"
                ? "text-emerald-600 dark:text-emerald-400"
                : undefined
            }
          >
            <ShieldCheckIcon data-icon="inline-start" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            title="加密分享连接"
            disabled={securityStatus === "locked"}
            onClick={onOpenShare}
          >
            <Share2Icon data-icon="inline-start" />
          </Button>
          <Button type="button" size="sm" onClick={onStartCreate}>
            <PlusIcon data-icon="inline-start" />
            新建
          </Button>
        </div>
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto">
        {loading && connections.length === 0 && (
          <p className="p-3 text-sm text-neutral-500">加载中…</p>
        )}
        {error && <p className="p-3 text-sm text-red-600">{error}</p>}
        {!loading && connections.length === 0 && !error && (
          <p className="p-3 text-sm text-neutral-500">
            还没有连接，点「+ 新建」开始。
          </p>
        )}

        {!groupPlan.hasGroups &&
          groupPlan.buckets.length === 1 &&
          renderConnectionItems(
            groupPlan.buckets[0].connections,
            UNGROUPED_GROUP_KEY,
          )}

        {groupPlan.hasGroups &&
          groupPlan.buckets.map((bucket) => {
            const collapsed = Boolean(collapsedGroups[bucket.key]);
            return (
              <div
                key={bucket.key}
                className="border-b border-neutral-100 last:border-b-0 dark:border-neutral-900"
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(bucket.key)}
                  aria-expanded={!collapsed}
                  className="flex w-full items-center gap-1.5 bg-neutral-50/70 px-2.5 py-1.5 text-left text-xs font-medium text-neutral-600 hover:bg-neutral-100 dark:bg-neutral-900/50 dark:text-neutral-400 dark:hover:bg-neutral-800/70"
                >
                  {collapsed ? (
                    <ChevronRightIcon className="size-3.5 shrink-0" />
                  ) : (
                    <ChevronDownIcon className="size-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{bucket.label}</span>
                  <span className="shrink-0 text-[11px] text-neutral-400">
                    {bucket.connections.length}
                  </span>
                </button>
                {!collapsed &&
                  renderConnectionItems(bucket.connections, bucket.key)}
              </div>
            );
          })}
      </div>
    </aside>
  );
}
