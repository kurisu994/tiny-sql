"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CopyIcon,
  InfoIcon,
} from "lucide-react";

import { SqlPreviewTray } from "@/components/ddl/sql-preview-tray";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  buildCloneTableSql,
  cloneConfirmToken,
  isSafeTableName,
} from "@/lib/clone-table";
import { isReadOnly } from "@/lib/connection-meta";
import { dbApi, translateError, type StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/** CloneTableDialog 公开属性契约 */
export interface CloneTableDialogProps {
  open: boolean;
  connection: StoredConnection;
  database: string;
  schema: string | null;
  sourceTable: string;
  onOpenChange: (open: boolean) => void;
}

/**
 * 同库复制为新表（Apple macOS Sheet 风格，FR-272）：
 * - 顶部呈现 `源表 → 新表` 流向与当前连接身份徽章；
 * - 标准垂直对齐表单 + Switch 控制追加拷贝数据 + 目标令牌实时匹配校验；
 * - 建表成功但后续数据拷贝失败时，明确反馈部分成功态并刷新元数据。
 */
export function CloneTableDialog({
  open,
  connection,
  database,
  schema,
  sourceTable,
  onOpenChange,
}: CloneTableDialogProps) {
  const confirm = useConfirmStore((s) => s.confirm);
  const refreshMetadata = useSessionStore((s) => s.refreshMetadata);
  const [destTable, setDestTable] = useState(`${sourceTable}_copy`);
  const [copyData, setCopyData] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState("");
  const [sql, setSql] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialSuccess, setPartialSuccess] = useState<string | null>(null);

  const expected = cloneConfirmToken(database, destTable);
  const readOnly = isReadOnly(connection);
  const tokenMatched = Boolean(expected) && confirmTarget.trim() === expected;

  const operationTarget = useMemo(
    () =>
      createOperationTarget(connection, {
        database,
        schema: connection.driver === "postgresql" ? schema : null,
        table: destTable.trim() || sourceTable,
      }),
    [connection, database, schema, destTable, sourceTable],
  );

  useEffect(() => {
    if (!open) return;
    setDestTable(`${sourceTable}_copy`);
    setConfirmTarget("");
    setCopyData(false);
    setError(null);
    setPartialSuccess(null);
    setRunning(false);
  }, [open, sourceTable]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // 目标参数变化时立即清空旧预览，杜绝在途异步请求未返回前误提交旧表 SQL
    setSql(null);
    setNote("");
    setError(null);
    if (!isSafeTableName(destTable) || destTable === sourceTable) {
      setLoadingPreview(false);
      return;
    }
    setLoadingPreview(true);
    void (async () => {
      try {
        const [columns, constraints, indexes] = await Promise.all([
          dbApi.listColumns(connection.id, database, schema, sourceTable),
          dbApi.listConstraints(connection.id, database, schema, sourceTable),
          dbApi.listIndexes(connection.id, database, schema, sourceTable),
        ]);
        if (cancelled) return;
        setSql(
          buildCloneTableSql({
            driver: connection.driver,
            database,
            schema,
            sourceTable,
            destTable,
            columns,
            constraints,
            indexes,
          }),
        );
        setNote(
          connection.driver === "mysql"
            ? "MySQL：CREATE TABLE … LIKE 会复制列与索引，不含数据。"
            : connection.driver === "sqlite"
              ? "SQLite：由元数据重建 DDL（非服务端原文），不含索引与数据。"
              : "PostgreSQL：由元数据重建 DDL（非服务端原文），不含数据。",
        );
        setError(null);
      } catch (e) {
        if (!cancelled) setError(translateError(e));
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, connection, database, schema, sourceTable, destTable]);

  async function run() {
    if (loadingPreview || !sql || !tokenMatched || readOnly || running) return;
    const ok = await confirm({
      title: "复制为新表",
      message: copyData
        ? `将在「${database}」中创建新表「${destTable}」，建表完成后追加拷贝源表「${sourceTable}」的数据。确定执行吗？`
        : `将在「${database}」中创建新表「${destTable}」（仅结构，不含数据）。确定执行吗？`,
      sql,
      target: operationTarget,
      confirmText: copyData ? "创建并拷贝数据" : "创建新表",
      danger: false,
    });
    if (!ok) return;

    setRunning(true);
    setError(null);
    setPartialSuccess(null);
    let tableCreated = false;
    try {
      const result = await dbApi.queryMany(connection.id, sql, {
        allowWrite: true,
        schema,
      });
      const failed = result.statements.find(
        (s) => s.outcome.status === "error",
      );
      if (failed && failed.outcome.status === "error") {
        setError(
          translateError({
            key: failed.outcome.key,
            line: failed.outcome.line,
          }),
        );
        return;
      }
      tableCreated = true;

      if (copyData) {
        await dbApi.copyTableRows({
          source: { id: connection.id, database, schema, table: sourceTable },
          dest: { id: connection.id, database, schema, table: destTable },
          mode: "append",
          confirmTarget: expected,
        });
      }
      await refreshMetadata();
      onOpenChange(false);
    } catch (e) {
      const reason = translateError(e);
      if (tableCreated) {
        // 建表已落库但追加拷贝失败：立即刷新对象树并明示部分成功态
        await refreshMetadata().catch(() => {});
        setPartialSuccess(
          `新表「${destTable}」已创建，但数据拷贝失败：${reason}。对象树已刷新，可在左侧查看新表。`,
        );
      } else {
        setError(reason);
      }
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" showCloseButton={false}>
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CopyIcon
                className="size-4 text-primary-accent"
                strokeWidth={1.75}
              />
              <DialogTitle>复制为新表</DialogTitle>
            </div>
            <ConnectionIdentityBadge
              target={operationTarget}
              variant="sheet"
            />
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 text-xs">
          {/* 源表 -> 新表流向胶囊 */}
          <div className="flex items-center gap-2 rounded-xl border border-border bg-sidebar/55 px-3 py-2 font-mono text-xs">
            <span className="truncate text-muted-foreground" title={sourceTable}>
              {sourceTable}
            </span>
            <ArrowRightIcon
              className="size-3.5 shrink-0 text-primary-accent"
              strokeWidth={1.75}
            />
            <span
              className="truncate font-semibold text-foreground"
              title={destTable || "未填写"}
            >
              {destTable.trim() || "（请输入新表名）"}
            </span>
          </div>

          {/* 新表名输入 */}
          <label className="flex flex-col gap-1.5">
            <span className="font-medium text-foreground">新表名</span>
            <Input
              autoFocus
              sizeVariant="sm"
              value={destTable}
              disabled={running}
              onChange={(e) => setDestTable(e.target.value)}
              spellCheck={false}
              className="font-mono"
            />
          </label>

          {/* 拷贝数据开关行 */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-sidebar/40 px-3 py-2.5">
            <div className="flex flex-col gap-0.5">
              <label
                htmlFor="clone-copy-data-switch"
                className="cursor-pointer text-xs font-medium text-foreground"
              >
                建完后拷贝数据（追加）
              </label>
              <span className="text-[11px] text-muted-foreground">
                建表完成后将源表数据分批追加写入新表
              </span>
            </div>
            <Switch
              id="clone-copy-data-switch"
              size="sm"
              checked={copyData}
              disabled={running}
              onCheckedChange={setCopyData}
            />
          </div>

          {/* 目标令牌手输确认 */}
          <div className="flex flex-col gap-1.5 rounded-xl border border-border bg-sidebar/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                手输目标确认令牌
              </span>
              {tokenMatched ? (
                <Badge variant="success" size="xs">
                  <CheckCircle2Icon className="size-2.5" strokeWidth={2} />
                  已匹配
                </Badge>
              ) : (
                <Badge variant="muted" size="xs">
                  待匹配
                </Badge>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              请输入{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground select-all">
                {expected}
              </code>{" "}
              以确认写入目标
            </p>
            <Input
              sizeVariant="sm"
              value={confirmTarget}
              disabled={running}
              onChange={(e) => setConfirmTarget(e.target.value)}
              placeholder={expected}
              spellCheck={false}
              className="font-mono"
            />
          </div>

          {note && (
            <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/45 px-2.5 py-1.5 text-[11px] text-muted-foreground">
              <InfoIcon
                className="size-3.5 shrink-0 text-primary-accent"
                strokeWidth={1.75}
              />
              <span>{note}</span>
            </div>
          )}

          {/* 同屏可折叠实时 SQL 预览托盘 */}
          <SqlPreviewTray
            sql={sql ?? ""}
            hint={
              loadingPreview
                ? "正在生成建表 SQL 预览…"
                : sql
                  ? null
                  : "表名不合法或与源表相同"
            }
            invalid={!loadingPreview && !sql}
            maxHeightClassName="max-h-36"
          />

          {partialSuccess && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle/60 px-3 py-2 text-xs text-warning-foreground"
            >
              <AlertTriangleIcon
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
              />
              <span>{partialSuccess}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-danger/25 bg-danger-subtle/55 px-3 py-2 text-xs text-danger-foreground"
            >
              <AlertCircleIcon
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
              />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={running}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={loadingPreview || !sql || !tokenMatched || readOnly || running}
            onClick={() => void run()}
          >
            {running ? "执行中…" : loadingPreview ? "生成预览中…" : "预览并创建"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
