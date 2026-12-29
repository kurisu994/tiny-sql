"use client";

import { useEffect, useState } from "react";
import {
  LockIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon,
  SettingsIcon,
  Share2Icon,
  ShieldCheckIcon,
  ShieldIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import {
  APP_SHORTCUTS,
  formatShortcut,
  isMacPlatform,
} from "@/components/shared/shortcut-manager";
import { Button } from "@/components/ui/button";
import {
  isFileBasedDriver,
  type SecurityStatus,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 顶层 macOS Overlay 标题栏属性 */
export interface WindowTitlebarProps {
  /** 连接侧栏当前是否收起 */
  sidebarCollapsed: boolean;
  /** 切换连接侧栏展开/收起 */
  onToggleSidebar: () => void;
  /** 主密码安全状态 */
  securityStatus: SecurityStatus;
  /** 当前活跃连接（侧栏收起时于顶栏保留持久连接身份） */
  activeConnection: StoredConnection | null;
  /** 当前活跃数据库名 */
  selectedDb: string | null;
  /** 当前活跃 Schema 名（仅 PostgreSQL） */
  selectedSchema: string | null;
  /** 是否处于会话视图中 */
  showingSession: boolean;
  /** 打开全局快速切换面板 */
  onOpenPalette: () => void;
  /** 打开安全设置 */
  onOpenSecurity: () => void;
  /** 打开加密分享弹窗 */
  onOpenShare: () => void;
  /** 打开应用设置中心 */
  onOpenSettings: () => void;
}

/**
 * 窗口级 macOS Overlay 标题栏（Apple HIG §2.1A）：
 * - 交通灯安全区（pl-[78px]）固定在最顶层窗口壳层，无论侧栏收起、欢迎页或会话页均不碰撞红黄绿按钮；
 * - 空白与品牌区标记 `data-tauri-drag-region` 支持原生窗口拖拽，交互控件严格排除拖拽属性；
 * - 严禁硬编码标题栏双击最大化，完全尊重 macOS 系统偏好。
 */
export function WindowTitlebar({
  sidebarCollapsed,
  onToggleSidebar,
  securityStatus,
  activeConnection,
  selectedDb,
  selectedSchema,
  showingSession,
  onOpenPalette,
  onOpenSecurity,
  onOpenShare,
  onOpenSettings,
}: WindowTitlebarProps) {
  // 默认按 macOS 留出交通灯安全区（避免桌面端首帧位移）；非 macOS 挂载后平滑切换
  const [isMac, setIsMac] = useState(true);

  useEffect(() => {
    setIsMac(isMacPlatform());
  }, []);

  const locked = securityStatus === "locked";
  const sidebarShortcut = formatShortcut(APP_SHORTCUTS.toggleConnectionSidebar, {
    isMac,
  });
  const paletteShortcut = formatShortcut(APP_SHORTCUTS.commandPalette, {
    isMac,
  });
  const settingsShortcut = formatShortcut(APP_SHORTCUTS.openSettings, {
    isMac,
  });

  const activeTarget =
    showingSession && activeConnection
      ? createOperationTarget(activeConnection, {
          database: selectedDb,
          schema: selectedSchema,
        })
      : null;

  return (
    <header
      data-tauri-drag-region
      className={cn(
        "flex h-10 shrink-0 items-center gap-2 border-b border-border bg-sidebar/95 pr-2.5 select-none",
        isMac ? "pl-[78px]" : "pl-2.5",
      )}
    >
      {/* 左侧：侧栏折叠开关与品牌标识 */}
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? "展开连接侧栏" : "收起连接侧栏"}
          aria-pressed={!sidebarCollapsed}
          title={`${sidebarCollapsed ? "展开连接侧栏" : "收起连接侧栏"}（${sidebarShortcut}）`}
          className="text-muted-foreground hover:text-foreground"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpenIcon className="size-4" strokeWidth={1.75} />
          ) : (
            <PanelLeftCloseIcon className="size-4" strokeWidth={1.75} />
          )}
        </Button>

        <div
          data-tauri-drag-region
          className="flex items-center gap-1.5 pl-0.5"
        >
          <img
            src="/logo.svg"
            alt="tiny-sql"
            className="pointer-events-none h-5 w-auto"
            draggable={false}
          />
          <span
            data-tauri-drag-region
            className="text-xs font-semibold tracking-tight text-foreground/90"
          >
            tiny-sql
          </span>
        </div>
      </div>

      {/* 中间：纯净拖拽留白；侧栏收起且处于会话中时呈现紧凑持久连接身份 */}
      <div
        data-tauri-drag-region
        className="flex h-full min-w-0 flex-1 items-center justify-center px-2"
      >
        {sidebarCollapsed && activeTarget && (
          <ConnectionIdentityBadge
            target={activeTarget}
            sshHopCount={
              activeConnection &&
              !isFileBasedDriver(activeConnection.driver) &&
              activeConnection.ssh.enabled
                ? activeConnection.ssh.hops.length
                : undefined
            }
            variant="compact"
            className="max-w-[420px] rounded-full border border-border/80 bg-card/85 px-2.5 py-0.5 shadow-2xs"
          />
        )}
      </div>

      {/* 右侧：快速切换、主密码安全状态、分享与设置 */}
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          disabled={locked}
          onClick={onOpenPalette}
          aria-label="快速切换"
          title={`快速切换（${paletteShortcut}）`}
          className="inline-flex h-7 items-center gap-2 rounded-lg border border-border bg-background/85 px-2.5 text-xs text-muted-foreground shadow-2xs transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 dark:bg-card/80"
        >
          <SearchIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="hidden sm:inline">快速切换…</span>
          <kbd className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
            {paletteShortcut}
          </kbd>
        </button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onOpenSecurity}
          disabled={locked}
          aria-label="主密码安全设置"
          title={
            securityStatus === "unlocked"
              ? "安全设置（主密码已解锁）"
              : securityStatus === "locked"
                ? "应用已锁定"
                : "主密码安全设置"
          }
          className={cn(
            securityStatus === "unlocked"
              ? "text-success hover:text-success"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {securityStatus === "unlocked" ? (
            <ShieldCheckIcon className="size-4" strokeWidth={1.75} />
          ) : securityStatus === "locked" ? (
            <LockIcon className="size-4" strokeWidth={1.75} />
          ) : (
            <ShieldIcon className="size-4" strokeWidth={1.75} />
          )}
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={locked}
          onClick={onOpenShare}
          aria-label="加密分享连接"
          title="加密分享连接"
          className="text-muted-foreground hover:text-foreground"
        >
          <Share2Icon className="size-4" strokeWidth={1.75} />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={locked}
          onClick={onOpenSettings}
          aria-label="打开设置"
          title={`设置（${settingsShortcut}）`}
          className="text-muted-foreground hover:text-foreground"
        >
          <SettingsIcon className="size-4" strokeWidth={1.75} />
        </Button>
      </div>
    </header>
  );
}
