"use client";

import { useEffect, useId, useMemo, useState } from "react";
import {
  AlertCircleIcon,
  BookmarkIcon,
  CornerDownLeftIcon,
  DatabaseIcon,
  SearchIcon,
  Table2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";

import { createOperationTarget } from "@/components/shared/operation-target";
import { confirmDiscardSessionChanges } from "@/components/shared/unsaved-changes";
import {
  applySnippetWithGuards,
  SnippetParamDialog,
} from "@/components/snippet-param-dialog";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { SqlSnippet } from "@/lib/api/snippets";
import {
  searchPaletteItems,
  type PaletteActionItem,
  type PaletteItem,
} from "@/lib/command-palette";
import { extractSnippetParams } from "@/lib/snippet-params";
import type { StoredConnection } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";
import { useSnippetStore } from "@/stores/snippet-store";

export interface CommandPaletteProps {
  /** 是否打开快速面板 */
  open: boolean;
  /** 打开状态变更回调 */
  onOpenChange: (open: boolean) => void;
  /** 可选受保护的连接切换回调（复用外壳 P0-06 未保存离开确认） */
  onOpenConnection?: (conn: StoredConnection) => void | Promise<void>;
  /** 可选全局动作列表 */
  actions?: PaletteActionItem[];
  /** 执行选中全局动作的回调 */
  onRunAction?: (actionId: string) => void | Promise<void>;
}

const KIND_ORDER: PaletteItem["kind"][] = [
  "connection",
  "table",
  "snippet",
  "action",
];

const KIND_GROUP_TITLE: Record<PaletteItem["kind"], string> = {
  connection: "数据库连接",
  table: "当前库表",
  snippet: "SQL 收藏",
  action: "全局动作",
};

const KIND_BADGE_LABEL: Record<PaletteItem["kind"], string> = {
  connection: "连接",
  table: "表",
  snippet: "收藏",
  action: "动作",
};

/**
 * Apple Spotlight / Raycast 风格全局 `⌘K` / `Ctrl+K` 快速切换面板（§1.3）：
 * - 固定锚定 `top-[16vh]` 防止结果数增减导致窗口上下跳动；
 * - 分组展示连接、当前库表与 SQL 收藏，维护完整 combobox / listbox 无障碍属性与越界索引钳位。
 */
export function CommandPalette({
  open,
  onOpenChange,
  onOpenConnection,
  actions = [],
  onRunAction,
}: CommandPaletteProps) {
  const listboxId = useId();
  const connections = useConnectionStore((s) => s.connections);
  const snippets = useSnippetStore((s) => s.snippets);
  const openId = useSessionStore((s) => s.openId);
  const sessionStatus = useSessionStore((s) => s.status);
  const tables = useSessionStore((s) => s.tables);
  const openSession = useSessionStore((s) => s.open);
  const selectTable = useSessionStore((s) => s.selectTable);
  const setWorkspace = useSessionStore((s) => s.setWorkspace);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [hintMsg, setHintMsg] = useState<string | null>(null);
  const [paramTarget, setParamTarget] = useState<{
    snippet: SqlSnippet;
    params: string[];
  } | null>(null);

  const items = useMemo(
    () =>
      searchPaletteItems({
        query,
        connections,
        tables,
        snippets,
        openConnectionId: openId,
        actions,
      }),
    [query, connections, tables, snippets, openId, actions],
  );

  // 按类型分组同时保留全局 flatIndex，用于键盘上下键无缝遍历
  const grouped = useMemo(() => {
    const groups: Array<{
      kind: PaletteItem["kind"];
      entries: Array<{ item: PaletteItem; flatIndex: number }>;
    }> = [];
    for (const kind of KIND_ORDER) {
      const entries: Array<{ item: PaletteItem; flatIndex: number }> = [];
      items.forEach((item, flatIndex) => {
        if (item.kind === kind) entries.push({ item, flatIndex });
      });
      if (entries.length > 0) {
        groups.push({ kind, entries });
      }
    }
    return groups;
  }, [items]);

  const safeActiveIndex =
    items.length === 0 ? -1 : Math.min(activeIndex, items.length - 1);
  const activeOptionId =
    safeActiveIndex >= 0 ? `${listboxId}-opt-${safeActiveIndex}` : undefined;

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setHintMsg(null);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
    setHintMsg(null);
  }, [query]);

  async function pickItem(item: PaletteItem) {
    if (item.kind === "snippet" && !openId) {
      setHintMsg("请先连接一个数据库，再使用 SQL 收藏片段。");
      return;
    }

    onOpenChange(false);

    if (item.kind === "connection") {
      if (openId === item.connection.id && sessionStatus === "connected") {
        setWorkspace("browse");
        return;
      }
      if (onOpenConnection) {
        await onOpenConnection(item.connection);
        return;
      }
      if (sessionStatus !== "connecting") {
        const session = useSessionStore.getState();
        if (session.openId && session.openId !== item.connection.id) {
          const ok = await confirmDiscardSessionChanges(session.tabs, {
            title: `切换到「${item.connection.name}」`,
            actionLabel: "切换连接",
            target: createOperationTarget(session.activeConnection, {
              database: session.selectedDb,
              schema: session.selectedSchema,
            }),
          });
          if (!ok) return;
        }
        await openSession(item.connection.id, undefined, item.connection);
      }
      return;
    }

    if (item.kind === "action") {
      await onRunAction?.(item.id);
      return;
    }

    if (item.kind === "table") {
      setWorkspace("browse");
      await selectTable(item.table.name);
      return;
    }

    // SQL 收藏片段：存在 :param 占位符时打开共享填参弹窗，否则切到 SQL tab 写入
    const params = extractSnippetParams(item.snippet.sql);
    if (params.length > 0) {
      setParamTarget({ snippet: item.snippet, params });
      return;
    }
    await applySnippetWithGuards(item.snippet.sql, "fill");
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (items.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((idx) => (idx + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((idx) => (idx - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = safeActiveIndex >= 0 ? items[safeActiveIndex] : undefined;
      if (target) {
        void pickItem(target);
      }
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          className="top-[16vh] translate-y-0 gap-0 overflow-hidden bg-surface-frosted-strong p-0 shadow-2xl supports-backdrop-filter:backdrop-blur-2xl sm:max-w-xl"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>快速切换面板</DialogTitle>
            <DialogDescription>
              搜索连接、当前库表名或 SQL 收藏片段并回车直达
            </DialogDescription>
          </DialogHeader>

          {/* Spotlight 顶部搜索栏 */}
          <div className="flex h-12 items-center gap-2.5 border-b border-border px-3.5">
            <SearchIcon
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-autocomplete="list"
              autoFocus
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="搜索连接名、环境、Host、分组、表名、SQL 收藏或全局动作…"
              aria-label="快速搜索"
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空搜索"
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-3.5" strokeWidth={1.75} />
              </button>
            )}
            <kbd className="shrink-0 rounded-md border border-border bg-muted/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              Esc
            </kbd>
          </div>

          {hintMsg && (
            <div className="flex items-center gap-1.5 border-b border-border bg-warning-subtle px-3.5 py-2 text-xs text-warning-foreground">
              <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>{hintMsg}</span>
            </div>
          )}

          {/* 屏幕阅读器结果数播报 */}
          <span className="sr-only" aria-live="polite">
            找到 {items.length} 条匹配结果
          </span>

          {/* 分组结果列表 */}
          <div
            id={listboxId}
            role="listbox"
            className="max-h-80 overflow-y-auto py-1.5"
          >
            {items.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
                <SearchIcon
                  className="size-5 text-muted-foreground/50"
                  strokeWidth={1.5}
                />
                <p className="text-xs text-muted-foreground">
                  没有匹配的连接、表、SQL 收藏或全局动作
                </p>
              </div>
            ) : (
              grouped.map((group) => (
                <div key={group.kind} className="mb-1.5 last:mb-0">
                  <div className="px-3.5 py-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {KIND_GROUP_TITLE[group.kind]}
                  </div>
                  <ul className="space-y-0.5 px-1.5">
                    {group.entries.map(({ item, flatIndex }) => {
                      const selected = flatIndex === safeActiveIndex;
                      return (
                        <li
                          key={item.id}
                          id={`${listboxId}-opt-${flatIndex}`}
                          role="option"
                          aria-selected={selected}
                        >
                          <button
                            type="button"
                            tabIndex={-1}
                            onMouseEnter={() => setActiveIndex(flatIndex)}
                            onClick={() => void pickItem(item)}
                            className={cn(
                              "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                              selected
                                ? "bg-primary text-primary-foreground shadow-2xs"
                                : "text-foreground hover:bg-accent/70",
                            )}
                          >
                            <span
                              className={cn(
                                "flex size-6 shrink-0 items-center justify-center rounded-md",
                                selected
                                  ? "bg-white/15 text-primary-foreground"
                                  : "bg-muted text-muted-foreground",
                              )}
                            >
                              {item.kind === "connection" && (
                                <DatabaseIcon className="size-3.5" strokeWidth={1.75} />
                              )}
                              {item.kind === "table" && (
                                <Table2Icon className="size-3.5" strokeWidth={1.75} />
                              )}
                              {item.kind === "snippet" && (
                                <BookmarkIcon className="size-3.5" strokeWidth={1.75} />
                              )}
                              {item.kind === "action" && (
                                <ZapIcon className="size-3.5" strokeWidth={1.75} />
                              )}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">
                                {item.title}
                              </span>
                              {item.subtitle && (
                                <span
                                  className={cn(
                                    "block truncate text-[11px]",
                                    selected
                                      ? "text-primary-foreground/80"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {item.subtitle}
                                </span>
                              )}
                            </span>
                            {item.kind === "action" && item.shortcut && (
                              <kbd
                                className={cn(
                                  "shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                                  selected
                                    ? "border-white/30 bg-white/15 text-primary-foreground"
                                    : "border-border bg-muted/80 text-muted-foreground",
                                )}
                              >
                                {item.shortcut}
                              </kbd>
                            )}
                            <Badge
                              variant={selected ? "outline" : "muted"}
                              size="xs"
                              className={cn(
                                "shrink-0",
                                selected &&
                                  "border-white/30 bg-white/15 text-primary-foreground",
                              )}
                            >
                              {KIND_BADGE_LABEL[item.kind]}
                            </Badge>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>

          {/* 底部键盘操作提示栏 */}
          <div className="flex h-8 items-center justify-between border-t border-border bg-sidebar/75 px-3.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded border border-border bg-background px-1 py-0.5 font-mono text-[10px]">
                  ↑↓
                </kbd>
                选择
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="inline-flex items-center rounded border border-border bg-background px-1 py-0.5 font-mono text-[10px]">
                  <CornerDownLeftIcon className="size-2.5" strokeWidth={2} />
                </kbd>
                打开
              </span>
            </div>
            <span className="font-mono text-[10px] tabular-nums">
              {items.length} 项
            </span>
          </div>
        </DialogContent>
      </Dialog>

      <SnippetParamDialog
        snippet={paramTarget?.snippet ?? null}
        params={paramTarget?.params ?? []}
        onClose={() => setParamTarget(null)}
      />
    </>
  );
}
