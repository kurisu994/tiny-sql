"use client";

import { useState } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  LockIcon,
  PlayIcon,
} from "lucide-react";

import { validateWriteTargetAfterConfirm } from "@/components/compare/compare-types";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { isReadOnly } from "@/lib/connection-meta";
import type { SchemaDiffResult } from "@/lib/schema-diff";
import {
  buildSyncStatements,
  joinSyncSql,
  type SyncDirection,
} from "@/lib/schema-sync";
import { dbApi, sqlFileApi, translateError, type StoredConnection } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";

export interface SchemaSyncPreviewProps {
  diff: SchemaDiffResult;
  direction: SyncDirection;
  leftConnection: StoredConnection | null;
  rightConnection: StoredConnection | null;
  /** 生成该份 diff 快照时目标连接对应的运行时 sessionId（用于确认后重验） */
  expectedTargetSessionId: string;
  /** 生成该份 diff 快照时的对比代次 */
  expectedGen: number;
  /** 读取当前最新对比代次 */
  getCurrentGen: () => number;
  /** 目标连接当前是否仍处于同一已打开会话 */
  targetSessionOpen: boolean;
  executing: boolean;
  onDirectionChange: (direction: SyncDirection) => void;
  onExecutingChange: (running: boolean) => void;
  onError: (message: string | null) => void;
  onSuccessAfterExecute: () => Promise<void>;
}

/**
 * 可折叠结构同步 SQL 抽屉（Apple HIG §5.2）：
 * - 默认收起为紧凑状态条，释放中间 Diff 检视空间；
 * - 无论向左还是向右同步，均基于真实目标连接校验应用只读保护（P0-02）；
 * - 危险 DDL（DROP TABLE / DROP INDEX / DROP CONSTRAINT 等）以左侧红线显著标示。
 */
export function SchemaSyncPreview({
  diff,
  direction,
  leftConnection,
  rightConnection,
  expectedTargetSessionId,
  expectedGen,
  getCurrentGen,
  targetSessionOpen,
  executing,
  onDirectionChange,
  onExecutingChange,
  onError,
  onSuccessAfterExecute,
}: SchemaSyncPreviewProps) {
  const confirm = useConfirmStore((s) => s.confirm);
  const [expanded, setExpanded] = useState(false);

  const sync = buildSyncStatements(diff, direction);
  const targetSnap = direction === "toRight" ? diff.right : diff.left;
  const targetConnection = direction === "toRight" ? rightConnection : leftConnection;
  const targetReadOnly = isReadOnly(targetConnection);
  const dangerCount = sync.statements.filter((item) => item.dangerous).length;
  const hasStatements = !sync.error && sync.statements.length > 0;

  async function saveScript() {
    if (!hasStatements) return;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "保存同步 SQL",
      defaultPath: "schema-sync.sql",
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (typeof path !== "string") return;
    await sqlFileApi.write(path, joinSyncSql(sync.statements));
  }

  async function executeScript() {
    if (!hasStatements || diff.crossDriver || targetReadOnly || !targetSessionOpen) return;
    const sql = joinSyncSql(sync.statements);
    const targetIdentity = targetConnection
      ? createOperationTarget(targetConnection, {
          database: targetSnap.database,
          schema: targetSnap.schema,
        })
      : {
          connectionId: targetSnap.connectionId,
          connectionName: targetSnap.connectionName,
          driver: targetSnap.driver,
          database: targetSnap.database,
          schema: targetSnap.schema,
        };

    const ok = await confirm({
      title: "在目标连接执行结构同步脚本",
      message: `将在目标库顺序执行 ${sync.statements.length} 条 DDL 语句${dangerCount > 0 ? `（含 ${dangerCount} 条破坏性语句）` : ""}。\nDDL 中途失败通常无法整体回滚，请仔细审阅下方 SQL。`,
      sql,
      target: targetIdentity,
      confirmText: dangerCount > 0 ? "仍要执行同步" : "执行同步",
      danger: dangerCount > 0,
    });
    if (!ok) return;

    // P0-02：确认返回后重读最新会话、sessionId、只读态与对比代次，防止弹窗停留期间目标漂移
    const abortReason = validateWriteTargetAfterConfirm({
      targetConnectionId: targetSnap.connectionId,
      expectedSessionId: expectedTargetSessionId,
      expectedGen,
      currentGen: getCurrentGen(),
      openSessions: useSessionStore.getState().openSessions,
      storedConnections: useConnectionStore.getState().connections,
    });
    if (abortReason) {
      onError(abortReason);
      return;
    }

    onExecutingChange(true);
    onError(null);
    let partialFailure: string | null = null;
    try {
      const result = await dbApi.queryMany(targetSnap.connectionId, sql, {
        allowWrite: true,
        database: targetSnap.database,
        schema: targetSnap.schema,
      });
      const failed = result.statements.findIndex((item) => item.outcome.status === "error");
      if (failed >= 0) {
        const item = result.statements[failed];
        const reason =
          item.outcome.status === "error"
            ? translateError(item.outcome)
            : translateError("error.driver.query_failed");
        partialFailure = `第 ${failed + 1} 条已失败：${reason}（此前语句可能已生效）`;
      }
      await onSuccessAfterExecute();
      if (partialFailure) {
        // 重新拉取结构对比后会清空旧错误，这里把部分失败详情重新贴回，确保用户能看到失败序号
        onError(partialFailure);
      }
    } catch (e) {
      onError(translateError(e));
    } finally {
      onExecutingChange(false);
    }
  }

  return (
    <div className="shrink-0 overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
      <div className="flex flex-wrap items-center gap-2 bg-sidebar/60 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground hover:text-primary-accent"
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
          ) : (
            <ChevronUpIcon className="size-3.5" strokeWidth={1.75} />
          )}
          <span>结构同步脚本</span>
        </button>

        <Badge variant="muted" size="xs" className="tabular-nums">
          {sync.error ? "不可生成" : `${sync.statements.length} 条语句`}
        </Badge>

        {dangerCount > 0 && (
          <Badge variant="danger" size="xs" className="tabular-nums">
            <AlertTriangleIcon className="size-2.5" strokeWidth={2} />
            {dangerCount} 条高危 DDL
          </Badge>
        )}

        {targetReadOnly && (
          <Badge variant="warning" size="xs">
            <LockIcon className="size-2.5" strokeWidth={2} />
            目标为应用只读
          </Badge>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <NativeSelect
            sizeVariant="sm"
            aria-label="结构同步方向"
            disabled={executing}
            value={direction}
            onChange={(e) => onDirectionChange(e.target.value as SyncDirection)}
          >
            <option value="toRight">把右侧改成与左侧一致</option>
            <option value="toLeft">把左侧改成与右侧一致</option>
          </NativeSelect>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!hasStatements || executing}
            onClick={() => void saveScript()}
          >
            <DownloadIcon className="size-3.5" strokeWidth={1.75} />
            保存 SQL
          </Button>

          <Button
            type="button"
            size="sm"
            variant={dangerCount > 0 ? "destructive" : "default"}
            disabled={
              !hasStatements ||
              diff.crossDriver ||
              targetReadOnly ||
              !targetSessionOpen ||
              executing
            }
            onClick={() => void executeScript()}
          >
            <PlayIcon className="size-3.5" strokeWidth={1.75} />
            {executing ? "执行中…" : "预览并执行"}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="max-h-48 overflow-y-auto border-t border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed">
          {sync.error ? (
            <p className="text-warning-foreground">{sync.error}</p>
          ) : sync.statements.length === 0 ? (
            <p className="text-muted-foreground">-- 没有可同步的结构变更</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {sync.statements.map((stmt, idx) => (
                <pre
                  key={`${idx}-${stmt.sql.slice(0, 32)}`}
                  className={cn(
                    "overflow-x-auto rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-words",
                    stmt.dangerous
                      ? "border-l-2 border-destructive bg-danger-subtle/40 text-foreground"
                      : "bg-muted/50 text-foreground",
                  )}
                >
                  {stmt.sql}
                </pre>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
