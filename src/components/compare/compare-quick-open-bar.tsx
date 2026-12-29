"use client";

import { useState } from "react";
import { Loader2Icon, PlugZapIcon, PlusIcon } from "lucide-react";

import {
  connectionApi,
  dbApi,
  driverLabel,
  translateError,
  type StoredConnection,
} from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

/** CompareQuickOpenBar 公开属性契约 */
export interface CompareQuickOpenBarProps {
  /** 同方言且当前尚未打开的已保存连接列表 */
  candidates: StoredConnection[];
  /** 外层对比/执行锁定态 */
  disabled?: boolean;
  /** 打开成功后的提示回调 */
  onOpened?: (connection: StoredConnection) => void;
  /** 打开失败（非口令拦截）时的错误提示回调 */
  onError?: (message: string) => void;
}

/** 提取后端返回的错误 key，兼容字符串与结构化错误对象 */
function extractErrorKey(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "key" in error) {
    const key = Reflect.get(error, "key");
    if (typeof key === "string") return key;
  }
  return String(error);
}

/**
 * 对比台目标选择器下方的「快捷打开连接」显式胶囊栏：
 * - 严格遵守不从 `<select>` 隐式 `connection_open` 的红线，必须由用户主动点击胶囊按钮；
 * - 打开成功后将新会话直接注册进 `useSessionStore.openSessions` 并停留在当前对比台不跳走；
 * - 若遇 SSH 私钥口令拦截（`error.ssh.invalid_passphrase`），转交 `useSessionStore.getState().open` 唤起口令弹窗。
 */
export function CompareQuickOpenBar({
  candidates,
  disabled = false,
  onOpened,
  onError,
}: CompareQuickOpenBarProps) {
  const [openingIds, setOpeningIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  if (candidates.length === 0) return null;

  async function handleQuickOpen(conn: StoredConnection) {
    if (disabled || openingIds.has(conn.id)) return;
    setOpeningIds((prev) => new Set(prev).add(conn.id));
    try {
      const sessionId = await connectionApi.open(conn.id);
      useSessionStore.setState((state) => ({
        openSessions: [
          ...state.openSessions.filter((item) => item.id !== conn.id),
          { id: conn.id, sessionId, connection: conn },
        ],
      }));

      // MySQL 静默补充服务端版本，供结构同步列改名语法判断使用
      if (conn.driver === "mysql") {
        void dbApi
          .serverVersion(conn.id)
          .then((version) => {
            useSessionStore.setState((state) => ({
              openSessions: state.openSessions.map((item) =>
                item.id === conn.id && item.sessionId === sessionId
                  ? { ...item, serverVersion: version ?? null }
                  : item,
              ),
            }));
          })
          .catch(() => {
            // 探测版本失败不阻塞对比
          });
      }

      onOpened?.(conn);
    } catch (e) {
      if (extractErrorKey(e) === "error.ssh.invalid_passphrase") {
        void useSessionStore.getState().open(conn.id, undefined, conn);
        return;
      }
      onError?.(`打开「${conn.name}」失败：${translateError(e)}`);
    } finally {
      setOpeningIds((prev) => {
        const next = new Set(prev);
        next.delete(conn.id);
        return next;
      });
    }
  }

  return (
    <div
      data-slot="compare-quick-open-bar"
      className="flex shrink-0 flex-wrap items-center gap-1.5 rounded-xl border border-dashed border-border bg-sidebar/40 px-2.5 py-1.5 text-[11px]"
    >
      <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
        <PlugZapIcon className="size-3 text-primary-accent" strokeWidth={1.75} />
        快捷打开连接
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {candidates.map((conn) => {
          const opening = openingIds.has(conn.id);
          return (
            <button
              key={conn.id}
              type="button"
              disabled={disabled || opening}
              aria-label={`快捷打开连接 ${conn.name}`}
              onClick={() => void handleQuickOpen(conn)}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-foreground shadow-2xs transition-colors hover:border-primary-accent/50 hover:bg-primary-subtle/50 hover:text-primary-accent disabled:pointer-events-none disabled:opacity-50 dark:bg-card/80"
            >
              {opening ? (
                <Loader2Icon className="size-3 animate-spin" />
              ) : (
                <PlusIcon className="size-3" strokeWidth={2} />
              )}
              <span className="max-w-36 truncate">{conn.name}</span>
              <span className="text-[10px] text-muted-foreground">
                {driverLabel(conn.driver)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
