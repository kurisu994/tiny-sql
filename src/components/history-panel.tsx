"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FilePlus2Icon,
  HistoryIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  historyApi,
  translateError,
  type HistoryEntry,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";

export interface HistoryPanelProps {
  /** 选中一条历史（回填 SQL 到当前 tab） */
  onPick: (sql: string) => void;
  onClose: () => void;
  /** 可选：在新查询标签页中打开历史 SQL，避免覆盖当前未保存内容 */
  onOpenInNewTab?: (sql: string) => void;
  /** 嵌入 Radix PopoverContent 时去掉外层重复边框与阴影 */
  embedded?: boolean;
}

/**
 * SQL 执行历史面板（Apple HIG §3.6 / FR-106）：
 * - 最近 100 条后端加密执行记录，内置纯前端即时搜索过滤（SQL / 连接 / 库名）；
 * - 清晰展示状态圆点与「成功 / 失败」文字语义，时间使用 `tabular-nums` 对齐。
 */
export function HistoryPanel({
  onPick,
  onClose,
  onOpenInNewTab,
  embedded = false,
}: HistoryPanelProps) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const confirm = useConfirmStore((s) => s.confirm);

  useEffect(() => {
    historyApi
      .list()
      .then(setEntries)
      .catch((e) => setError(translateError(e)));
  }, []);

  const filteredEntries = useMemo(() => {
    if (!entries) return null;
    const needle = query.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) => {
      const target = `${entry.connectionName} ${entry.database} ${entry.schema ?? ""}`.toLowerCase();
      return (
        entry.sql.toLowerCase().includes(needle) || target.includes(needle)
      );
    });
  }, [entries, query]);

  async function clearAll() {
    const ok = await confirm({
      title: "清空 SQL 历史",
      message: "确定清空全部 SQL 执行历史？此操作不可撤销。",
      confirmText: "清空",
      danger: true,
    });
    if (!ok) return;
    try {
      await historyApi.clear();
      setEntries([]);
    } catch (e) {
      setError(translateError(e));
    }
  }

  return (
    <div
      className={cn(
        "flex max-h-[28rem] flex-col overflow-hidden text-xs",
        embedded
          ? "rounded-xl bg-transparent"
          : "rounded-xl border border-border bg-card shadow-xl",
      )}
    >
      {/* 顶栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <HistoryIcon
            className="size-3.5 shrink-0 text-primary-accent"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate font-semibold text-foreground">
            SQL 历史
          </span>
          {entries && (
            <Badge variant="muted" size="xs" className="tabular-nums">
              {entries.length}
            </Badge>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={clearAll}
            disabled={!entries || entries.length === 0}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2Icon className="size-3" strokeWidth={1.75} />
            清空
          </Button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭历史面板"
            title="关闭"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* 纯前端即时搜索框 */}
      <div className="border-b border-border px-3 py-2">
        <div className="relative flex items-center">
          <SearchIcon
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            type="text"
            sizeVariant="sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索历史 SQL、连接或库名…"
            aria-label="搜索 SQL 历史"
            className="pr-7 pl-7"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清空历史搜索"
              className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <XIcon className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      {/* 历史条目列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && (
          <p className="rounded-lg bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
            {error}
          </p>
        )}
        {entries === null && !error && (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            加载中…
          </p>
        )}
        {entries !== null && entries.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">
            暂无历史记录
          </p>
        )}
        {entries !== null &&
          entries.length > 0 &&
          filteredEntries !== null &&
          filteredEntries.length === 0 && (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              没有匹配「{query.trim()}」的历史记录
            </p>
          )}
        <ul className="flex flex-col gap-1">
          {filteredEntries?.map((entry) => (
            <li
              key={entry.id}
              className="group relative flex items-start rounded-lg border border-transparent transition-colors hover:border-border/80 hover:bg-accent/55"
            >
              <button
                type="button"
                onClick={() => onPick(entry.sql)}
                title="点击回填到当前查询标签页"
                className="flex min-w-0 flex-1 flex-col gap-1 p-2 text-left"
              >
                <span className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium",
                      entry.success
                        ? "bg-success-subtle text-success-foreground"
                        : "bg-danger-subtle text-danger-foreground",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full",
                        entry.success ? "bg-success" : "bg-danger",
                      )}
                    />
                    {entry.success ? "成功" : "失败"}
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatTime(entry.executedAt)}
                  </span>
                  <span className="min-w-0 truncate">
                    {entry.connectionName} · {entry.database}
                    {entry.schema ? `.${entry.schema}` : ""}
                  </span>
                </span>
                <code className="line-clamp-2 break-all rounded-md bg-muted/50 px-2 py-1 font-mono text-[11px] text-foreground/90">
                  {entry.sql}
                </code>
              </button>
              {onOpenInNewTab && (
                <button
                  type="button"
                  onClick={() => onOpenInNewTab(entry.sql)}
                  aria-label="在新标签页打开该 SQL"
                  title="在新标签页打开"
                  className="mt-2 mr-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <FilePlus2Icon className="size-3.5" strokeWidth={1.75} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
