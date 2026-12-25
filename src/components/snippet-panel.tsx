"use client";

import { useEffect, useMemo, useState } from "react";
import { PencilIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { applySnippetWithGuards } from "@/components/snippet-param-dialog";
import type { SqlSnippet } from "@/lib/api/snippets";
import { extractSnippetParams } from "@/lib/snippet-params";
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
}

type ScopeFilter = "all" | "connection" | "global";

interface EditorDraft {
  id: string | null;
  title: string;
  sql: string;
  description: string;
  bindToConnection: boolean;
}

/**
 * 加密 SQL 收藏夹浮动面板（R3.1）。
 *
 * 展示全局通用与绑定当前连接的 SQL 收藏，支持新建/编辑/删除、关键字搜索、
 * 填入编辑器与点击运行（含 `:param` 自动唤起填参弹窗）。
 */
export function SnippetPanel({
  connectionId,
  connectionName,
  currentSql = "",
  onRequestParams,
  onClose,
  onBlockedMessage,
}: SnippetPanelProps) {
  const { snippets, loading, error, load, upsert, remove } = useSnippetStore();
  const confirm = useConfirmStore((s) => s.confirm);

  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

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
    setDraft({
      id: null,
      title: "",
      sql: currentSql.trim(),
      description: "",
      bindToConnection: false,
    });
  }

  function startEdit(snippet: SqlSnippet) {
    setDraft({
      id: snippet.id,
      title: snippet.title,
      sql: snippet.sql,
      description: snippet.description,
      bindToConnection: snippet.connectionId === connectionId,
    });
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
    <div className="flex max-h-96 flex-col overflow-hidden rounded-md border border-neutral-200 bg-white shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
      <div className="flex items-center justify-between border-b border-neutral-100 px-3 py-1.5 text-xs text-neutral-500 dark:border-neutral-800">
        <span>SQL 收藏夹（snippets.enc 加密保存）</span>
        <div className="flex items-center gap-1.5">
          {!draft && (
            <button
              type="button"
              onClick={startCreate}
              className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/60"
            >
              <PlusIcon className="size-3" />
              新建收藏
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded px-1.5 py-0.5 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            关闭
          </button>
        </div>
      </div>

      {error && (
        <p className="border-b border-red-100 bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {draft ? (
        <form onSubmit={saveDraft} className="flex flex-col gap-2 p-3 text-xs">
          <input
            type="text"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder="收藏标题（必填）"
            aria-label="收藏标题"
            className="rounded border border-neutral-300 bg-white px-2 py-1 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <input
            type="text"
            value={draft.description}
            onChange={(e) =>
              setDraft({ ...draft, description: e.target.value })
            }
            placeholder="说明（可选）"
            aria-label="收藏说明"
            className="rounded border border-neutral-300 bg-white px-2 py-1 dark:border-neutral-700 dark:bg-neutral-950"
          />
          <textarea
            rows={4}
            value={draft.sql}
            onChange={(e) => setDraft({ ...draft, sql: e.target.value })}
            placeholder="SQL 内容，支持 :param 命名占位符，如 WHERE id = :order_id"
            aria-label="收藏 SQL 内容"
            className="rounded border border-neutral-300 bg-white p-2 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-950"
          />
          <label className="flex items-center gap-2 text-neutral-600 dark:text-neutral-300">
            <input
              type="checkbox"
              checked={draft.bindToConnection}
              onChange={(e) =>
                setDraft({ ...draft, bindToConnection: e.target.checked })
              }
            />
            <span>仅绑定到当前连接「{connectionName}」（取消勾选为全局通用）</span>
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="rounded border border-neutral-300 px-2.5 py-1 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex items-center gap-1.5 border-b border-neutral-100 px-2.5 py-1.5 dark:border-neutral-800">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、说明或 SQL…"
              aria-label="搜索 SQL 收藏"
              className="min-w-0 flex-1 rounded border border-neutral-200 bg-white px-2 py-1 text-xs outline-none focus:border-blue-400 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as ScopeFilter)}
              aria-label="筛选收藏范围"
              className="rounded border border-neutral-200 bg-white px-1.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="all">全部可用</option>
              <option value="connection">当前连接</option>
              <option value="global">全局通用</option>
            </select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading && snippets.length === 0 && (
              <p className="px-3 py-2 text-xs text-neutral-400">加载中…</p>
            )}
            {!loading && scopedSnippets.length === 0 && (
              <p className="px-3 py-3 text-xs text-neutral-400">
                暂无匹配的 SQL 收藏，点右上角「新建收藏」保存常用 SQL。
              </p>
            )}
            <ul>
              {scopedSnippets.map((snippet) => {
                const params = extractSnippetParams(snippet.sql);
                return (
                  <li
                    key={snippet.id}
                    className="border-b border-neutral-100 px-3 py-2 last:border-b-0 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/50"
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handlePick(snippet, "fill")}
                        title="点击填入编辑器"
                        className="min-w-0 flex-1 truncate text-left text-xs font-medium text-neutral-800 hover:text-blue-600 dark:text-neutral-200 dark:hover:text-blue-400"
                      >
                        {snippet.title}
                      </button>
                      <span className="shrink-0 rounded bg-neutral-100 px-1 text-[10px] text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                        {snippet.connectionId ? "绑定" : "全局"}
                      </span>
                      {params.length > 0 && (
                        <span
                          className="shrink-0 rounded bg-amber-50 px-1 text-[10px] text-amber-700 dark:bg-amber-950 dark:text-amber-300"
                          title={`参数：${params.map((p) => `:${p}`).join(", ")}`}
                        >
                          {params.length} 参
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePick(snippet, "run")}
                        aria-label={`运行 ${snippet.title}`}
                        title={params.length > 0 ? "填写参数并运行" : "立即运行"}
                        className="rounded p-1 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950"
                      >
                        <PlayIcon className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(snippet)}
                        aria-label={`编辑 ${snippet.title}`}
                        title="编辑"
                        className="rounded p-1 text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
                      >
                        <PencilIcon className="size-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(snippet)}
                        aria-label={`删除 ${snippet.title}`}
                        title="删除"
                        className="rounded p-1 text-neutral-400 hover:bg-red-100 hover:text-red-600 dark:hover:bg-red-950 dark:hover:text-red-400"
                      >
                        <Trash2Icon className="size-3" />
                      </button>
                    </div>
                    {snippet.description && (
                      <p className="mt-0.5 truncate text-[11px] text-neutral-500">
                        {snippet.description}
                      </p>
                    )}
                    <code className="mt-1 line-clamp-2 block break-all font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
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
