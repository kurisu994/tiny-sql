"use client";

import {
  AlertTriangleIcon,
  GitCompareIcon,
  KeyRoundIcon,
  Loader2Icon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  PanelLeftOpenIcon,
  RotateCwIcon,
  ShieldAlertIcon,
  Table2Icon,
  UnplugIcon,
  WaypointsIcon,
  XIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import {
  APP_SHORTCUTS,
  formatShortcut,
} from "@/components/shared/shortcut-manager";
import { Button } from "@/components/ui/button";
import {
  isFileBasedDriver,
  translateError,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { TopologyRttMetric, WorkspaceView } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

export interface WorkspaceToolbarProps {
  connection: StoredConnection;
  status: "idle" | "connecting" | "connected" | "error";
  runtimeSessionId: string | null;
  selectedDb: string | null;
  selectedSchema: string | null;
  activeTable: string | null;
  databaseRtt: TopologyRttMetric;
  workspace: WorkspaceView;
  onWorkspaceChange: (workspace: WorkspaceView) => void;
  schemaSidebarCollapsed: boolean;
  onToggleSchemaSidebar: () => void;
  lostHops: number[];
  errorMsg: string | null;
  pendingDbSwitch: string | null;
  onReconnect: () => void;
  onDisconnect: () => void;
  /** 连接中态取消正在进行的握手 */
  onCancelConnect?: () => void;
  onSwitchDatabase: () => void;
}

const WORKSPACE_ITEMS: ReadonlyArray<{
  id: WorkspaceView;
  label: string;
  Icon: typeof Table2Icon;
}> = [
  { id: "browse", label: "浏览", Icon: Table2Icon },
  { id: "er", label: "关系图", Icon: WaypointsIcon },
  { id: "compare", label: "对比", Icon: GitCompareIcon },
  { id: "privilege", label: "权限", Icon: KeyRoundIcon },
];

const HOST_KEY_MISMATCH_TEXT = translateError("error.ssh.host_key_mismatch");

/**
 * 会话统一顶栏与告警堆叠条（Apple HIG Unified Toolbar §2.1 / §3.2.1）：
 * - 左侧呈现侧栏折叠按钮与持久连接身份胶囊（完整环境文字 + 应用只读 + 延迟）；
 * - 中央提供 Apple Segmented Control 切换「浏览 | 关系图 | 对比 | 权限」；
 * - 底部有序展示断链告警、切库引导与 MITM 只读跳转（严禁提供忽略指纹按钮）。
 */
export function WorkspaceToolbar({
  connection,
  status,
  runtimeSessionId,
  selectedDb,
  selectedSchema,
  activeTable,
  databaseRtt,
  workspace,
  onWorkspaceChange,
  schemaSidebarCollapsed,
  onToggleSchemaSidebar,
  lostHops,
  errorMsg,
  pendingDbSwitch,
  onReconnect,
  onDisconnect,
  onCancelConnect,
  onSwitchDatabase,
}: WorkspaceToolbarProps) {
  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const updateSettings = useSettingsStore((s) => s.update);
  const openSettingsTo = useSettingsStore((s) => s.openSettingsTo);

  const connected = status === "connected";
  const connecting = status === "connecting";
  const sshHopCount =
    !isFileBasedDriver(connection.driver) && connection.ssh.enabled
      ? connection.ssh.hops.length
      : 0;
  const rttMs =
    databaseRtt.rttState === "measured" ? databaseRtt.rttMs : null;

  const target = createOperationTarget(connection, {
    runtimeSessionId,
    database: selectedDb ?? connection.database,
    schema: connection.driver === "postgresql" ? selectedSchema : null,
    table: activeTable,
  });

  const isHostKeyMismatch =
    errorMsg !== null && errorMsg.includes(HOST_KEY_MISMATCH_TEXT);

  const connSidebarShortcut = formatShortcut(
    APP_SHORTCUTS.toggleConnectionSidebar,
  );
  const schemaSidebarShortcut = formatShortcut(
    APP_SHORTCUTS.toggleSchemaSidebar,
  );

  return (
    <header className="shrink-0">
      {/* Unified Toolbar 主行（留白处支持窗口拖拽，交互控件明确排除拖拽） */}
      <div
        data-tauri-drag-region=""
        className="flex h-11 items-center gap-2 border-b border-border bg-sidebar/90 px-3"
      >
        {/* 左区：侧栏折叠 + 持久连接身份胶囊 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              updateSettings({ sidebarCollapsed: !sidebarCollapsed })
            }
            aria-label={sidebarCollapsed ? "展开连接侧栏" : "收起连接侧栏"}
            title={`${sidebarCollapsed ? "展开连接侧栏" : "收起连接侧栏"} (${connSidebarShortcut})`}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpenIcon className="size-4" strokeWidth={1.75} />
            ) : (
              <PanelLeftCloseIcon className="size-4" strokeWidth={1.75} />
            )}
          </button>

          {workspace === "browse" && (
            <button
              type="button"
              onClick={onToggleSchemaSidebar}
              aria-label={
                schemaSidebarCollapsed ? "展开对象树侧栏" : "收起对象树侧栏"
              }
              title={`${schemaSidebarCollapsed ? "展开对象树侧栏" : "收起对象树侧栏"} (${schemaSidebarShortcut})`}
              className={cn(
                "inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
                schemaSidebarCollapsed
                  ? "text-muted-foreground"
                  : "bg-accent/70 text-foreground",
              )}
            >
              <PanelLeftIcon className="size-4" strokeWidth={1.75} />
            </button>
          )}

          <ConnectionIdentityBadge
            target={target}
            sshHopCount={sshHopCount}
            rttMs={rttMs}
            variant="header"
            className="min-w-0"
          />

          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-none font-medium",
              connected
                ? "bg-success-subtle text-success-foreground"
                : status === "error"
                  ? "bg-danger-subtle text-danger-foreground"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {connecting ? (
              <Loader2Icon
                className="size-3 animate-spin"
                strokeWidth={2}
                aria-hidden="true"
              />
            ) : (
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  connected
                    ? "bg-success"
                    : status === "error"
                      ? "bg-danger"
                      : "bg-muted-foreground",
                )}
              />
            )}
            <span>
              {connected ? "已连接" : status === "error" ? "连接失败" : "连接中"}
            </span>
          </span>
        </div>

        {/* 中区：Apple Segmented Control 工作区切换 */}
        <div
          role="group"
          aria-label="工作区视图"
          className="inline-flex shrink-0 items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/75"
        >
          {WORKSPACE_ITEMS.map(({ id, label, Icon }) => {
            const active = workspace === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onWorkspaceChange(id)}
                aria-label={label}
                aria-pressed={active}
                title={label}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-all",
                  active
                    ? "bg-background text-foreground shadow-2xs dark:bg-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span className="hidden md:inline">{label}</span>
              </button>
            );
          })}
        </div>

        {/* 右区：连接中提供取消连接，其余态展示重连 / 断开 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {connecting && onCancelConnect ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCancelConnect}
              title="取消当前连接握手"
              className="text-muted-foreground hover:text-destructive"
            >
              <XIcon className="size-3.5" strokeWidth={1.75} />
              取消连接
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onReconnect}
                disabled={connecting}
                title="重新建立当前连接"
              >
                <RotateCwIcon
                  className={cn("size-3.5", connecting && "animate-spin")}
                  strokeWidth={1.75}
                />
                重连
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onDisconnect}
                disabled={connecting}
                title="断开当前连接"
                className="text-muted-foreground hover:text-destructive"
              >
                <UnplugIcon className="size-3.5" strokeWidth={1.75} />
                断开
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 统一告警堆叠区：断链告警与错误 / 待切库提示有序呈现 */}
      {lostHops.length > 0 && (
        <div
          role="alert"
          className="flex items-center gap-2.5 border-b border-danger/25 bg-danger-subtle px-3 py-1.5 text-xs text-danger-foreground"
        >
          <AlertTriangleIcon
            className="size-3.5 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1">
            第 {lostHops.map((h) => h + 1).join("、")} 跳 SSH 隧道已断开，请重连。
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onReconnect}
            className="shrink-0 border-danger/35 bg-background/80 text-danger-foreground hover:bg-background"
          >
            立即重连
          </Button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className={cn(
            "flex items-center gap-2.5 border-b px-3 py-1.5 text-xs",
            isHostKeyMismatch
              ? "border-danger/25 bg-danger-subtle text-danger-foreground"
              : "border-warning/25 bg-warning-subtle text-warning-foreground",
          )}
        >
          {isHostKeyMismatch ? (
            <ShieldAlertIcon
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ) : (
            <AlertTriangleIcon
              className="size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
          <span className="min-w-0 flex-1 break-words">{errorMsg}</span>
          {isHostKeyMismatch && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openSettingsTo("trusted-hosts")}
              className="shrink-0 border-danger/35 bg-background/80 text-danger-foreground hover:bg-background"
            >
              前往设置 → 信任主机
            </Button>
          )}
          {pendingDbSwitch && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onSwitchDatabase}
              disabled={connecting}
              className="shrink-0 border-warning/35 bg-background/80 text-warning-foreground hover:bg-background"
            >
              切换到 {pendingDbSwitch}
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
