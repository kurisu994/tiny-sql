"use client";

import { useEffect, useState } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileUpIcon,
  NetworkIcon,
  Share2Icon,
  ShieldCheckIcon,
  UploadIcon,
} from "lucide-react";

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
import { connectionEnv, envLabel } from "@/lib/connection-meta";
import {
  connectionApi,
  driverLabel,
  isFileBasedDriver,
  translateError,
  type SharePreviewItem,
  type StoredConnection,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSnippetStore } from "@/stores/snippet-store";

interface ShareDialogProps {
  open: boolean;
  connections: StoredConnection[];
  onOpenChange: (open: boolean) => void;
  onImported: () => Promise<void>;
}

/**
 * 加密分享连接三段式 Sheet（FR-221 / §6.5）：
 * - 独立分享口令导出 / 导入，绝不导出本机 `master.key`，默认不打包私钥原文；
 * - 主操作统一收口至固定底栏右侧，支持全选/清空、私钥原文风险提示与导入预览。
 */
export function ShareDialog({
  open,
  connections,
  onOpenChange,
  onImported,
}: ShareDialogProps) {
  const confirm = useConfirmStore((s) => s.confirm);
  const loadSnippets = useSnippetStore((s) => s.load);
  const [activeTab, setActiveTab] = useState<"export" | "import">("export");
  const [selected, setSelected] = useState<string[]>([]);
  const [password, setPassword] = useState("");
  const [showExportPwd, setShowExportPwd] = useState(false);
  const [includeKeys, setIncludeKeys] = useState(false);
  const [includeSnippets, setIncludeSnippets] = useState(false);
  const [importPassword, setImportPassword] = useState("");
  const [showImportPwd, setShowImportPwd] = useState(false);
  const [preview, setPreview] = useState<SharePreviewItem[] | null>(null);
  const [previewSnippetCount, setPreviewSnippetCount] = useState(0);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      // 关闭弹窗时彻底清空敏感口令与明文显隐状态，防止再次打开残留
      setPassword("");
      setShowExportPwd(false);
      setImportPassword("");
      setShowImportPwd(false);
      setPreview(null);
      setPreviewSnippetCount(0);
      setImportPath(null);
      setError(null);
      setMessage(null);
      return;
    }
    setError(null);
    setMessage(null);
  }, [open]);

  function toggle(id: string) {
    setSelected((items) =>
      items.includes(id) ? items.filter((item) => item !== id) : [...items, id],
    );
  }

  function selectAll() {
    setSelected(connections.map((c) => c.id));
  }

  function clearSelection() {
    setSelected([]);
  }

  async function exportShare() {
    if (!password) {
      setError("分享口令不能为空");
      return;
    }
    if (includeKeys) {
      const ok = await confirm({
        title: "包含私钥内容",
        message:
          "分享文件将写入私钥原文。拿到口令的人可以复制这些钥匙。确定继续？",
        confirmText: "仍然包含",
        danger: true,
      });
      if (!ok) return;
    }
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "导出连接分享文件",
      defaultPath: "tiny-sql-share.json",
      filters: [{ name: "tiny-sql share", extensions: ["json"] }],
    });
    if (typeof path !== "string") return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await connectionApi.shareExport(
        selected,
        password,
        path,
        includeKeys,
        includeSnippets,
      );
      setMessage(`已导出 ${selected.length} 条连接到分享文件`);
    } catch (e) {
      setError(translateError(e));
    } finally {
      setBusy(false);
    }
  }

  async function pickImport() {
    const { open: openFile } = await import("@tauri-apps/plugin-dialog");
    const path = await openFile({
      title: "打开连接分享文件",
      multiple: false,
      filters: [{ name: "tiny-sql share", extensions: ["json"] }],
    });
    if (typeof path !== "string") return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await connectionApi.sharePreview(path, importPassword);
      setImportPath(path);
      setPreview(result.connections);
      setPreviewSnippetCount(result.snippetCount ?? 0);
    } catch (e) {
      setPreview(null);
      setPreviewSnippetCount(0);
      setImportPath(null);
      setError(translateError(e));
    } finally {
      setBusy(false);
    }
  }

  async function doImport() {
    if (!importPath) return;
    const snippetNote =
      previewSnippetCount > 0 ? `及 ${previewSnippetCount} 条绑定 SQL 收藏` : "";
    const ok = await confirm({
      title: "导入连接",
      message: `将导入 ${preview?.length ?? 0} 条连接${snippetNote}（自动分配新 ID，不覆盖已有连接，不带入对方 SSH 主机指纹）。`,
      confirmText: "确认导入",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const count = await connectionApi.shareImport(importPath, importPassword);
      setMessage(
        previewSnippetCount > 0
          ? `已导入 ${count} 条连接与 ${previewSnippetCount} 条 SQL 收藏`
          : `已导入 ${count} 条连接`,
      );
      await onImported();
      await loadSnippets();
    } catch (e) {
      setError(translateError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent size="sheet" className="sm:max-w-lg">
        <Tabs
          value={activeTab}
          onValueChange={(val) => {
            setActiveTab(val as "export" | "import");
            setError(null);
            setMessage(null);
          }}
          className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden"
        >
          {/* 固定顶栏 */}
          <div className="shrink-0 space-y-3 border-b border-border bg-sidebar/55 px-5 pt-5 pb-3.5 pr-12">
            <DialogHeader>
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
                  <Share2Icon className="size-4" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <DialogTitle>加密分享连接</DialogTitle>
                  <DialogDescription>
                    使用独立口令加密导出或导入，不含本机 master.key；对方首次连接仍走本机 TOFU。
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <TabsList className="grid w-52 grid-cols-2">
              <TabsTrigger value="export">导出</TabsTrigger>
              <TabsTrigger value="import">导入</TabsTrigger>
            </TabsList>
          </div>

          {/* 独立滚动正文 */}
          <DialogBody className="space-y-3">
            <TabsContent value="export" className="space-y-3">
              {/* 连接多选列表 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">
                    选择要导出的连接
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      已选 {selected.length} / {connections.length}
                    </span>
                    <button
                      type="button"
                      onClick={selectAll}
                      disabled={connections.length === 0}
                      className="text-primary hover:underline disabled:opacity-40 dark:text-[#409CFF]"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={clearSelection}
                      disabled={selected.length === 0}
                      className="text-muted-foreground hover:text-foreground disabled:opacity-40"
                    >
                      清空
                    </button>
                  </div>
                </div>

                <ul className="max-h-44 divide-y divide-border/75 overflow-y-auto rounded-xl border border-border bg-card shadow-2xs">
                  {connections.length === 0 ? (
                    <li className="px-3.5 py-5 text-center text-xs text-muted-foreground">
                      暂无可导出的连接配置。
                    </li>
                  ) : (
                    connections.map((connection) => {
                      const env = connectionEnv(connection);
                      const envText = envLabel(env);
                      return (
                        <li key={connection.id}>
                          <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs hover:bg-accent/55">
                            <input
                              type="checkbox"
                              checked={selected.includes(connection.id)}
                              onChange={() => toggle(connection.id)}
                              className="size-3.5 accent-primary"
                            />
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                              {connection.name}
                            </span>
                            {envText && (
                              <Badge
                                variant={
                                  env === "prod"
                                    ? "danger"
                                    : env === "staging"
                                      ? "warning"
                                      : "info"
                                }
                                size="xs"
                              >
                                {envText}
                              </Badge>
                            )}
                            <Badge variant="muted" size="xs">
                              {driverLabel(connection.driver)}
                            </Badge>
                            {!isFileBasedDriver(connection.driver) &&
                              connection.ssh.enabled && (
                              <Badge
                                variant="muted"
                                size="xs"
                                className="tabular-nums"
                              >
                                <NetworkIcon className="size-2.5" strokeWidth={1.75} />
                                {connection.ssh.hops.length}
                              </Badge>
                            )}
                          </label>
                        </li>
                      );
                    })
                  )}
                </ul>
              </div>

              {/* 分享口令 */}
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-foreground">分享口令</span>
                <div className="relative">
                  <Input
                    type={showExportPwd ? "text" : "password"}
                    sizeVariant="sm"
                    placeholder="为本次导出文件设置独立加密口令"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="new-password"
                    spellCheck={false}
                    className="pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => setShowExportPwd((s) => !s)}
                    tabIndex={-1}
                    aria-label={showExportPwd ? "隐藏分享口令" : "显示分享口令"}
                    className="absolute inset-y-0 right-0 flex items-center px-2 text-muted-foreground hover:text-foreground"
                  >
                    {showExportPwd ? (
                      <EyeOffIcon className="size-3.5" strokeWidth={1.75} />
                    ) : (
                      <EyeIcon className="size-3.5" strokeWidth={1.75} />
                    )}
                  </button>
                </div>
              </label>

              {/* 导出附加选项 */}
              <div className="space-y-2 rounded-xl border border-border bg-card p-3">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={includeKeys}
                    onChange={(e) => setIncludeKeys(e.target.checked)}
                    className="size-3.5 accent-primary"
                  />
                  <span>包含 SSH 私钥文件内容（默认仅保留本地路径）</span>
                </label>

                {includeKeys && (
                  <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-subtle px-2.5 py-2 text-[11px] text-warning-foreground">
                    <AlertTriangleIcon
                      className="mt-0.5 size-3.5 shrink-0"
                      strokeWidth={1.75}
                    />
                    <span>
                      高风险提示：勾选后将把私钥原文加密写入分享文件，请务必通过独立可信通道传递口令。
                    </span>
                  </div>
                )}

                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={includeSnippets}
                    onChange={(e) => setIncludeSnippets(e.target.checked)}
                    className="size-3.5 accent-primary"
                  />
                  <span>包含绑定到所选连接的 SQL 收藏片段</span>
                </label>
              </div>
            </TabsContent>

            <TabsContent value="import" className="space-y-3">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-foreground">分享口令</span>
                <div className="relative">
                  <Input
                    type={showImportPwd ? "text" : "password"}
                    sizeVariant="sm"
                    placeholder="输入对方提供的分享口令"
                    value={importPassword}
                    onChange={(e) => setImportPassword(e.target.value)}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    className="pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => setShowImportPwd((s) => !s)}
                    tabIndex={-1}
                    aria-label={showImportPwd ? "隐藏导入口令" : "显示导入口令"}
                    className="absolute inset-y-0 right-0 flex items-center px-2 text-muted-foreground hover:text-foreground"
                  >
                    {showImportPwd ? (
                      <EyeOffIcon className="size-3.5" strokeWidth={1.75} />
                    ) : (
                      <EyeIcon className="size-3.5" strokeWidth={1.75} />
                    )}
                  </button>
                </div>
              </label>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !importPassword}
                onClick={() => void pickImport()}
              >
                <FileUpIcon data-icon="inline-start" strokeWidth={1.75} />
                选择文件并预览
              </Button>

              {preview && (
                <div className="space-y-2 rounded-xl border border-border bg-card p-3.5 text-xs shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground">
                      待导入预览（{preview.length} 条连接）
                    </span>
                    <Badge variant="info" size="xs">
                      <ShieldCheckIcon className="size-2.5" strokeWidth={1.75} />
                      不含主机指纹
                    </Badge>
                  </div>
                  <ul className="divide-y divide-border/75 rounded-lg border border-border/75 bg-muted/35">
                    {preview.map((item) => (
                      <li
                        key={`${item.name}-${item.driver}`}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <span className="truncate font-medium text-foreground">
                          {item.name}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                          {item.driver} · {item.hopCount} 跳
                        </span>
                      </li>
                    ))}
                  </ul>
                  {previewSnippetCount > 0 && (
                    <p className="text-[11px] text-muted-foreground">
                      附带 {previewSnippetCount} 条绑定 SQL 收藏片段（导入后自动关联至新连接）。
                    </p>
                  )}
                </div>
              )}
            </TabsContent>

            {message && (
              <p className="flex items-center gap-1.5 rounded-xl border border-success/25 bg-success-subtle px-3 py-2 text-xs text-success-foreground">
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

          {/* 固定底栏：主操作位于右侧 */}
          <DialogFooter className="mx-0 mb-0">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            {activeTab === "export" ? (
              <Button
                type="button"
                disabled={busy || selected.length === 0 || !password}
                onClick={() => void exportShare()}
              >
                <DownloadIcon data-icon="inline-start" strokeWidth={1.75} />
                {busy ? "导出中…" : "导出分享文件"}
              </Button>
            ) : (
              <Button
                type="button"
                disabled={busy || !importPath}
                onClick={() => void doImport()}
              >
                <UploadIcon data-icon="inline-start" strokeWidth={1.75} />
                {busy ? "导入中…" : "确认导入"}
              </Button>
            )}
          </DialogFooter>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
