"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  FileSpreadsheetIcon,
  FolderOpenIcon,
  InfoIcon,
  Loader2Icon,
  UploadIcon,
} from "lucide-react";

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
import { NativeSelect } from "@/components/ui/select";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type CsvPreview,
  type DriverKind,
} from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

interface ImportCsvDialogProps {
  open: boolean;
  connectionId: string;
  driver: DriverKind;
  database: string;
  schema: string | null;
  table: string;
  /** 目标表列（列映射下拉选项） */
  tableColumns: ColumnMeta[];
  onOpenChange: (open: boolean) => void;
  /** 导入成功后通知调用方（刷新已由本组件绑定原始 tabId 唯一执行，避免重复刷新） */
  onImported: () => void;
}

/**
 * CSV 导入三段式 Sheet（FR-252 / §6.5）：
 * - 列映射表限高 `max-h-[42vh]` + 吸顶表头，杜绝宽表撑破视口；
 * - 清晰说明分批事务写入的真实失败语义；
 * - 发起导入时锁定原始 `tabId`，仅对该 tab 执行一次 `browseRefresh`，避免切 tab 刷错或重复刷新。
 */
export function ImportCsvDialog({
  open,
  connectionId,
  driver,
  database,
  schema,
  table,
  tableColumns,
  onOpenChange,
  onImported,
}: ImportCsvDialogProps) {
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const browseRefresh = useSessionStore((s) => s.browseRefresh);
  // 打开弹窗时记录发起导入的原始浏览 tabId，确保异步导入结束后只刷新目标 tab
  const initiatingTabIdRef = useRef<string | null>(null);
  // 单调递增预览请求代次，确保切换首行表头或重新选文件时丢弃旧预览结果
  const previewReqGenRef = useRef(0);

  const [path, setPath] = useState<string | null>(null);
  const [hasHeader, setHasHeader] = useState(true);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [skipErrors, setSkipErrors] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    inserted: number;
    failedRows: number[];
  } | null>(null);

  // 打开或关闭时递增预览代次并重置瞬态；打开时捕获发起导入的原始 tabId
  useEffect(() => {
    previewReqGenRef.current += 1;
    setLoadingPreview(false);
    if (open) {
      initiatingTabIdRef.current = useSessionStore.getState().activeTabId;
      setPath(null);
      setPreview(null);
      setMapping([]);
      setHasHeader(true);
      setSkipErrors(false);
      setError(null);
      setResult(null);
    }
  }, [open]);

  /** 默认映射：CSV 列名与表列同名自动匹配（大小写不敏感） */
  const computeDefaultMapping = useMemo(
    () => (data: CsvPreview, withHeader: boolean) => {
      const known = new Map(
        tableColumns.map((c) => [c.name.toLowerCase(), c.name]),
      );
      return data.headers.map((header) => {
        if (!withHeader) return null;
        return known.get(header.trim().toLowerCase()) ?? null;
      });
    },
    [tableColumns],
  );

  const mappedCount = mapping.filter((m) => m !== null).length;
  const target = createOperationTarget(activeConnection, {
    database,
    schema: driver === "postgresql" ? schema : null,
    table,
  });

  async function loadCsvPreview(targetPath: string, withHeader: boolean) {
    const reqGen = ++previewReqGenRef.current;
    // 立即作废旧预览与旧映射，避免加载中或失败时沿用过期列映射执行导入
    setPreview(null);
    setMapping([]);
    setResult(null);
    setError(null);
    setLoadingPreview(true);
    try {
      const data = await dbApi.csvImportPreview(targetPath, withHeader, 100);
      if (reqGen !== previewReqGenRef.current) return;
      setPreview(data);
      setMapping(computeDefaultMapping(data, withHeader));
    } catch (e) {
      if (reqGen !== previewReqGenRef.current) return;
      setError(translateError(e));
      setPreview(null);
      setMapping([]);
    } finally {
      if (reqGen === previewReqGenRef.current) {
        setLoadingPreview(false);
      }
    }
  }

  async function pickFile() {
    const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
    const selected = await openDialog({
      title: "选择 CSV 文件",
      filters: [{ name: "CSV", extensions: ["csv", "txt"] }],
      multiple: false,
    });
    if (typeof selected !== "string") return;
    setPath(selected);
    await loadCsvPreview(selected, hasHeader);
  }

  async function reloadPreview(nextHasHeader: boolean) {
    setHasHeader(nextHasHeader);
    if (!path) return;
    await loadCsvPreview(path, nextHasHeader);
  }

  async function runImport() {
    if (!path || !preview || loadingPreview || mappedCount === 0) return;
    // 在发起导入瞬间锁定目标 tabId（优先取打开弹窗时捕获的原始 tabId）
    const capturedTabId =
      initiatingTabIdRef.current ?? useSessionStore.getState().activeTabId;
    const targetSchema = driver === "postgresql" ? schema : null;

    setImporting(true);
    setError(null);
    try {
      const imported = await dbApi.importCsv(connectionId, {
        database,
        schema: targetSchema,
        table,
        path,
        mapping,
        hasHeader,
        skipErrors,
      });
      setResult(imported);
      onImported();

      // 仅在原始 tab 仍存在且指向同一连接/库/Schema/表时执行唯一一次刷新
      if (capturedTabId) {
        const latest = useSessionStore.getState();
        const originTab = latest.tabs.find((t) => t.id === capturedTabId);
        if (
          originTab?.browse &&
          originTab.browse.connectionId === connectionId &&
          originTab.browse.database === database &&
          originTab.browse.schema === targetSchema &&
          originTab.browse.table === table
        ) {
          void browseRefresh(capturedTabId);
        }
      }
    } catch (e) {
      setError(translateError(e));
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!importing) onOpenChange(next);
      }}
    >
      <DialogContent size="sheet" className="sm:max-w-3xl">
        {/* 固定顶栏 */}
        <div className="shrink-0 space-y-3 border-b border-border bg-sidebar/55 px-5 pt-5 pb-3.5 pr-12">
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
                <FileSpreadsheetIcon className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <DialogTitle>导入 CSV 到 {table}</DialogTitle>
                <DialogDescription>
                  无引号 NULL 解析为 SQL NULL，双引号空串 &quot;&quot; 解析为空字符串，数值按文本交由目标库转换。
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <ConnectionIdentityBadge
            target={target}
            variant="sheet"
            className="w-full"
          />
        </div>

        {/* 独立滚动正文 */}
        <DialogBody className="space-y-3.5 text-sm">
          {/* 文件选择条 */}
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-border bg-card p-3 shadow-2xs">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={importing}
              onClick={() => void pickFile()}
            >
              <FolderOpenIcon data-icon="inline-start" strokeWidth={1.75} />
              选择文件…
            </Button>
            {path ? (
              <span
                title={path}
                className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
              >
                {path}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">
                支持 UTF-8 编码的 .csv / .txt 文件
              </span>
            )}
            {preview && (
              <Badge variant="info" size="xs" className="shrink-0 tabular-nums">
                共 {preview.totalRows} 行数据
              </Badge>
            )}
          </div>

          {path && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={hasHeader}
                  disabled={importing}
                  onChange={(e) => void reloadPreview(e.target.checked)}
                  className="size-3.5 accent-primary"
                />
                <span>
                  首行是表头
                  {preview ? `（${preview.totalRows} 行数据待导入）` : ""}
                </span>
              </label>
              {preview && (
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  已映射 {mappedCount} / {preview.headers.length} 列
                </span>
              )}
            </div>
          )}

          {loadingPreview && (
            <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-4 text-xs text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" />
              <span>正在解析 CSV 预览与列映射…</span>
            </div>
          )}

          {preview && !loadingPreview && (
            <>
              {/* 限高 + 吸顶表头列映射表（防止宽表撑破视口） */}
              <div className="max-h-[42vh] overflow-auto rounded-xl border border-border bg-card shadow-2xs">
                <table className="w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-sidebar/95 backdrop-blur-xs">
                    <tr className="border-b border-border text-left text-muted-foreground">
                      <th className="px-3 py-2 font-medium">CSV 列</th>
                      <th className="px-3 py-2 font-medium">首行示例值</th>
                      <th className="px-3 py-2 font-medium">导入到目标表列</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/75">
                    {preview.headers.map((header, index) => (
                      <tr
                        key={index}
                        className="transition-colors hover:bg-accent/40"
                      >
                        <td className="px-3 py-2 font-medium text-foreground">
                          {hasHeader ? header : `第 ${index + 1} 列`}
                        </td>
                        <td className="max-w-52 truncate px-3 py-2 font-mono text-muted-foreground">
                          {preview.rows[0]?.[index] !== undefined &&
                          preview.rows[0]?.[index] !== null ? (
                            preview.rows[0][index] === "" ? (
                              <span className="rounded bg-muted px-1 py-0.5 text-[10px]">
                                EMPTY
                              </span>
                            ) : (
                              preview.rows[0][index]
                            )
                          ) : (
                            <span className="rounded bg-muted px-1 py-0.5 text-[10px] italic">
                              NULL
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-1.5">
                          <NativeSelect
                            sizeVariant="sm"
                            wrapperClassName="w-full min-w-44"
                            disabled={importing}
                            value={mapping[index] ?? ""}
                            onChange={(e) =>
                              setMapping((items) =>
                                items.map((item, i) =>
                                  i === index
                                    ? e.target.value || null
                                    : item,
                                ),
                              )
                            }
                          >
                            <option value="">（跳过该列）</option>
                            {tableColumns.map((column) => (
                              <option key={column.name} value={column.name}>
                                {column.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 真实批次失败语义说明与错误策略 */}
              <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs">
                <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={skipErrors}
                    disabled={importing}
                    onChange={(e) => setSkipErrors(e.target.checked)}
                    className="size-3.5 accent-primary"
                  />
                  <span>跳过失败行继续导入</span>
                </label>
                <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  <InfoIcon
                    className="mt-0.5 size-3.5 shrink-0"
                    strokeWidth={1.75}
                  />
                  <span>
                    默认按批次事务写入：当前批次遇错会立即停止并回滚该批（此前已提交批次不会自动撤销）；开启跳过失败行后将逐行容错并汇总前 20 条失败数据行号。
                  </span>
                </p>
              </div>
            </>
          )}

          {result && (
            <div
              className={
                result.failedRows.length > 0
                  ? "flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-foreground tabular-nums"
                  : "flex items-start gap-2 rounded-xl border border-success/25 bg-success-subtle px-3.5 py-2.5 text-xs text-success-foreground tabular-nums"
              }
            >
              <CheckCircle2Icon
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>
                导入完成：成功 {result.inserted} 行
                {result.failedRows.length > 0 &&
                  `，失败 ${result.failedRows.length} 行（数据行号：${result.failedRows.slice(0, 20).join("、")}${result.failedRows.length > 20 ? "…" : ""}）`}
              </span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-danger-subtle px-3.5 py-2.5 text-xs text-danger-foreground">
              <AlertCircleIcon
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>{error}</span>
            </div>
          )}
        </DialogBody>

        {/* 固定底栏 */}
        <DialogFooter className="mx-0 mb-0">
          {preview && (
            <span className="mr-auto text-xs text-muted-foreground tabular-nums">
              已映射 {mappedCount} 列 · 共 {preview.totalRows} 行
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={importing}
          >
            关闭
          </Button>
          <Button
            type="button"
            onClick={() => void runImport()}
            disabled={!preview || loadingPreview || mappedCount === 0 || importing}
          >
            {importing ? (
              <Loader2Icon data-icon="inline-start" className="animate-spin" />
            ) : (
              <UploadIcon data-icon="inline-start" strokeWidth={1.75} />
            )}
            {importing ? "导入中…" : `导入 ${preview?.totalRows ?? 0} 行`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
