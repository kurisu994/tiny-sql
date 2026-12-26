"use client";

import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DatabaseBackupIcon,
  DownloadIcon,
  Loader2Icon,
  LockIcon,
  SquareIcon,
  UploadIcon,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { connectionSafetyLine, isReadOnly } from "@/lib/connection-meta";
import {
  dbApi,
  translateError,
  type BackupProbeResult,
  type DriverKind,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

interface BackupDialogProps {
  open: boolean;
  connectionId: string;
  driver: DriverKind;
  database: string;
  schema: string | null;
  table: string | null;
  onOpenChange: (open: boolean) => void;
}

/** 将字节数格式化为易读体积 */
function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * 官方备份 / 恢复三段式 Sheet（FR-260 / §6.5）：
 * - 固定顶部展示 `ConnectionIdentityBadge`，明确当前连接、环境、只读态与目标库；
 * - 严格调用本机官方 CLI（mysqldump/mysql、pg_dump/pg_restore、sqlite3），绝不静默降级为内置 SQL dump；
 * - 主操作统一放在固定底栏右侧，运行期提供实时字节计数与「取消中…」状态。
 */
export function BackupDialog({
  open,
  connectionId,
  driver,
  database,
  schema,
  table,
  onOpenChange,
}: BackupDialogProps) {
  const confirm = useConfirmStore((s) => s.confirm);
  const connection = useSessionStore((s) => s.activeConnection);
  const readOnly = isReadOnly(connection);
  const [activeTab, setActiveTab] = useState<"export" | "restore">("export");
  const [dumpPath, setDumpPath] = useState("");
  const [clientPath, setClientPath] = useState("");
  const [probe, setProbe] = useState<BackupProbeResult | null>(null);
  const [scopeTable, setScopeTable] = useState(false);
  const [confirmDb, setConfirmDb] = useState("");
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [bytes, setBytes] = useState(0);
  const [queryId, setQueryId] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const operationTarget = createOperationTarget(connection, {
    database,
    schema,
    table: scopeTable && driver !== "sqlite" ? table : null,
  });

  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setError(null);
    setBytes(0);
    setConfirmDb("");
    setCancelling(false);
    void dbApi
      .probeBackupTools(
        connectionId,
        dumpPath || undefined,
        clientPath || undefined,
      )
      .then(setProbe)
      .catch((e) => setError(translateError(e)));
  }, [open, connectionId, dumpPath, clientPath]);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<{ queryId: string; bytes: number }>(
      "backup:progress",
      (event) => {
        if (!disposed && event.payload.queryId === queryId) {
          setBytes(event.payload.bytes);
        }
      },
    ).then((fn) => {
      unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [open, queryId]);

  async function copyCommand(text: string) {
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedCmd(true);
      globalThis.setTimeout(() => setCopiedCmd(false), 1500);
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  async function runExport() {
    const { save } = await import("@tauri-apps/plugin-dialog");
    // sqlite3 .dump 与 mysqldump 一样产出纯 SQL 文本；pg_dump 用自定义归档格式
    const ext = driver === "postgresql" ? "dump" : "sql";
    const path = await save({
      title: "官方备份导出",
      defaultPath: `${scopeTable && table && driver !== "sqlite" ? table : database}.${ext}`,
      filters: [{ name: "官方备份", extensions: [ext] }],
    });
    if (typeof path !== "string") return;
    const preview = probe?.exportPreview ?? "";
    const ok = await confirm({
      title: "执行官方备份导出",
      message: `将调用官方工具导出到：\n${path}\n\n不会降级为 tiny-sql 内置 SQL dump。`,
      detail: preview || undefined,
      target: operationTarget,
      confirmText: "开始导出",
    });
    if (!ok) return;
    const id = crypto.randomUUID();
    setQueryId(id);
    setRunning(true);
    setCancelling(false);
    setError(null);
    setMessage(null);
    setBytes(0);
    try {
      const result = await dbApi.backupExport(connectionId, {
        database,
        schema,
        table: scopeTable && driver !== "sqlite" ? table : null,
        path,
        dumpPath: dumpPath || null,
        queryId: id,
      });
      setMessage(
        `已备份 ${formatByteSize(result.bytes)}（${result.toolVersion}）`,
      );
    } catch (e) {
      setError(translateError(e));
    } finally {
      setRunning(false);
      setCancelling(false);
      setQueryId(null);
    }
  }

  async function runRestore() {
    if (readOnly) {
      setError("该连接已设为应用只读，已拒绝恢复。");
      return;
    }
    if (confirmDb.trim() !== database.trim()) {
      setError("请手输当前数据库名以确认恢复目标");
      return;
    }
    const { open: openFile } = await import("@tauri-apps/plugin-dialog");
    const path = await openFile({
      title: "选择官方备份文件",
      multiple: false,
    });
    if (typeof path !== "string") return;
    const preview = probe?.restorePreview ?? "";
    const ok = await confirm({
      title: "执行官方恢复",
      message: `${connectionSafetyLine(connection)}\n将向目标库「${database}」写入恢复数据：\n${path}\n\n这不是内置 SQL dump 导入，请确认备份文件来源与目标库一致。`,
      detail: preview || undefined,
      target: createOperationTarget(connection, { database, schema }),
      confirmText: "确认恢复",
      danger: true,
    });
    if (!ok) return;
    const id = crypto.randomUUID();
    setQueryId(id);
    setRunning(true);
    setCancelling(false);
    setError(null);
    setMessage(null);
    setBytes(0);
    try {
      const result = await dbApi.backupRestore(connectionId, {
        database,
        confirmDatabase: confirmDb,
        schema,
        path,
        clientPath: clientPath || null,
        queryId: id,
      });
      setMessage(
        `已恢复 ${formatByteSize(result.bytes)}（${result.toolVersion}）`,
      );
    } catch (e) {
      setError(translateError(e));
    } finally {
      setRunning(false);
      setCancelling(false);
      setQueryId(null);
    }
  }

  async function cancelTask() {
    if (!queryId || cancelling) return;
    setCancelling(true);
    try {
      await dbApi.cancelQuery(queryId);
    } catch {
      // 取消失败不覆盖主错误
    }
  }

  const dbMatched = confirmDb.trim() === database.trim() && database.trim() !== "";
  const activePreview =
    activeTab === "export"
      ? (probe?.exportPreview ?? "")
      : (probe?.restorePreview ?? "");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!running) onOpenChange(next);
      }}
    >
      <DialogContent size="sheet" className="sm:max-w-lg">
        <Tabs
          value={activeTab}
          onValueChange={(val) => {
            if (running) return;
            setActiveTab(val as "export" | "restore");
            setError(null);
            setMessage(null);
          }}
          className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden"
        >
          {/* 固定顶栏：身份标识 + 模式切换 */}
          <div className="shrink-0 space-y-3 border-b border-border bg-sidebar/55 px-5 pt-5 pb-3.5 pr-12">
            <DialogHeader>
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
                  <DatabaseBackupIcon className="size-4" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <DialogTitle>官方备份 / 恢复</DialogTitle>
                  <DialogDescription>
                    经当前连接（含 SSH 隧道）调用本机官方 CLI，找不到工具不会回退为内置 SQL dump。
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <ConnectionIdentityBadge
              target={operationTarget}
              sshHopCount={
                connection?.ssh.enabled ? connection.ssh.hops.length : undefined
              }
              variant="sheet"
              className="w-full"
            />

            <TabsList className="grid w-52 grid-cols-2">
              <TabsTrigger value="export" disabled={running}>
                备份导出
              </TabsTrigger>
              <TabsTrigger value="restore" disabled={running}>
                备份恢复
              </TabsTrigger>
            </TabsList>
          </div>

          {/* 独立滚动正文 */}
          <DialogBody className="space-y-3">
            <TabsContent value="export" className="space-y-3">
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={scopeTable && driver !== "sqlite"}
                  disabled={!table || running || driver === "sqlite"}
                  onChange={(e) => setScopeTable(e.target.checked)}
                  className="size-3.5 accent-primary"
                />
                <span>
                  仅导出当前表
                  {driver === "sqlite"
                    ? "（SQLite 官方备份只能整库，单表请用内置 dump）"
                    : table
                      ? `（${table}）`
                      : "（请先打开一张表）"}
                </span>
              </label>

              <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    官方备份工具路径（可空，默认 PATH）
                  </span>
                  <Badge variant={probe?.dump ? "success" : "danger"} size="xs">
                    {probe?.dump ? "工具已就绪" : "未找到工具"}
                  </Badge>
                </div>
                <Input
                  sizeVariant="sm"
                  value={dumpPath}
                  disabled={running}
                  placeholder="留空自动搜索 PATH（如 mysqldump / pg_dump / sqlite3）"
                  onChange={(e) => setDumpPath(e.target.value)}
                  spellCheck={false}
                  className="font-mono"
                />
                <p className="text-[11px] text-muted-foreground">
                  {probe?.dump
                    ? `检测到版本：${probe.dump.version}`
                    : "未在 PATH 中找到对应官方备份工具，请安装客户端工具或填入可执行文件绝对路径。"}
                </p>
              </div>
            </TabsContent>

            <TabsContent value="restore" className="space-y-3">
              {readOnly ? (
                <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-foreground">
                  <LockIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>当前连接已设为应用只读，官方恢复入口已锁定。</span>
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-foreground">
                  <AlertTriangleIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>
                    恢复会直接写入并可能覆盖目标库「
                    <code className="font-mono font-semibold">{database}</code>
                    」。请在下方手输库名确认目标。
                  </span>
                </div>
              )}

              <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    确认目标库名
                  </span>
                  {confirmDb.length > 0 && (
                    <Badge
                      variant={dbMatched ? "success" : "warning"}
                      size="xs"
                    >
                      {dbMatched ? "目标已匹配" : `需输入 ${database}`}
                    </Badge>
                  )}
                </div>
                <Input
                  sizeVariant="sm"
                  value={confirmDb}
                  disabled={running || readOnly}
                  placeholder={`输入「${database}」以解锁恢复`}
                  onChange={(e) => setConfirmDb(e.target.value)}
                  spellCheck={false}
                  className="font-mono"
                />
              </div>

              <div className="space-y-2 rounded-xl border border-border bg-card p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    官方恢复工具路径（可空，默认 PATH）
                  </span>
                  <Badge variant={probe?.client ? "success" : "danger"} size="xs">
                    {probe?.client ? "工具已就绪" : "未找到工具"}
                  </Badge>
                </div>
                <Input
                  sizeVariant="sm"
                  value={clientPath}
                  disabled={running}
                  placeholder="留空自动搜索 PATH（如 mysql / pg_restore / sqlite3）"
                  onChange={(e) => setClientPath(e.target.value)}
                  spellCheck={false}
                  className="font-mono"
                />
                <p className="text-[11px] text-muted-foreground">
                  {probe?.client
                    ? `检测到版本：${probe.client.version}`
                    : "未在 PATH 中找到对应官方恢复工具，请安装客户端工具或指定路径。"}
                </p>
              </div>
            </TabsContent>

            {/* 命令预览卡片 */}
            {activePreview && (
              <div className="overflow-hidden rounded-xl border border-border bg-muted/45">
                <div className="flex items-center justify-between border-b border-border/75 px-3 py-1.5 text-[11px] text-muted-foreground">
                  <span>命令预览</span>
                  <button
                    type="button"
                    onClick={() => void copyCommand(activePreview)}
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    {copiedCmd ? (
                      <>
                        <CheckIcon className="size-3 text-success" strokeWidth={2} />
                        已复制
                      </>
                    ) : (
                      <>
                        <CopyIcon className="size-3" strokeWidth={1.75} />
                        复制
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-28 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-foreground">
                  {activePreview}
                </pre>
              </div>
            )}

            {/* 实时传输进度 */}
            {running && (
              <div className="flex items-center gap-2.5 rounded-xl border border-primary/25 bg-primary-subtle px-3.5 py-2.5 text-xs text-primary dark:text-[#409CFF]">
                <Loader2Icon className="size-4 shrink-0 animate-spin" />
                <span className="min-w-0 flex-1 tabular-nums">
                  {cancelling
                    ? "正在终止子进程并等待退出…"
                    : `${activeTab === "export" ? "备份写入中" : "恢复执行中"}… 已处理 ${formatByteSize(bytes)}`}
                </span>
              </div>
            )}

            {message && (
              <p className="flex items-center gap-1.5 rounded-xl border border-success/25 bg-success-subtle px-3 py-2 text-xs text-success-foreground tabular-nums">
                <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span>{message}</span>
              </p>
            )}
            {error && (
              <p className="flex items-start gap-1.5 rounded-xl border border-destructive/25 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
                <AlertCircleIcon
                  className="mt-0.5 size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <span>{error}</span>
              </p>
            )}
          </DialogBody>

          {/* 固定底栏：运行期展示取消任务，空闲时主操作位于右侧 */}
          <DialogFooter className="mx-0 mb-0">
            {running ? (
              <Button
                type="button"
                variant="outline"
                disabled={cancelling}
                onClick={() => void cancelTask()}
              >
                <SquareIcon data-icon="inline-start" strokeWidth={1.75} />
                {cancelling ? "取消中…" : "取消任务"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                关闭
              </Button>
            )}

            {activeTab === "export" ? (
              <Button
                type="button"
                disabled={running || !probe?.dump}
                onClick={() => void runExport()}
              >
                <DownloadIcon data-icon="inline-start" strokeWidth={1.75} />
                {running ? "导出中…" : "选择路径并导出"}
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                disabled={readOnly || running || !probe?.client || !dbMatched}
                onClick={() => void runRestore()}
              >
                <UploadIcon data-icon="inline-start" strokeWidth={1.75} />
                {running ? "恢复中…" : "选择文件并恢复"}
              </Button>
            )}
          </DialogFooter>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
