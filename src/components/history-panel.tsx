"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlusIcon,
  CheckIcon,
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
import { useSnippetStore } from "@/stores/snippet-store";

type HistoryFilterMode = "all" | "current" | "failed";

export interface HistoryPanelProps {
  /** 选中一条历史（回填 SQL 到当前 tab） */
  onPick: (sql: string) => void;
  onClose: () => void;
  /** 可选：在新查询标签页中打开历史 SQL，避免覆盖当前未保存内容 */
  onOpenInNewTab?: (sql: string) => void;
  /** 可选：当前已打开的连接 ID，用于启用「当前连接」筛选胶囊 */
  currentConnectionId?: string | null;
  /** 嵌入 Radix PopoverContent 时去掉外层重复边框与阴影 */
  embedded?: boolean;
}

/** 从历史 SQL 提取简洁的默认收藏标题（首行压缩空白并截断至 36 字）。 */
function buildSnippetTitleFromSql(sql: string): string {
  const firstLine =
    sql
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const compact = firstLine.replace(/\s+/g, " ");
  if (!compact) return "历史查询";
  return compact.length > 36 ? `${compact.slice(0, 36)}…` : compact;
}

/**
 * SQL 执行历史面板（Apple HIG §3.6 / FR-106）：
 * - 最近 100 条后端加密执行记录，支持关键词搜索与「全部 / 当前连接 / 仅失败」筛选胶囊；
 * - 每条记录提供一键「存为收藏」入口与轻提示，时间使用 `tabular-nums` 对齐。
 */
export function HistoryPanel({
  onPick,
  onClose,
  onOpenInNewTab,
  currentConnectionId = null,
  embedded = false,
}: HistoryPanelProps) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<HistoryFilterMode>("all");
  const [savedEntryId, setSavedEntryId] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirm = useConfirmStore((s) => s.confirm);

  useEffect(() => {
    historyApi
      .list()
      .then(setEntries)
      .catch((e) => setError(translateError(e)));
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const filteredEntries = useMemo(() => {
    if (!entries) return null;
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filterMode === "current" && currentConnectionId) {
        if (entry.connectionId !== currentConnectionId) return false;
      } else if (filterMode === "failed") {
        if (entry.success) return false;
      }
      if (!needle) return true;
      const target = `${entry.connectionName} ${entry.database} ${entry.schema ?? ""}`.toLowerCase();
      return (
        entry.sql.toLowerCase().includes(needle) || target.includes(needle)
      );
    });
  }, [entries, query, filterMode, currentConnectionId]);

  /** 将历史条目一键保存为加密 SQL 收藏片段 */
  async function saveEntryAsSnippet(entry: HistoryEntry) {
    const title = buildSnippetTitleFromSql(entry.sql);
    const saved = await useSnippetStore.getState().upsert({
      title,
      sql: entry.sql,
      connectionId: entry.connectionId || currentConnectionId || null,
      description: `来自 SQL 历史（${entry.connectionName} · ${entry.database}${entry.schema ? `.${entry.schema}` : ""}）`,
    });
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
    }
    if (saved) {
      setSavedEntryId(entry.id);
      setSaveFeedback({ tone: "success", text: `已存为收藏「${saved.title}」` });
    } else {
      setSaveFeedback({
        tone: "error",
        text: useSnippetStore.getState().error ?? "保存收藏失败",
      });
    }
    feedbackTimerRef.current = setTimeout(() => {
      setSavedEntryId(null);
      setSaveFeedback(null);
    }, 2000);
  }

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

      {/* 纯前端即时搜索框 + 紧凑筛选胶囊 */}
      <div className="space-y-1.5 border-b border-border px-3 py-2">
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

        <div
          role="group"
          aria-label="筛选历史范围"
          className="flex items-center gap-1"
        >
          {(
            [
              { id: "all", label: "全部", disabled: false },
              {
                id: "current",
                label: "当前连接",
                disabled: !currentConnectionId,
              },
              { id: "failed", label: "仅失败", disabled: false },
            ] as const
          ).map((pill) => {
            const active = filterMode === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                disabled={pill.disabled}
                aria-pressed={active}
                title={
                  pill.disabled ? "打开连接后可按当前连接筛选" : undefined
                }
                onClick={() => setFilterMode(pill.id)}
                className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
                  active
                    ? "bg-primary-subtle text-primary dark:text-primary-accent"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {pill.label}
              </button>
            );
          })}

          {saveFeedback && (
            <span
              role="status"
              className={cn(
                "ml-auto truncate text-[11px]",
                saveFeedback.tone === "success"
                  ? "text-success-foreground"
                  : "text-danger-foreground",
              )}
            >
              {saveFeedback.text}
            </span>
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
              {query.trim()
                ? `没有匹配「${query.trim()}」的历史记录`
                : "当前筛选条件下暂无历史记录"}
            </p>
          )}
        <ul className="flex flex-col gap-1">
          {filteredEntries?.map((entry) => {
            const justSaved = savedEntryId === entry.id;
            return (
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
                <div className="mt-2 mr-1.5 flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => void saveEntryAsSnippet(entry)}
                    aria-label="存为收藏"
                    title="存为 SQL 收藏"
                    className={cn(
                      "inline-flex size-6 items-center justify-center rounded-md transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100",
                      justSaved
                        ? "text-success opacity-100"
                        : "text-muted-foreground opacity-60 group-hover:opacity-100",
                    )}
                  >
                    {justSaved ? (
                      <CheckIcon className="size-3.5" strokeWidth={2} />
                    ) : (
                      <BookmarkPlusIcon className="size-3.5" strokeWidth={1.75} />
                    )}
                  </button>
                  {onOpenInNewTab && (
                    <button
                      type="button"
                      onClick={() => onOpenInNewTab(entry.sql)}
                      aria-label="在新标签页打开该 SQL"
                      title="在新标签页打开"
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-60 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <FilePlus2Icon className="size-3.5" strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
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
