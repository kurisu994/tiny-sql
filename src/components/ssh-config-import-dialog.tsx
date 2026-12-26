"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  FileInputIcon,
  Loader2Icon,
  SearchIcon,
  TerminalIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
  /** 当前表单是否已存在 SSH 跳板草稿（用于展示覆盖提示；可选） */
  hasExistingHops?: boolean;
}

/**
 * `~/.ssh/config` 单次只读导入弹窗（§6.1）：
 *
 * 读取本机 `~/.ssh/config` 的具名 Host 别名，选中后递归展开 `ProxyJump`
 * 为多跳配置并回填到连接表单，严禁写回或双向绑定源文件。
 */
export function SshConfigImportDialog({
  open,
  onOpenChange,
  onImported,
  hasExistingHops = false,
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
      <DialogContent size="md">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
              <FileInputIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>从 SSH Config 导入</DialogTitle>
              <DialogDescription>
                单次只读解析 ~/.ssh/config 与递归 ProxyJump，仅填充当前表单草稿，不修改源文件。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {hasExistingHops && (
            <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
              <AlertTriangleIcon
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
              />
              <span>导入后将覆盖当前表单中已配置的 SSH 跳板草稿。</span>
            </div>
          )}

          <div className="relative">
            <SearchIcon
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
            />
            <Input
              type="text"
              sizeVariant="sm"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Host 别名…"
              aria-label="搜索 SSH Host 别名"
              className="pl-8"
            />
          </div>

          <div className="max-h-64 overflow-y-auto rounded-xl border border-border bg-card shadow-2xs">
            {loading && (
              <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                <Loader2Icon className="size-3.5 animate-spin" />
                <span>正在读取 ~/.ssh/config…</span>
              </div>
            )}
            {!loading && error && hosts.length === 0 && (
              <p className="p-4 text-xs text-danger-foreground">{error}</p>
            )}
            {!loading && !error && hosts.length === 0 && (
              <p className="p-4 text-center text-xs text-muted-foreground">
                ~/.ssh/config 中未发现具名 Host 条目。
              </p>
            )}
            {!loading && hosts.length > 0 && filteredHosts.length === 0 && (
              <p className="p-4 text-center text-xs text-muted-foreground">
                无匹配的 Host 别名。
              </p>
            )}
            {!loading && filteredHosts.length > 0 && (
              <ul className="divide-y divide-border/75">
                {filteredHosts.map((alias) => {
                  const resolving = resolvingAlias === alias;
                  return (
                    <li key={alias}>
                      <button
                        type="button"
                        disabled={resolvingAlias !== null}
                        onClick={() => void pickHost(alias)}
                        className="group flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-[13px] transition-colors hover:bg-accent/70 disabled:opacity-50"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <TerminalIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            strokeWidth={1.75}
                          />
                          <span className="truncate font-mono font-medium text-foreground">
                            {alias}
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground">
                          {resolving ? (
                            <>
                              <Loader2Icon className="size-3 animate-spin" />
                              解析中…
                            </>
                          ) : (
                            <>
                              导入
                              <ArrowRightIcon className="size-3" strokeWidth={1.75} />
                            </>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {error && hosts.length > 0 && (
            <p className="rounded-lg border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
              {error}
            </p>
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
