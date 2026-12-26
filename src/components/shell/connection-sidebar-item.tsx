"use client";

import type React from "react";
import {
  CopyIcon,
  DatabaseIcon,
  Loader2Icon,
  LockIcon,
  NetworkIcon,
  PencilIcon,
  PlugIcon,
  RotateCwIcon,
  TerminalIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { connectionEnv, envLabel, isReadOnly } from "@/lib/connection-meta";
import {
  driverLabel,
  isFileBasedDriver,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 侧栏单条连接项属性 */
export interface ConnectionSidebarItemProps {
  connection: StoredConnection;
  groupKey: string;
  isSelected: boolean;
  isOpen: boolean;
  isBackgroundOpen: boolean;
  sessionStatus: "idle" | "connecting" | "connected" | "error";
  isDragging: boolean;
  showTopDropLine: boolean;
  showBottomDropLine: boolean;
  onStartDrag: (id: string, event: React.PointerEvent) => void;
  consumeClickSuppression: () => boolean;
  onSelectId: (id: string) => void;
  onOpenEdit: (conn: StoredConnection) => void;
  onOpenSession: (conn: StoredConnection) => void;
  onReconnectSession: (conn: StoredConnection) => void;
  onCloseSession: () => void;
  onDuplicate: (conn: StoredConnection) => void;
  onDelete: (conn: StoredConnection) => void;
  onCreateDatabase: (conn: StoredConnection) => void;
}

/**
 * 侧栏单条 Apple Finder 圆角胶囊连接项（保留 `data-drag-id`/`data-drag-group` 与 8 项右键菜单）。
 */
export function ConnectionSidebarItem({
  connection: c,
  groupKey,
  isSelected,
  isOpen,
  isBackgroundOpen,
  sessionStatus,
  isDragging,
  showTopDropLine,
  showBottomDropLine,
  onStartDrag,
  consumeClickSuppression,
  onSelectId,
  onOpenEdit,
  onOpenSession,
  onReconnectSession,
  onCloseSession,
  onDuplicate,
  onDelete,
  onCreateDatabase,
}: ConnectionSidebarItemProps) {
  const isConnected = isOpen && sessionStatus === "connected";
  const isConnectingThis = isOpen && sessionStatus === "connecting";
  const isErrorThis = isOpen && sessionStatus === "error";
  const connecting = sessionStatus === "connecting";
  const env = connectionEnv(c);
  const envText = envLabel(env);
  const endpoint = isFileBasedDriver(c.driver)
    ? c.database
    : `${c.host}:${c.port}`;

  return (
    <li
      data-drag-id={c.id}
      data-drag-group={groupKey}
      className={cn("relative", isDragging && "opacity-40")}
    >
      {showTopDropLine && (
        <span className="pointer-events-none absolute inset-x-1 -top-0.5 z-10 h-0.5 rounded-full bg-primary-accent" />
      )}
      {showBottomDropLine && (
        <span className="pointer-events-none absolute inset-x-1 -bottom-0.5 z-10 h-0.5 rounded-full bg-primary-accent" />
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            type="button"
            onPointerDown={(e) => onStartDrag(c.id, e)}
            onClick={() => {
              if (consumeClickSuppression()) return;
              onSelectId(c.id);
            }}
            onDoubleClick={() => onOpenSession(c)}
            title={`${c.name} · ${driverLabel(c.driver)} · ${endpoint}${
              isBackgroundOpen ? "（后台已打开，可用于对比台）" : ""
            } — 双击连接，组内拖动排序，右键更多操作`}
            className={cn(
              "group flex w-full min-w-0 flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
              isOpen
                ? "bg-primary-subtle/90 text-foreground ring-1 ring-primary/20"
                : isSelected
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/70 data-[state=open]:bg-sidebar-accent",
            )}
          >
            <span className="flex w-full min-w-0 items-center gap-1.5 text-[13px] leading-snug font-medium">
              {isConnectingThis ? (
                <Loader2Icon
                  className="size-3 shrink-0 animate-spin text-primary-accent"
                  aria-label="连接中"
                />
              ) : isConnected ? (
                <span
                  className="size-2 shrink-0 rounded-full bg-success"
                  title="当前已连接"
                />
              ) : isErrorThis ? (
                <span
                  className="size-2 shrink-0 rounded-full bg-danger"
                  title="连接失败"
                />
              ) : isBackgroundOpen ? (
                <span
                  className="size-2 shrink-0 rounded-full border-[1.5px] border-success bg-transparent"
                  title="已在后台保持连接"
                />
              ) : (
                <span
                  className="size-2 shrink-0 rounded-full bg-muted-foreground/30"
                  aria-hidden="true"
                />
              )}

              <span className="min-w-0 flex-1 truncate">{c.name}</span>

              {envText && (
                <Badge
                  variant={
                    env === "prod"
                      ? "danger"
                      : env === "staging"
                        ? "warning"
                        : "info"
                  }
                  size="xs"
                  className="shrink-0 font-semibold"
                >
                  {envText}
                </Badge>
              )}
              {isReadOnly(c) && (
                <Badge
                  variant="warning"
                  size="xs"
                  className="shrink-0"
                  title="应用只读保护"
                >
                  <LockIcon className="size-2.5" strokeWidth={2} />
                  只读
                </Badge>
              )}
            </span>

            <span className="flex w-full min-w-0 items-center gap-1 pl-3.5 font-mono text-[11px] text-muted-foreground tabular-nums">
              <span className="shrink-0">{driverLabel(c.driver)}</span>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate">{endpoint}</span>
              {c.ssh.enabled && !isFileBasedDriver(c.driver) && (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground/90">
                  <span aria-hidden="true">·</span>
                  <NetworkIcon
                    className="size-2.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  SSH×{c.ssh.hops.length}
                </span>
              )}
            </span>
          </button>
        </ContextMenuTrigger>

        <ContextMenuContent
          className="w-48"
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <ContextMenuItem
            disabled={isOpen || connecting}
            onSelect={() => onOpenSession(c)}
          >
            <PlugIcon strokeWidth={1.75} />
            连接
          </ContextMenuItem>
          <ContextMenuItem disabled={!isOpen} onSelect={() => onCloseSession()}>
            <UnplugIcon strokeWidth={1.75} />
            断开连接
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!isOpen || connecting}
            onSelect={() => onReconnectSession(c)}
          >
            <RotateCwIcon strokeWidth={1.75} />
            重连
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={connecting}
            onSelect={() => onOpenSession(c)}
          >
            <TerminalIcon strokeWidth={1.75} />
            进入命令列界面
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!isConnected || c.driver !== "mysql" || isReadOnly(c)}
            onSelect={() => onCreateDatabase(c)}
          >
            <DatabaseIcon strokeWidth={1.75} />
            新建数据库
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onOpenEdit(c)}>
            <PencilIcon strokeWidth={1.75} />
            编辑连接
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onDuplicate(c)}>
            <CopyIcon strokeWidth={1.75} />
            复制连接
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onSelect={() => onDelete(c)}
          >
            <Trash2Icon strokeWidth={1.75} />
            删除连接
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </li>
  );
}
