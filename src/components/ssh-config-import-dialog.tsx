"use client";

import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  sshApi,
  type SshConfigImportResponse,
} from "@/lib/api/ssh";
import { translateError } from "@/lib/tauri-api";

export interface SshConfigImportDialogProps {
  /** 是否打开导入弹窗 */
  open: boolean;
  /** 关闭弹窗回调 */
  onOpenChange: (open: boolean) => void;
  /** 导入成功回调（仅填充表单草稿，不写回配置文件） */
  onImported: (result: SshConfigImportResponse) => void;
}

/**
 * `~/.ssh/config` 单次只读导入弹窗。
 *
 * 读取本机 `~/.ssh/config` 的具名 Host 别名，选中后递归展开 `ProxyJump`
 * 为多跳配置并回填到连接表单，严禁写回或双向绑定源文件。
 */
export function SshConfigImportDialog({
  open,
  onOpenChange,
  onImported,
}: SshConfigImportDialogProps) {
  const [hosts, setHosts] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [resolvingAlias, setResolvingAlias] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setError(null);
    setLoading(true);
    sshApi
      .listConfigHosts()
      .then((list) => setHosts(list))
      .catch((e) => {
        setHosts([]);
        setError(translateError(e));
      })
      .finally(() => setLoading(false));
  }, [open]);

  const filteredHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return hosts;
    return hosts.filter((alias) => alias.toLowerCase().includes(q));
  }, [hosts, query]);

  async function pickHost(alias: string) {
    setResolvingAlias(alias);
    setError(null);
    try {
      const result = await sshApi.resolveConfigHost(alias);
      onImported(result);
      onOpenChange(false);
    } catch (e) {
      setError(translateError(e));
    } finally {
      setResolvingAlias(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>从 SSH Config 导入</DialogTitle>
          <DialogDescription>
            单次只读解析 ~/.ssh/config 与递归 ProxyJump，导入后仅填充当前表单草稿，不会修改原文件。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 Host 别名…"
            aria-label="搜索 SSH Host 别名"
            className="rounded-md border border-neutral-300 px-2.5 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />

          <div className="max-h-60 overflow-y-auto rounded-md border border-neutral-200 dark:border-neutral-800">
            {loading && (
              <p className="p-3 text-xs text-neutral-500">正在读取 ~/.ssh/config…</p>
            )}
            {!loading && error && hosts.length === 0 && (
              <p className="p-3 text-xs text-red-600 dark:text-red-400">{error}</p>
            )}
            {!loading && !error && hosts.length === 0 && (
              <p className="p-3 text-xs text-neutral-500">
                ~/.ssh/config 中未发现具名 Host 条目。
              </p>
            )}
            {!loading && hosts.length > 0 && filteredHosts.length === 0 && (
              <p className="p-3 text-xs text-neutral-500">无匹配的 Host 别名。</p>
            )}
            {!loading && filteredHosts.length > 0 && (
              <ul>
                {filteredHosts.map((alias) => (
                  <li
                    key={alias}
                    className="border-b border-neutral-100 last:border-b-0 dark:border-neutral-800"
                  >
                    <button
                      type="button"
                      disabled={resolvingAlias !== null}
                      onClick={() => void pickHost(alias)}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800"
                    >
                      <span className="font-mono">{alias}</span>
                      <span className="text-xs text-neutral-500">
                        {resolvingAlias === alias ? "解析中…" : "导入"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && hosts.length > 0 && (
            <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
