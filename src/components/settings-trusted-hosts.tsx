"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCwIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { sshApi, type KnownHostEntry } from "@/lib/api/ssh";
import { isTauriRuntime, translateError } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";

/**
 * 设置弹窗「信任主机」标签页：管理 tiny-sql 自有 `known_hosts.json` 中的 SSH 指纹。
 *
 * 支持搜索与移除指纹；移除后下次连接该主机必须重新走标准 TOFU 弹窗确认，
 * 且绝不读写 `~/.ssh/known_hosts`。
 */
export function SettingsTrustedHosts() {
  const confirm = useConfirmStore((s) => s.confirm);
  const [entries, setEntries] = useState<KnownHostEntry[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [removingHost, setRemovingHost] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadEntries = useCallback(async () => {
    if (!isTauriRuntime()) {
      setEntries([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await sshApi.listKnownHosts();
      setEntries(list);
    } catch (e) {
      setError(translateError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (item) =>
        item.hostPort.toLowerCase().includes(q) ||
        item.host.toLowerCase().includes(q) ||
        item.fingerprint.toLowerCase().includes(q),
    );
  }, [entries, query]);

  async function removeEntry(entry: KnownHostEntry) {
    const ok = await confirm({
      title: "移除信任主机指纹",
      message: `确定移除「${entry.hostPort}」的已记录指纹？移除后下次连接该主机必须重新走标准 TOFU 弹窗确认。`,
      confirmText: "移除指纹",
      danger: true,
    });
    if (!ok) return;
    setRemovingHost(entry.hostPort);
    setError(null);
    try {
      await sshApi.removeKnownHost(entry.hostPort);
      setEntries((prev) =>
        prev.filter((item) => item.hostPort !== entry.hostPort),
      );
    } catch (e) {
      setError(translateError(e));
    } finally {
      setRemovingHost(null);
    }
  }

  return (
    <div className="flex flex-col gap-3 py-2">
      <p className="text-xs text-neutral-500">
        仅管理 tiny-sql 自有 known_hosts.json（不读写系统 ~/.ssh/known_hosts）。移除指纹后，下次连接该跳板将重新要求 TOFU 确认。
      </p>

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索主机、端口或 SHA256 指纹…"
          aria-label="搜索信任主机"
          className="flex-1 rounded border border-neutral-300 bg-white px-2.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void loadEntries()}
          aria-label="刷新信任主机"
        >
          <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
          刷新
        </Button>
      </div>

      {error && (
        <p className="rounded bg-red-50 px-2.5 py-1.5 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      <div className="max-h-56 overflow-y-auto rounded border border-neutral-200 dark:border-neutral-800">
        {loading && entries.length === 0 && (
          <p className="p-3 text-xs text-neutral-500">加载中…</p>
        )}
        {!loading && entries.length === 0 && (
          <p className="p-3 text-xs text-neutral-500">
            暂无已记录的 SSH 信任主机指纹。
          </p>
        )}
        {!loading && entries.length > 0 && filtered.length === 0 && (
          <p className="p-3 text-xs text-neutral-500">无匹配的信任主机记录。</p>
        )}
        {filtered.length > 0 && (
          <ul>
            {filtered.map((entry) => (
              <li
                key={entry.hostPort}
                className="flex items-center justify-between gap-3 border-b border-neutral-100 px-3 py-2 last:border-b-0 dark:border-neutral-800"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-xs font-medium">
                    {entry.hostPort}
                  </div>
                  <div
                    className="truncate font-mono text-[11px] text-neutral-500"
                    title={entry.fingerprint}
                  >
                    {entry.fingerprint}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={removingHost === entry.hostPort}
                  onClick={() => void removeEntry(entry)}
                >
                  <Trash2Icon />
                  {removingHost === entry.hostPort ? "移除中…" : "移除指纹"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
