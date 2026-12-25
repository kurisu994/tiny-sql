"use client";

import { useEffect, useMemo, useState } from "react";
import { BookmarkIcon, DatabaseIcon, Table2Icon } from "lucide-react";

import {
  applySnippetWithGuards,
  SnippetParamDialog,
} from "@/components/snippet-param-dialog";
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
  type PaletteItem,
} from "@/lib/command-palette";
import { extractSnippetParams } from "@/lib/snippet-params";
import { cn } from "@/lib/utils";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";
import { useSnippetStore } from "@/stores/snippet-store";

export interface CommandPaletteProps {
  /** 是否打开快速面板 */
  open: boolean;
  /** 打开状态变更回调 */
  onOpenChange: (open: boolean) => void;
}

const KIND_LABEL: Record<PaletteItem["kind"], string> = {
  connection: "连接",
  table: "表",
  snippet: "收藏",
};

/**
 * 全局 `⌘K` / `Ctrl+K` 快速切换面板（R3.2）。
 *
 * 即时匹配连接名/环境/Host/分组、当前已打开库的表名以及 SQL 收藏片段，回车直达目标。
 */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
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
      }),
    [query, connections, tables, snippets, openId],
  );

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  async function pickItem(item: PaletteItem) {
    onOpenChange(false);

    if (item.kind === "connection") {
      if (openId === item.connection.id && sessionStatus === "connected") {
        setWorkspace("browse");
        return;
      }
      if (sessionStatus !== "connecting") {
        await openSession(item.connection.id, undefined, item.connection);
      }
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
      const target = items[activeIndex];
      if (target) {
        void pickItem(target);
      }
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="gap-2 p-0 sm:max-w-lg"
          showCloseButton={false}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>快速切换面板</DialogTitle>
            <DialogDescription>
              搜索连接、当前库表名或 SQL 收藏片段并回车直达
            </DialogDescription>
          </DialogHeader>

          <div className="border-b border-neutral-200 px-3 py-2.5 dark:border-neutral-800">
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="搜索连接名、环境、Host、分组、表名或 SQL 收藏…（⌘K）"
              aria-label="快速搜索"
              className="w-full bg-transparent text-sm outline-none placeholder:text-neutral-400"
            />
          </div>

          <div className="max-h-80 overflow-y-auto py-1">
            {items.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-neutral-400">
                没有匹配的连接、表或 SQL 收藏
              </p>
            ) : (
              <ul>
                {items.map((item, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => void pickItem(item)}
                        className={cn(
                          "flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs",
                          selected
                            ? "bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-100"
                            : "hover:bg-neutral-50 dark:hover:bg-neutral-900",
                        )}
                      >
                        <span className="shrink-0 text-neutral-400">
                          {item.kind === "connection" && (
                            <DatabaseIcon className="size-3.5" />
                          )}
                          {item.kind === "table" && (
                            <Table2Icon className="size-3.5" />
                          )}
                          {item.kind === "snippet" && (
                            <BookmarkIcon className="size-3.5" />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">
                            {item.title}
                          </span>
                          {item.subtitle && (
                            <span className="block truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                          {KIND_LABEL[item.kind]}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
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
