"use client";

import { useEffect, useState } from "react";
import {
  ArrowRightIcon,
  DatabaseIcon,
  LockIcon,
  NetworkIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  Share2Icon,
} from "lucide-react";

import {
  APP_SHORTCUTS,
  formatShortcut,
  isMacPlatform,
} from "@/components/shared/shortcut-manager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { connectionEnv, envLabel, isReadOnly } from "@/lib/connection-meta";
import { sortQuickConnections } from "@/lib/session-ux-helpers";
import {
  driverLabel,
  isFileBasedDriver,
  type StoredConnection,
} from "@/lib/tauri-api";

/** 未连接欢迎引导台属性 */
export interface WelcomeStageProps {
  /** 已保存的连接列表 */
  connections: StoredConnection[];
  /** 是否正在初始化加载连接列表 */
  loading: boolean;
  /** 新建连接回调 */
  onStartCreate: () => void;
  /** 打开某个连接会话 */
  onOpenSession: (conn: StoredConnection) => void;
  /** 打开全局快速切换面板 */
  onOpenPalette: () => void;
  /** 打开加密分享 / 导入弹窗 */
  onOpenShare: () => void;
  /** 打开应用设置中心 */
  onOpenSettings: () => void;
}

/**
 * Apple HIG 风格未连接欢迎台（§1.1）：
 * - 区分初始化加载骨架、无保存连接首次引导与已有连接快捷直连三种状态；
 * - 突出多跳 SSH 路由可视化定位，呈现清晰的快捷操作卡片与键盘提示，全程零 Emoji。
 */
export function WelcomeStage({
  connections,
  loading,
  onStartCreate,
  onOpenSession,
  onOpenPalette,
  onOpenShare,
  onOpenSettings,
}: WelcomeStageProps) {
  const [isMac, setIsMac] = useState(true);

  useEffect(() => {
    setIsMac(isMacPlatform());
  }, []);

  const paletteKey = formatShortcut(APP_SHORTCUTS.commandPalette, { isMac });
  const sidebarKey = formatShortcut(APP_SHORTCUTS.toggleConnectionSidebar, {
    isMac,
  });
  const settingsKey = formatShortcut(APP_SHORTCUTS.openSettings, { isMac });

  // 优先按最近使用时间（lastUsedAt）倒序展示前 4 条，无使用记录的保持原顺序
  const quickConnections = sortQuickConnections(connections, 4);

  if (loading && connections.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-background px-6">
        <div className="flex w-full max-w-md flex-col items-center gap-4">
          <div className="size-11 animate-pulse rounded-2xl bg-muted" />
          <div className="h-4 w-36 animate-pulse rounded-md bg-muted" />
          <div className="h-3 w-56 animate-pulse rounded-md bg-muted/70" />
          <div className="mt-2 grid w-full grid-cols-3 gap-2.5">
            <div className="h-20 animate-pulse rounded-xl bg-muted/60" />
            <div className="h-20 animate-pulse rounded-xl bg-muted/60" />
            <div className="h-20 animate-pulse rounded-xl bg-muted/60" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full overflow-y-auto bg-background px-6 py-10">
      <div className="m-auto flex w-full max-w-xl flex-col items-center gap-7">
        {/* 品牌徽标与定位说明 */}
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex items-center justify-center rounded-2xl border border-border bg-card px-4 py-3 shadow-xs">
            <img
              src="/logo.svg"
              alt="tiny-sql"
              className="h-8 w-auto"
              draggable={false}
            />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              欢迎使用 tiny-sql
            </h2>
            <p className="max-w-md text-balance text-xs leading-relaxed text-muted-foreground">
              多级 SSH 跳板机友好的 MySQL / PostgreSQL / SQLite 桌面客户端。
              {connections.length > 0
                ? "从左侧双击连接，或点击下方快捷入口直接开始。"
                : "创建你的第一条数据库连接，或在连接配置中直接导入 ~/.ssh/config 跳板链路。"}
            </p>
          </div>
        </div>

        {/* 核心快捷入口卡片 */}
        <div className="grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3">
          <button
            type="button"
            onClick={onStartCreate}
            className="group flex flex-col items-start gap-2 rounded-xl border border-border bg-card p-3.5 text-left shadow-2xs transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary-subtle text-primary dark:text-[#409CFF]">
              <PlusIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-foreground">
                新建连接
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                配置直连或 N 跳 SSH 隧道
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenPalette}
            className="group flex flex-col items-start gap-2 rounded-xl border border-border bg-card p-3.5 text-left shadow-2xs transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex size-8 items-center justify-center rounded-lg bg-info-subtle text-info-foreground">
              <SearchIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                <span>快速切换</span>
                <kbd className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] font-normal text-muted-foreground">
                  {paletteKey}
                </kbd>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                搜索连接、库表或 SQL 收藏
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenShare}
            className="group flex flex-col items-start gap-2 rounded-xl border border-border bg-card p-3.5 text-left shadow-2xs transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex size-8 items-center justify-center rounded-lg bg-success-subtle text-success-foreground">
              <Share2Icon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-foreground">
                加密导入 / 分享
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                独立口令导入团队连接配置
              </p>
            </div>
          </button>
        </div>

        {/* 已有连接时展示快捷直连列表 */}
        {quickConnections.length > 0 && (
          <div className="w-full space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground">
                快捷直连
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                共 {connections.length} 条连接
              </span>
            </div>
            <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
              {quickConnections.map((conn) => {
                const env = connectionEnv(conn);
                const envText = envLabel(env);
                const endpoint = isFileBasedDriver(conn.driver)
                  ? conn.database
                  : `${conn.host}:${conn.port}`;
                return (
                  <button
                    key={conn.id}
                    type="button"
                    onClick={() => onOpenSession(conn)}
                    className="group flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground group-hover:text-foreground">
                      <DatabaseIcon className="size-3.5" strokeWidth={1.75} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-foreground">
                          {conn.name}
                        </span>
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
                          >
                            {envText}
                          </Badge>
                        )}
                        {isReadOnly(conn) && (
                          <Badge variant="warning" size="xs">
                            <LockIcon className="size-2.5" strokeWidth={2} />
                            只读
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                        <span>{driverLabel(conn.driver)}</span>
                        <span>·</span>
                        <span className="truncate">{endpoint}</span>
                        {conn.ssh.enabled && !isFileBasedDriver(conn.driver) && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground">
                            ·
                            <NetworkIcon className="size-2.5" strokeWidth={1.75} />
                            SSH×{conn.ssh.hops.length}
                          </span>
                        )}
                      </div>
                    </div>
                    <ArrowRightIcon
                      className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                      strokeWidth={1.75}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 底部键盘快捷键提示栏 */}
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-border/70 pt-4 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px]">
              {paletteKey}
            </kbd>
            快速切换
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px]">
              {sidebarKey}
            </kbd>
            收起/展开侧栏
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onOpenSettings}
            className="h-6 gap-1.5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <kbd className="rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px]">
              {settingsKey}
            </kbd>
            <SettingsIcon className="size-3" strokeWidth={1.75} />
            应用设置
          </Button>
        </div>
      </div>
    </div>
  );
}
