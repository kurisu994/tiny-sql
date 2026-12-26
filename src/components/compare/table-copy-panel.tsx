"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CopyIcon,
  LockIcon,
} from "lucide-react";

import {
  validateWriteTargetAfterConfirm,
  type SidePick,
} from "@/components/compare/compare-types";
import {
  CopyExecuteSection,
  CopyModeSection,
  CopyPreviewSection,
} from "@/components/compare/table-copy-sections";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { isReadOnly } from "@/lib/connection-meta";
import { baseTablesOnly } from "@/lib/schema-diff";
import { copyTargetToken, type CopyMode } from "@/lib/table-copy";
import {
  dbApi,
  translateError,
  type CopyPreviewResult,
  type TableMeta,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore, type OpenSessionInfo } from "@/stores/session-store";

export interface TableCopyPanelProps {
  left: SidePick;
  right: SidePick;
  leftSession: OpenSessionInfo | null;
  rightSession: OpenSessionInfo | null;
  initialSourceTable?: string;
  initialDestTable?: string;
  /** 通知外层锁住顶部连接/库选择器（P0-02） */
  onRunningChange?: (running: boolean) => void;
}

/**
 * 独立的「表数据拷贝」四步流程工作台（FR-266 / Apple HIG §5.2）：
 * 1) 源表 / 目标表映射  2) 列映射与行数预览（带代次防过期）
 * 3) 追加 vs 高危先清空再插入模式卡片  4) 手输目标令牌与流式进度执行。
 */
export function TableCopyPanel({
  left,
  right,
  leftSession,
  rightSession,
  initialSourceTable = "",
  initialDestTable = "",
  onRunningChange,
}: TableCopyPanelProps) {
  const confirm = useConfirmStore((s) => s.confirm);
  const storedDestConn = useConnectionStore((s) =>
    s.connections.find((c) => c.id === right.connectionId),
  );
  const destConnection = storedDestConn ?? rightSession?.connection ?? null;
  const destReadOnly = isReadOnly(destConnection);

  const [sourceTables, setSourceTables] = useState<TableMeta[]>([]);
  const [destTables, setDestTables] = useState<TableMeta[]>([]);
  const [sourceTable, setSourceTable] = useState(initialSourceTable);
  const [destTable, setDestTable] = useState(initialDestTable);
  const [mode, setMode] = useState<CopyMode>("append");
  const [confirmTarget, setConfirmTarget] = useState("");
  const [preview, setPreview] = useState<CopyPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [copied, setCopied] = useState(0);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [queryId, setQueryId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const previewGen = useRef(0);

  const leftSchema =
    leftSession?.connection.driver === "postgresql" ? left.schema || "public" : null;
  const rightSchema =
    rightSession?.connection.driver === "postgresql" ? right.schema || "public" : null;

  const scopeReady = Boolean(
    leftSession &&
      rightSession &&
      left.database &&
      right.database &&
      (leftSession.connection.driver !== "postgresql" || left.schema) &&
      (rightSession.connection.driver !== "postgresql" || right.schema),
  );

  // 拉取源侧基表列表
  useEffect(() => {
    if (!leftSession || !left.database) {
      setSourceTables([]);
      return;
    }
    const isPg = leftSession.connection.driver === "postgresql";
    if (isPg && !left.schema) {
      setSourceTables([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listTables(left.connectionId, left.database, isPg ? left.schema : null)
      .then((list) => {
        if (cancelled) return;
        const base = baseTablesOnly(list);
        setSourceTables(base);
        setSourceTable((cur) => (cur && base.some((t) => t.name === cur) ? cur : ""));
      })
      .catch(() => {
        if (!cancelled) setSourceTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [left.connectionId, left.database, left.schema, leftSession]);

  // 拉取目标侧基表列表
  useEffect(() => {
    if (!rightSession || !right.database) {
      setDestTables([]);
      return;
    }
    const isPg = rightSession.connection.driver === "postgresql";
    if (isPg && !right.schema) {
      setDestTables([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listTables(right.connectionId, right.database, isPg ? right.schema : null)
      .then((list) => {
        if (cancelled) return;
        const base = baseTablesOnly(list);
        setDestTables(base);
        setDestTable((cur) => (cur && base.some((t) => t.name === cur) ? cur : ""));
      })
      .catch(() => {
        if (!cancelled) setDestTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [right.connectionId, right.database, right.schema, rightSession]);

  // 目标或目标会话变更时立刻清空手输确认令牌（P0-02）
  useEffect(() => {
    setConfirmTarget("");
    setStatusMessage(null);
  }, [right.connectionId, right.database, right.schema, destTable, rightSession?.sessionId]);

  const sameTable = useMemo(() => {
    if (!sourceTable || !destTable) return false;
    return (
      left.connectionId === right.connectionId &&
      left.database === right.database &&
      (leftSchema ?? "") === (rightSchema ?? "") &&
      sourceTable === destTable
    );
  }, [
    destTable,
    left.connectionId,
    left.database,
    leftSchema,
    right.connectionId,
    right.database,
    rightSchema,
    sourceTable,
  ]);

  // 拉取列映射与行数预览：每次目标变化递增 previewGen，作废所有在途旧请求（P0-02）
  useEffect(() => {
    const token = ++previewGen.current;
    setPreview(null);
    setPreviewError(null);
    if (!scopeReady || !sourceTable || !destTable || sameTable) {
      setLoadingPreview(false);
      return;
    }
    setLoadingPreview(true);
    void dbApi
      .copyPreview({
        source: {
          id: left.connectionId,
          database: left.database,
          schema: leftSchema,
          table: sourceTable,
        },
        dest: {
          id: right.connectionId,
          database: right.database,
          schema: rightSchema,
          table: destTable,
        },
      })
      .then((res) => {
        if (token !== previewGen.current) return;
        setPreview(res);
      })
      .catch((err) => {
        if (token !== previewGen.current) return;
        setPreviewError(translateError(err));
      })
      .finally(() => {
        if (token === previewGen.current) setLoadingPreview(false);
      });
  }, [
    destTable,
    left.connectionId,
    left.database,
    leftSchema,
    leftSession?.sessionId,
    right.connectionId,
    right.database,
    rightSchema,
    rightSession?.sessionId,
    sameTable,
    scopeReady,
    sourceTable,
  ]);

  useEffect(() => {
    if (!queryId) return;
    let unlisten: (() => void) | undefined;
    void listen<{ queryId: string; copied: number }>("copy:progress", (event) => {
      if (event.payload.queryId === queryId) setCopied(event.payload.copied);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [queryId]);

  useEffect(() => {
    onRunningChange?.(running);
    return () => {
      if (running) onRunningChange?.(false);
    };
  }, [onRunningChange, running]);

  const expected =
    right.database && destTable ? copyTargetToken(right.database, destTable) : "";
  const tokenMatched = Boolean(expected && confirmTarget.trim() === expected);

  const destTargetIdentity =
    rightSession && right.database && destTable
      ? createOperationTarget(rightSession.connection, {
          database: right.database,
          schema: rightSchema,
          table: destTable,
        })
      : null;

  async function runCopy() {
    if (destReadOnly) {
      setStatusMessage({ tone: "error", text: "目标连接已设为应用只读，已拒绝拷贝。" });
      return;
    }
    if (!leftSession || !rightSession || !preview || preview.crossDriver || sameTable) return;
    if (preview.mappings.length === 0 || !tokenMatched) return;

    const expectedSourceSessionId = leftSession.sessionId;
    const expectedDestSessionId = rightSession.sessionId;
    const expectedPreviewGen = previewGen.current;
    const frozenSourceId = left.connectionId;
    const frozenDestId = right.connectionId;

    const ok = await confirm({
      title: mode === "replace" ? "清空并重新拷贝表数据" : "追加拷贝表数据",
      message: [
        `源表：${leftSession.connection.name} / ${left.database}${leftSchema ? `.${leftSchema}` : ""}.${sourceTable}`,
        `写入模式：${mode === "replace" ? "先清空再插入（高危）" : "追加写入"} · 映射 ${preview.mappings.length} 列`,
        "提示：分页写入或清空后插入若中途取消或失败，目标表可能已产生部分变更。",
      ].join("\n"),
      sql: mode === "replace" && preview.replaceSql ? preview.replaceSql : undefined,
      target: destTargetIdentity,
      confirmText: mode === "replace" ? "清空并拷贝" : "开始拷贝",
      danger: mode === "replace",
    });
    if (!ok) return;

    // P0-02：确认返回后重读最新会话、sessionId、只读态与预览代次，防止弹窗期间状态漂移
    const latestSessions = useSessionStore.getState().openSessions;
    const abortReason = validateWriteTargetAfterConfirm({
      targetConnectionId: frozenDestId,
      expectedSessionId: expectedDestSessionId,
      expectedGen: expectedPreviewGen,
      currentGen: previewGen.current,
      openSessions: latestSessions,
      storedConnections: useConnectionStore.getState().connections,
    });
    if (abortReason) {
      setStatusMessage({ tone: "error", text: abortReason });
      return;
    }
    const latestSource = latestSessions.find((s) => s.id === frozenSourceId);
    if (!latestSource || latestSource.sessionId !== expectedSourceSessionId) {
      setStatusMessage({
        tone: "error",
        text: "源连接已断开或重连，原预览已失效，请重新确认后再拷贝。",
      });
      return;
    }

    const id = crypto.randomUUID();
    setQueryId(id);
    setRunning(true);
    setCancelling(false);
    setCopied(0);
    setStatusMessage(null);
    try {
      const result = await dbApi.copyTableRows({
        source: {
          id: left.connectionId,
          database: left.database,
          schema: leftSchema,
          table: sourceTable,
        },
        dest: {
          id: right.connectionId,
          database: right.database,
          schema: rightSchema,
          table: destTable,
        },
        mode,
        confirmTarget: confirmTarget.trim(),
        queryId: id,
      });
      setStatusMessage({
        tone: "success",
        text: `已成功拷贝 ${result.copied} 行${result.truncated ? "（已达单次上限）" : ""}`,
      });
      setConfirmTarget("");
    } catch (e) {
      setStatusMessage({ tone: "error", text: translateError(e) });
    } finally {
      setRunning(false);
      setCancelling(false);
      setQueryId(null);
    }
  }

  async function cancelCopy() {
    if (!queryId) return;
    setCancelling(true);
    await dbApi.cancelQuery(queryId).catch(() => undefined);
  }

  if (!scopeReady) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-border bg-card p-8 text-center">
        <div className="flex max-w-sm flex-col items-center gap-2">
          <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <CopyIcon className="size-5" strokeWidth={1.75} />
          </div>
          <p className="text-sm font-medium text-foreground">先选定源与目标库</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            在上方选好源连接、目标连接及其 database（PostgreSQL 需选定 schema）后，即可按列映射批量拷贝表数据。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
      {destReadOnly && (
        <div className="flex items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
          <LockIcon className="size-4 shrink-0" strokeWidth={1.75} />
          <span>目标连接已设为应用只读：可预览列映射与行数，但禁止执行表数据拷贝。</span>
        </div>
      )}

      {/* 第 1 步：源表 → 目标表映射 */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-2xs">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge variant="secondary" size="xs" className="tabular-nums">
              1
            </Badge>
            <h3 className="text-xs font-semibold text-foreground">选择源表与目标表</h3>
          </div>
          {sourceTable &&
            destTables.some((t) => t.name.toLowerCase() === sourceTable.toLowerCase()) &&
            destTable !== sourceTable && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={running}
                onClick={() => {
                  const matched = destTables.find(
                    (t) => t.name.toLowerCase() === sourceTable.toLowerCase(),
                  );
                  if (matched) setDestTable(matched.name);
                }}
              >
                目标匹配同名表
              </Button>
            )}
        </div>

        <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-[1fr_auto_1fr]">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">
              源表（{leftSession?.connection.name} / {left.database}）
            </span>
            <NativeSelect
              sizeVariant="sm"
              wrapperClassName="w-full"
              aria-label="拷贝源表"
              disabled={running}
              value={sourceTable}
              onChange={(e) => {
                const next = e.target.value;
                setSourceTable(next);
                if (!destTable && destTables.some((t) => t.name === next)) {
                  setDestTable(next);
                }
              }}
              className="font-mono"
            >
              <option value="">选择源表</option>
              {sourceTables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </div>

          <ArrowRightIcon
            className="mx-auto hidden size-4 text-muted-foreground md:block"
            strokeWidth={1.75}
            aria-hidden="true"
          />

          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">
              目标表（{rightSession?.connection.name} / {right.database}）
            </span>
            <NativeSelect
              sizeVariant="sm"
              wrapperClassName="w-full"
              aria-label="拷贝目标表"
              disabled={running}
              value={destTable}
              onChange={(e) => setDestTable(e.target.value)}
              className="font-mono"
            >
              <option value="">选择目标表</option>
              {destTables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>

        {sameTable && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-danger-foreground">
            <AlertTriangleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
            源表与目标表指向同一张表，已禁止自我拷贝。
          </p>
        )}
      </section>

      <CopyPreviewSection
        loading={loadingPreview}
        error={previewError}
        preview={preview}
        leftDriver={leftSession?.connection.driver}
        rightDriver={rightSession?.connection.driver}
      />

      <CopyModeSection
        mode={mode}
        disabled={running}
        replaceSql={preview?.replaceSql}
        onChange={setMode}
      />

      <CopyExecuteSection
        destTargetIdentity={destTargetIdentity}
        expected={expected}
        confirmTarget={confirmTarget}
        tokenMatched={tokenMatched}
        destReadOnly={destReadOnly}
        running={running}
        cancelling={cancelling}
        copied={copied}
        mode={mode}
        canRun={
          !destReadOnly &&
          !running &&
          !sameTable &&
          Boolean(preview) &&
          !preview?.crossDriver &&
          (preview?.mappings.length ?? 0) > 0 &&
          tokenMatched
        }
        queryId={queryId}
        statusMessage={statusMessage}
        onConfirmTargetChange={setConfirmTarget}
        onRun={() => void runCopy()}
        onCancel={() => void cancelCopy()}
      />
    </div>
  );
}
