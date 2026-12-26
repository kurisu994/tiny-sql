"use client";

import { useEffect, useMemo, useState } from "react";
import {
  BookmarkIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import { applySnippetWithGuards } from "@/components/snippet-param-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SqlSnippet } from "@/lib/api/snippets";
import { extractSnippetParams } from "@/lib/snippet-params";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSnippetStore } from "@/stores/snippet-store";

export interface SnippetPanelProps {
  /** 当前连接的 id */
  connectionId: string;
  /** 当前连接显示名称 */
  connectionName: string;
  /** 当前编辑器 SQL（点击「存为新收藏」时作为默认内容） */
  currentSql?: string;
  /** 当片段包含 `:param` 时，交由父级打开共享 `SnippetParamDialog` */
  onRequestParams: (snippet: SqlSnippet, params: string[]) => void;
  /** 关闭面板回调 */
  onClose: () => void;
  /** 写操作被只读阻止时的提示回调 */
  onBlockedMessage?: (msg: string) => void;
  /** 嵌入 Radix PopoverContent 时去掉外层重复阴影与边框 */
  embedded?: boolean;
  /** 通知外层容器当前收藏表单是否存在未保存草稿（用于拦截 Esc / 点击外部静默丢弃） */
  onDraftDirtyChange?: (dirty: boolean) => void;
}

type ScopeFilter = "all" | "connection" | "global";

const SCOPE_OPTIONS: { value: ScopeFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "connection", label: "当前连接" },
  { value: "global", label: "全局" },
];

interface EditorDraft {
  id: string | null;
  title: string;
  sql: string;
  description: string;
  bindToConnection: boolean;
  initialSignature: string;
}

function draftSignature(draft: Omit<EditorDraft, "initialSignature">): string {
  return JSON.stringify([
    draft.title,
    draft.sql,
    draft.description,
    draft.bindToConnection,
  ]);
}

/**
 * 加密 SQL 收藏夹浮动面板（Apple HIG §3.6 / R3.1）：
 * - 三段切换器取代原生下拉（全部 | 当前连接 | 全局）；
 * - 突出展示标题与运行动作，编辑与删除降低误触风险；
 * - 取消已修改的表单草稿前提供确认保护。
 */
export function SnippetPanel({
  connectionId,
  connectionName,
  currentSql = "",
  onRequestParams,
  onClose,
  onBlockedMessage,
  embedded = false,
  onDraftDirtyChange,
}: SnippetPanelProps) {
  const { snippets, loading, error, load, upsert, remove } = useSnippetStore();
  const confirm = useConfirmStore((s) => s.confirm);

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const isDraftDirty =
    draft !== null && draftSignature(draft) !== draft.initialSignature;

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    onDraftDirtyChange?.(isDraftDirty);
    return () => {
      onDraftDirtyChange?.(false);
    };
  }, [isDraftDirty, onDraftDirtyChange]);

  const scopedSnippets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snippets.filter((item) => {
      // 仅展示全局通用或绑定到当前连接的片段
      if (item.connectionId !== null && item.connectionId !== connectionId) {
        return false;
      }
      if (scope === "connection" && item.connectionId !== connectionId) {
        return false;
      }
      if (scope === "global" && item.connectionId !== null) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.sql.toLowerCase().includes(q)
      );
    });
  }, [snippets, connectionId, scope, query]);

  function startCreate() {
    const base = {
      id: null,
      title: "",
      sql: currentSql.trim(),
      description: "",
      bindToConnection: false,
    };
    setDraft({ ...base, initialSignature: draftSignature(base) });
  }

  function startEdit(snippet: SqlSnippet) {
    const base = {
      id: snippet.id,
      title: snippet.title,
      sql: snippet.sql,
      description: snippet.description,
      bindToConnection: snippet.connectionId === connectionId,
    };
    setDraft({ ...base, initialSignature: draftSignature(base) });
  }

  async function cancelDraft() {
    if (!draft) return;
    const isDirty = draftSignature(draft) !== draft.initialSignature;
    if (isDirty) {
      const ok = await confirm({
        title: "放弃未保存的收藏草稿",
        message: "当前收藏表单存在未保存修改，确定放弃吗？",
        confirmText: "放弃",
        danger: true,
      });
      if (!ok) return;
    }
    setDraft(null);
  }

  async function handleRequestClose() {
    // 若外层容器已接管脏草稿守卫（如 TabStrip Popover），直接交由外层统一确认，避免双弹窗
    if (!onDraftDirtyChange && isDraftDirty) {
      const ok = await confirm({
        title: "放弃未保存的收藏草稿",
        message: "当前 SQL 收藏表单存在未保存修改，确定关闭吗？",
        confirmText: "放弃并关闭",
        danger: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  async function saveDraft(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    const saved = await upsert({
      id: draft.id,
      title: draft.title,
      sql: draft.sql,
      description: draft.description,
      connectionId: draft.bindToConnection ? connectionId : null,
    });
    setSaving(false);
    if (saved) {
      setDraft(null);
    }
  }

  async function handleDelete(snippet: SqlSnippet) {
    const ok = await confirm({
      title: "删除 SQL 收藏",
      message: `确定删除收藏「${snippet.title}」？此操作不可撤销。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await remove(snippet.id);
  }

  async function handlePick(snippet: SqlSnippet, mode: "fill" | "run") {
    const params = extractSnippetParams(snippet.sql);
    if (params.length > 0 && mode === "run") {
      onClose();
      onRequestParams(snippet, params);
      return;
    }
    onClose();
    await applySnippetWithGuards(snippet.sql, mode, onBlockedMessage);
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
          <BookmarkIcon
            className="size-3.5 shrink-0 text-primary-accent"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate font-semibold text-foreground">
            SQL 收藏夹
          </span>
          <Badge variant="muted" size="xs">
            加密保存
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!draft && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={startCreate}
              className="text-primary hover:bg-primary-subtle hover:text-primary"
            >
              <PlusIcon className="size-3" strokeWidth={2} />
              新建收藏
            </Button>
          )}
          <button
            type="button"
            onClick={() => void handleRequestClose()}
            aria-label="关闭收藏夹"
            title="关闭"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {error && (
        <p className="border-b border-danger/20 bg-danger-subtle px-3 py-1.5 text-xs text-danger-foreground">
          {error}
        </p>
      )}

      {draft ? (
        <form onSubmit={saveDraft} className="flex flex-col gap-2.5 p-3 text-xs">
          <Input
            type="text"
            sizeVariant="sm"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder="收藏标题（必填）"
            aria-label="收藏标题"
          />
          <Input
            type="text"
            sizeVariant="sm"
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
            placeholder="说明（可选）"
            aria-label="收藏说明"
          />
          <textarea
            rows={4}
            value={draft.sql}
            onChange={(e) => setDraft({ ...draft, sql: e.target.value })}
            placeholder="SQL 内容，支持 :param 命名占位符，如 WHERE id = :order_id"
            aria-label="收藏 SQL 内容"
            className="w-full rounded-lg border border-input bg-background p-2 font-mono text-xs text-foreground shadow-2xs outline-none placeholder:text-muted-foreground/75 focus-visible:border-primary/60 focus-visible:ring-[3px] focus-visible:ring-ring dark:bg-card/80"
          />
          <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
            <input
              type="checkbox"
              checked={draft.bindToConnection}
              onChange={(e) =>
                setDraft({ ...draft, bindToConnection: e.target.checked })
              }
              className="size-3.5 rounded border-input accent-primary"
            />
            <span className="truncate">
              仅绑定到当前连接「{connectionName}」（不勾选为全局通用）
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void cancelDraft()}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {/* 搜索框 + Apple 三段范围切换 */}
          <div className="flex flex-col gap-2 border-b border-border px-3 py-2">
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
                placeholder="搜索标题、说明或 SQL…"
                aria-label="搜索 SQL 收藏"
                className="pr-7 pl-7"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="清空搜索"
                  className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <XIcon className="size-3" strokeWidth={1.75} />
                </button>
              )}
            </div>

            <div
              role="group"
              aria-label="筛选收藏范围"
              className="grid grid-cols-3 rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
            >
              {SCOPE_OPTIONS.map((option) => {
                const active = scope === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setScope(option.value)}
                    className={cn(
                      "rounded-md py-1 text-[11px] font-medium transition-colors",
                      active
                        ? "bg-background text-foreground shadow-2xs dark:bg-card"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 收藏列表 */}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {loading && snippets.length === 0 && (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                加载中…
              </p>
            )}
            {!loading && scopedSnippets.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                暂无匹配的 SQL 收藏，点右上角「新建收藏」保存常用 SQL。
              </p>
            )}
            <ul className="flex flex-col gap-1">
              {scopedSnippets.map((snippet) => {
                const params = extractSnippetParams(snippet.sql);
                return (
                  <li
                    key={snippet.id}
                    className="group rounded-lg border border-transparent p-2 transition-colors hover:border-border/80 hover:bg-accent/55"
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handlePick(snippet, "fill")}
                        title="点击填入编辑器"
                        className="min-w-0 flex-1 truncate text-left text-xs font-medium text-foreground transition-colors hover:text-primary"
                      >
                        {snippet.title}
                      </button>
                      <Badge variant="muted" size="xs">
                        {snippet.connectionId ? "绑定" : "全局"}
                      </Badge>
                      {params.length > 0 && (
                        <Badge
                          variant="warning"
                          size="xs"
                          className="tabular-nums"
                          title={`参数：${params.map((p) => `:${p}`).join(", ")}`}
                        >
                          {params.length} 参
                        </Badge>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePick(snippet, "run")}
                        aria-label={`运行 ${snippet.title}`}
                        title={params.length > 0 ? "填写参数并运行" : "立即运行"}
                        className="inline-flex size-6 items-center justify-center rounded-md bg-success-subtle text-success-foreground transition-colors hover:bg-success/20"
                      >
                        <PlayIcon className="size-3" strokeWidth={2} />
                      </button>
                      <div className="ml-0.5 flex items-center gap-0.5 opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => startEdit(snippet)}
                          aria-label={`编辑 ${snippet.title}`}
                          title="编辑"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <PencilIcon className="size-3" strokeWidth={1.75} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(snippet)}
                          aria-label={`删除 ${snippet.title}`}
                          title="删除"
                          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-danger-subtle hover:text-danger-foreground"
                        >
                          <Trash2Icon className="size-3" strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                    {snippet.description && (
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {snippet.description}
                      </p>
                    )}
                    <code className="mt-1.5 line-clamp-2 block break-all rounded-md bg-muted/55 px-2 py-1 font-mono text-[11px] text-foreground/85">
                      {snippet.sql}
                    </code>
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
