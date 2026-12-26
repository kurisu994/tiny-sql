"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";

import { createOperationTarget } from "@/components/shared/operation-target";
import { confirmDiscardSessionChanges } from "@/components/shared/unsaved-changes";
import { Badge } from "@/components/ui/badge";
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
  translateError,
  updateApi,
  type UpdateDownloadEvent,
  type UpdateInfo,
} from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";
import { effectiveProxy, useSettingsStore } from "@/stores/settings-store";

type InstallState = "idle" | "downloading" | "ready" | "error";

interface UpdateDialogProps {
  updateInfo: UpdateInfo | null;
  onDismiss: () => void;
}

function formatBytes(value: number): string {
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * macOS 软件更新弹窗（§6.5）：
 * - 覆盖版本变更徽章、更新日志、确定/未知总体积下载进度、失败重试与下载期防误关；
 * - 点击「重启完成更新」前统一触发 P0-06 未保存 SQL / 未提交表格编辑 / 未提交事务离开保护。
 */
export function UpdateDialog({ updateInfo, onDismiss }: UpdateDialogProps) {
  const updateProxy = useSettingsStore((s) => s.updateProxy);
  const [installState, setInstallState] = useState<InstallState>("idle");
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!updateInfo) return;
    setInstallState("idle");
    setDownloaded(0);
    setTotal(null);
    setError(null);
  }, [updateInfo]);

  const progress = useMemo(() => {
    if (!total) return null;
    return Math.min(100, Math.round((downloaded / total) * 100));
  }, [downloaded, total]);

  if (!updateInfo) return null;

  function handleDownloadEvent(event: UpdateDownloadEvent) {
    if (event.event === "Started") {
      setDownloaded(0);
      setTotal(event.data.contentLength ?? null);
      return;
    }

    if (event.event === "Progress") {
      setDownloaded((current) => current + event.data.chunkLength);
      return;
    }

    setInstallState("ready");
  }

  async function startDownload() {
    setInstallState("downloading");
    setDownloaded(0);
    setTotal(null);
    setError(null);

    try {
      await updateApi.downloadAndInstall(
        handleDownloadEvent,
        effectiveProxy(updateProxy),
      );
      setInstallState("ready");
    } catch (e) {
      setInstallState("error");
      setError(translateError(e));
    }
  }

  async function relaunch() {
    // P0-06：重启应用前校验未保存 SQL、未提交编辑、在途提交与活跃事务
    const session = useSessionStore.getState();
    const canRestart = await confirmDiscardSessionChanges(session.tabs, {
      title: "重启完成更新",
      actionLabel: "重启应用完成更新",
      confirmText: "丢弃并重启",
      target: session.activeConnection
        ? createOperationTarget(session.activeConnection, {
            database: session.selectedDb,
            schema: session.selectedSchema,
          })
        : null,
    });
    if (!canRestart) return;

    setError(null);
    try {
      await updateApi.relaunch();
    } catch (e) {
      setInstallState("error");
      setError(translateError(e));
    }
  }

  const notes = updateInfo.body?.trim();
  const downloading = installState === "downloading";

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open && !downloading) onDismiss();
      }}
    >
      <DialogContent size="lg" showCloseButton={!downloading}>
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-sidebar">
              <img
                src="/logo.svg"
                alt="tiny-sql"
                className="h-5 w-auto"
                draggable={false}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle>发现新版本 {updateInfo.version}</DialogTitle>
                <Badge variant="info" size="xs" className="font-mono tabular-nums">
                  v{updateInfo.currentVersion} → v{updateInfo.version}
                </Badge>
              </div>
              <DialogDescription>
                更新包安装完成后需要重启应用生效。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-3">
          {notes ? (
            <div className="max-h-56 overflow-y-auto rounded-xl border border-border bg-muted/45 p-3.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
              {notes}
            </div>
          ) : (
            <p className="rounded-xl border border-border bg-muted/45 p-3.5 text-xs text-muted-foreground">
              这个版本没有附带更新说明。
            </p>
          )}

          {downloading && (
            <div className="space-y-2 rounded-xl border border-border bg-card p-3">
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className={
                    progress === null
                      ? "h-full w-1/3 animate-pulse rounded-full bg-primary"
                      : "h-full rounded-full bg-primary transition-[width] duration-150"
                  }
                  style={
                    progress === null ? undefined : { width: `${progress}%` }
                  }
                />
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {progress === null
                  ? downloaded > 0
                    ? `正在下载更新包（已下载 ${formatBytes(downloaded)}，总大小未知）…`
                    : "正在连接更新服务器并下载更新包…"
                  : `正在下载 ${progress}% (${formatBytes(downloaded)} / ${formatBytes(total ?? downloaded)})`}
              </p>
            </div>
          )}

          {installState === "ready" && (
            <p className="flex items-center gap-2 rounded-xl border border-success/25 bg-success-subtle p-3 text-xs text-success-foreground">
              <CheckCircle2Icon className="size-4 shrink-0" strokeWidth={1.75} />
              <span>更新已安装就绪，重启应用后将立即进入新版本。</span>
            </p>
          )}

          {error && (
            <p className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-danger-subtle p-3 text-xs text-danger-foreground">
              <AlertCircleIcon
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>更新失败：{error}</span>
            </p>
          )}
        </div>

        <DialogFooter>
          {installState === "ready" ? (
            <>
              <Button type="button" variant="outline" onClick={onDismiss}>
                稍后重启
              </Button>
              <Button type="button" onClick={() => void relaunch()}>
                <RotateCwIcon data-icon="inline-start" strokeWidth={1.75} />
                重启完成更新
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={onDismiss}
                disabled={downloading}
              >
                稍后
              </Button>
              <Button
                type="button"
                onClick={() => void startDownload()}
                disabled={downloading}
              >
                {downloading ? (
                  <RefreshCwIcon
                    data-icon="inline-start"
                    className="animate-spin"
                  />
                ) : (
                  <DownloadIcon data-icon="inline-start" strokeWidth={1.75} />
                )}
                {downloading
                  ? "下载中…"
                  : installState === "error"
                    ? "重新下载"
                    : "下载并安装"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
