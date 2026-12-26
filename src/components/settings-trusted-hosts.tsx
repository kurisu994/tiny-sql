"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  FingerprintIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sshApi, type KnownHostEntry } from "@/lib/api/ssh";
import { isTauriRuntime, translateError } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";

/**
 * 设置中心「信任主机」页：管理 tiny-sql 自有 `known_hosts.json` 中的 SSH 公钥指纹。
 *
 * 支持搜索、复制指纹与移除记录；移除后下次连接该主机必须重新走标准 TOFU 弹窗确认，
 * 且绝不读写系统 `~/.ssh/known_hosts`。
 */
export function SettingsTrustedHosts() {
  const confirm = useConfirmStore((s) => s.confirm);
  const [entries, setEntries] = useState<KnownHostEntry[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [removingHost, setRemovingHost] = useState<string | null>(null);
  const [copiedHost, setCopiedHost] = useState<string | null>(null);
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
      setEntries(Array.isArray(list) ? list : []);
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

  async function copyFingerprint(entry: KnownHostEntry) {
    try {
      await navigator.clipboard?.writeText(entry.fingerprint);
      setCopiedHost(entry.hostPort);
      globalThis.setTimeout(() => {
        setCopiedHost((curr) => (curr === entry.hostPort ? null : curr));
      }, 1500);
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  async function removeEntry(entry: KnownHostEntry) {
    const ok = await confirm({
      title: "移除信任主机指纹",
      message: `确定移除「${entry.hostPort}」的已记录指纹？\n移除后下次连接该主机必须重新走标准 TOFU 弹窗确认。`,
      detail: entry.fingerprint,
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
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 text-xs text-muted-foreground">
        <ShieldCheckIcon
          className="mt-0.5 size-4 shrink-0 text-primary dark:text-[#409CFF]"
          strokeWidth={1.75}
        />
        <p className="leading-relaxed">
          仅管理 tiny-sql 自有 <code className="font-mono text-foreground">known_hosts.json</code>
          （严格隔离，绝不读写系统 <code className="font-mono">~/.ssh/known_hosts</code>）。
          移除旧指纹后，下次连接该跳板机将重新弹出 TOFU 指纹核验。
        </p>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
          <Input
            type="text"
            sizeVariant="sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索主机、端口或 SHA256 指纹…"
            aria-label="搜索信任主机"
            className="pl-8"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void loadEntries()}
          aria-label="刷新信任主机"
        >
          <RefreshCwIcon
            data-icon="inline-start"
            className={loading ? "animate-spin" : undefined}
            strokeWidth={1.75}
          />
          刷新
        </Button>
      </div>

      {error && (
        <p className="rounded-xl border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
          {error}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
        {loading && entries.length === 0 && (
          <p className="p-4 text-xs text-muted-foreground">加载信任主机列表…</p>
        )}
        {!loading && entries.length === 0 && (
          <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
            <FingerprintIcon
              className="size-5 text-muted-foreground/50"
              strokeWidth={1.5}
            />
            <p className="text-xs text-muted-foreground">
              暂无已记录的 SSH 信任主机指纹。
            </p>
          </div>
        )}
        {!loading && entries.length > 0 && filtered.length === 0 && (
          <p className="p-4 text-center text-xs text-muted-foreground">
            无匹配的信任主机记录。
          </p>
        )}
        {filtered.length > 0 && (
          <ul className="divide-y divide-border/75">
            {filtered.map((entry) => (
              <li
                key={entry.hostPort}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-xs font-medium text-foreground tabular-nums">
                      {entry.hostPort}
                    </span>
                    <Badge variant="muted" size="xs">
                      已信任
                    </Badge>
                  </div>
                  <div
                    className="truncate font-mono text-[11px] text-muted-foreground"
                    title={entry.fingerprint}
                  >
                    {entry.fingerprint}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`复制 ${entry.hostPort} 指纹`}
                    title="复制指纹"
                    onClick={() => void copyFingerprint(entry)}
                  >
                    {copiedHost === entry.hostPort ? (
                      <CheckIcon
                        className="size-3.5 text-success"
                        strokeWidth={2}
                      />
                    ) : (
                      <CopyIcon className="size-3.5" strokeWidth={1.75} />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={removingHost === entry.hostPort}
                    onClick={() => void removeEntry(entry)}
                  >
                    <Trash2Icon data-icon="inline-start" strokeWidth={1.75} />
                    {removingHost === entry.hostPort ? "移除中…" : "移除指纹"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
