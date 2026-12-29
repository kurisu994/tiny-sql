"use client";

import {
  AlertCircleIcon,
  Clock3Icon,
  DatabaseIcon,
  Loader2Icon,
  SparklesIcon,
  TerminalSquareIcon,
  XIcon,
} from "lucide-react";

import { AiInlineBar } from "@/components/ai-inline-bar";
import { BrowseView } from "@/components/browse-view";
import { ResultTable } from "@/components/result-table";
import { formatOperationPath } from "@/components/shared/operation-target";
import { SqlCodeEditor } from "@/components/sql-code-editor";
import { Button } from "@/components/ui/button";
import { ExplainPanel } from "@/components/workbench/explain-panel";
import { MultiResultView } from "@/components/workbench/multi-result-view";
import { QueryActionBar } from "@/components/workbench/query-action-bar";
import { extractTargetTableFromSql } from "@/lib/grid-copy";
import type { AiAssistMode, AiTableSchema } from "@/lib/api/ai";
import type { ExplainNode } from "@/lib/explain";
import { formatQueryDurationMs } from "@/lib/session-ux-helpers";
import type {
  ColumnMeta,
  ExportFormat,
  StoredConnection,
  TableMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { QueryTab } from "@/stores/session-store";
import {
  applyEditorHeight,
  clampEditorHeight,
  DEFAULT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings-store";

export interface WorkbenchStatusNotice {
  text: string;
  tone: "info" | "success" | "warning" | "error";
}

/** 底部状态栏展示的 SQL Dump 流式导入实时进度 */
export interface DumpImportProgressState {
  queryId: string;
  executed: number;
  bytesRead: number;
  totalBytes: number;
  /** 0~100 百分比；总字节未知时为 null */
  percent: number | null;
}

export interface QueryPaneProps {
  connection: StoredConnection;
  connected: boolean;
  readOnly: boolean;
  selectedDb: string | null;
  selectedSchema: string | null;
  sqlNamespaces: string[];
  tables: TableMeta[];
  columnsByTable: Record<string, ColumnMeta[]>;
  activeTab: QueryTab | null;
  aiEnabled: boolean;
  aiOpen: boolean;
  aiMode: AiAssistMode;
  aiTables: AiTableSchema[];
  explainTree: ExplainNode[] | null;
  explainTruncated: boolean;
  explainSummary: string | null;
  formatting: boolean;
  exporting: boolean;
  /** SQL dump 流式导入实时进度（非空时在底部状态栏展示进度与取消按钮） */
  dumpImportProgress?: DumpImportProgressState | null;
  onCancelImportDump?: () => void;
  statusNotice: WorkbenchStatusNotice | null;
  onDismissNotice: () => void;
  onSqlChange: (sql: string) => void;
  onSelectionChange: (selection: { cursor: number; from: number; to: number }) => void;
  onRunCurrent: () => void;
  onRunAll: () => void;
  onCancel: () => void;
  onFormat: () => void;
  onExplain: (analyze: boolean) => void;
  onCloseExplain: () => void;
  onOpenAi: (mode: AiAssistMode) => void;
  onToggleAi: () => void;
  onAiModeChange: (mode: AiAssistMode) => void;
  onCloseAi: () => void;
  onBeginTransaction: () => void;
  onCommitTransaction: () => void;
  onRollbackTransaction: () => void;
  onExport: (format: ExportFormat) => void;
}

/**
 * 查询与结果主面板（Apple HIG §3.3.3）：
 * - Edge-to-Edge 无框 SQL 编辑器 + 键盘可达拖拽调高条 + 三组渐进动作栏；
 * - 统一承接结果表格、多结果集、表数据浏览与 EXPLAIN 树；
 * - 底部常驻 24px 状态栏就近承接当前目标与操作反馈，消除跳高与跨栏报错。
 */
export function QueryPane({
  connection,
  connected,
  readOnly,
  selectedDb,
  selectedSchema,
  sqlNamespaces,
  tables,
  columnsByTable,
  activeTab,
  aiEnabled,
  aiOpen,
  aiMode,
  aiTables,
  explainTree,
  explainTruncated,
  explainSummary,
  formatting,
  exporting,
  dumpImportProgress = null,
  onCancelImportDump,
  statusNotice,
  onDismissNotice,
  onSqlChange,
  onSelectionChange,
  onRunCurrent,
  onRunAll,
  onCancel,
  onFormat,
  onExplain,
  onCloseExplain,
  onOpenAi,
  onToggleAi,
  onAiModeChange,
  onCloseAi,
  onBeginTransaction,
  onCommitTransaction,
  onRollbackTransaction,
  onExport,
}: QueryPaneProps) {
  const isBrowseTab = Boolean(activeTab?.browse);

  const boundDatabase = activeTab?.browse?.database ?? selectedDb;
  const boundSchema =
    connection.driver === "postgresql"
      ? (activeTab?.browse?.schema ?? selectedSchema)
      : null;
  const boundTable = activeTab?.browse?.table ?? activeTab?.selectedTable ?? null;
  const boundPath = formatOperationPath({
    database: boundDatabase,
    schema: boundSchema,
    table: boundTable,
  });

  // 为自由查询标签构造紧凑的行数与执行耗时摘要（启用 tabular-nums）
  const queryMetricsText = (() => {
    if (!activeTab || activeTab.browse) return null;
    const durationText =
      activeTab.lastExecutionMs != null
        ? formatQueryDurationMs(activeTab.lastExecutionMs)
        : null;
    if (activeTab.multiResults && activeTab.multiResults.length > 0) {
      const countText = `共 ${activeTab.multiResults.length} 条`;
      return durationText ? `${countText} · ${durationText}` : countText;
    }
    if (activeTab.rowSet) {
      const rowText = `${activeTab.rowSet.rows.length}${activeTab.rowSet.truncated ? "+" : ""} 行`;
      return durationText ? `${rowText} · ${durationText}` : rowText;
    }
    return null;
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* SQL 编辑器区（表浏览 Tab 隐藏） */}
      {!isBrowseTab && (
        <div className="shrink-0 border-b border-border bg-background">
          {activeTab && (
            <>
              <SqlCodeEditor
                borderless
                value={activeTab.sqlText}
                onChange={onSqlChange}
                onRun={onRunCurrent}
                onSelectionChange={onSelectionChange}
                onOpenAiAssist={
                  aiEnabled ? () => onOpenAi("generate") : undefined
                }
                disabled={!connected || activeTab.queryRunning}
                queryErrorMsg={activeTab.queryErrorMsg}
                driver={connection.driver}
                namespaces={sqlNamespaces}
                selectedNamespace={
                  connection.driver === "postgresql"
                    ? selectedSchema
                    : selectedDb
                }
                tables={tables}
                columnsByTable={columnsByTable}
              />
              <SqlEditorResizeHandle />
            </>
          )}

          <QueryActionBar
            connected={connected}
            readOnly={readOnly}
            aiEnabled={aiEnabled}
            aiOpen={aiOpen}
            activeTab={activeTab}
            formatting={formatting}
            exporting={exporting}
            onRunCurrent={onRunCurrent}
            onRunAll={onRunAll}
            onCancel={onCancel}
            onFormat={onFormat}
            onExplain={onExplain}
            onToggleAi={onToggleAi}
            onBeginTransaction={onBeginTransaction}
            onCommitTransaction={onCommitTransaction}
            onRollbackTransaction={onRollbackTransaction}
            onExport={onExport}
          />

          {/* 内联 SQL 执行错误条 */}
          {activeTab?.queryErrorMsg && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 border-t border-danger/20 bg-danger-subtle px-3 py-1.5 text-xs text-danger-foreground"
            >
              <AlertCircleIcon
                className="size-3.5 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 break-words">
                {activeTab.queryErrorMsg}
              </span>
              {aiEnabled && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenAi("diagnose")}
                  className="shrink-0 border-primary/35 bg-background/85 text-primary hover:bg-background dark:text-primary-accent"
                >
                  <SparklesIcon className="size-3" strokeWidth={1.75} />
                  AI 诊断修复
                </Button>
              )}
            </div>
          )}

          {/* BYOK AI 内联指令舱 */}
          {aiEnabled && (
            <AiInlineBar
              open={aiOpen}
              mode={aiMode}
              tabId={activeTab?.id}
              driver={connection.driver}
              currentSql={activeTab?.sqlText ?? ""}
              errorMessage={activeTab?.queryErrorMsg ?? null}
              explainSummary={explainSummary}
              tables={aiTables}
              onModeChange={onAiModeChange}
              onApplySql={onSqlChange}
              onClose={onCloseAi}
            />
          )}
        </div>
      )}

      {/* 结果展示区 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {activeTab?.multiResults ? (
          <MultiResultView
            tab={activeTab}
            connectionId={connection.id}
            driver={connection.driver}
            database={boundDatabase}
            schema={boundSchema}
          />
        ) : activeTab?.browse ? (
          <BrowseView
            key={activeTab.id}
            tab={activeTab}
            connectionId={connection.id}
          />
        ) : (
          <>
            {explainTree && (
              <ExplainPanel
                nodes={explainTree}
                truncated={explainTruncated}
                aiEnabled={aiEnabled}
                onOpenAiOptimize={() => onOpenAi("optimize")}
                onClose={onCloseExplain}
              />
            )}

            {activeTab?.loadingData ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2Icon
                  className="size-4 animate-spin text-primary-accent"
                  strokeWidth={1.75}
                />
                <span>加载中…</span>
              </div>
            ) : activeTab?.rowSet ? (
              <div className="min-h-0 flex-1 overflow-hidden">
                <ResultTable
                  rowSet={activeTab.rowSet}
                  connectionId={connection.id}
                  truncated={activeTab.rowSet.truncated}
                  showChartToggle={true}
                  driver={connection.driver}
                  database={boundDatabase}
                  schema={boundSchema}
                  tableName={
                    boundTable ?? extractTargetTableFromSql(activeTab.sqlText)
                  }
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
                <TerminalSquareIcon
                  className="size-6 opacity-35"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span>
                  {activeTab?.selectedTable
                    ? "暂无结果"
                    : "选择左侧表浏览数据，或直接编写并执行 SQL。"}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {/* 常驻 24px 底部状态栏：左展示实际会话目标，右就近承接导入进度、查询耗时摘要与操作反馈 */}
      <footer className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border bg-sidebar/70 px-3 text-[11px] text-muted-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <DatabaseIcon
            className="size-3 shrink-0 opacity-70"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate font-mono">
            {boundTable
              ? `当前表：${boundPath}`
              : boundPath
                ? `当前上下文：${boundPath}`
                : "未选择数据库"}
          </span>
        </div>

        <div className="flex min-w-0 shrink-0 items-center gap-2.5">
          {dumpImportProgress ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 text-primary-accent"
            >
              <Loader2Icon
                className="size-3 shrink-0 animate-spin"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span className="truncate font-mono tabular-nums">
                正在导入 SQL：已执行 {dumpImportProgress.executed} 条
                {dumpImportProgress.percent !== null
                  ? ` · ${dumpImportProgress.percent}%`
                  : ""}
              </span>
              {onCancelImportDump && (
                <button
                  type="button"
                  onClick={onCancelImportDump}
                  className="inline-flex h-4 shrink-0 items-center rounded border border-border bg-background/80 px-1.5 text-[10px] font-medium text-foreground transition-colors hover:bg-danger-subtle hover:text-danger-foreground"
                >
                  取消导入
                </button>
              )}
            </div>
          ) : (
            queryMetricsText && (
              <span
                data-slot="query-metrics"
                className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                <Clock3Icon
                  className="size-3 shrink-0 opacity-70"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{queryMetricsText}</span>
              </span>
            )
          )}

          {statusNotice && (
            <div
              role={statusNotice.tone === "error" ? "alert" : "status"}
              aria-live={statusNotice.tone === "error" ? "assertive" : "polite"}
              className={cn(
                "flex min-w-0 max-w-96 items-center gap-1.5 truncate",
                statusNotice.tone === "error" && "text-danger-foreground",
                statusNotice.tone === "warning" && "text-warning-foreground",
                statusNotice.tone === "success" && "text-success-foreground",
              )}
            >
              <span className="truncate">{statusNotice.text}</span>
              <button
                type="button"
                onClick={onDismissNotice}
                aria-label="关闭状态提示"
                className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-2.5" strokeWidth={2} />
              </button>
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}

/** SQL 编辑器底边拖拽调高条：持久化高度，支持键盘上下键微调与双击复位。 */
function SqlEditorResizeHandle() {
  const editorHeight = useSettingsStore((s) => s.editorHeight);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label="拖拽调整 SQL 编辑器高度"
      aria-valuenow={editorHeight}
      title="拖拽调整高度，双击恢复默认"
      onMouseDown={(event) => {
        event.preventDefault();
        const startY = event.clientY;
        const start = useSettingsStore.getState().editorHeight;
        const move = (e: MouseEvent) => {
          applyEditorHeight(clampEditorHeight(start + e.clientY - startY));
        };
        const up = (e: MouseEvent) => {
          window.removeEventListener("mousemove", move);
          window.removeEventListener("mouseup", up);
          useSettingsStore.getState().update({
            editorHeight: clampEditorHeight(start + e.clientY - startY),
          });
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      }}
      onDoubleClick={() => {
        useSettingsStore.getState().update({
          editorHeight: DEFAULT_SETTINGS.editorHeight,
        });
      }}
      onKeyDown={(e) => {
        const current = useSettingsStore.getState().editorHeight;
        if (e.key === "ArrowUp") {
          e.preventDefault();
          useSettingsStore.getState().update({
            editorHeight: clampEditorHeight(current - 20),
          });
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          useSettingsStore.getState().update({
            editorHeight: clampEditorHeight(current + 20),
          });
        }
      }}
      className="group relative z-10 -my-1 flex h-2 cursor-row-resize items-center justify-center bg-transparent outline-none"
    >
      <span className="h-0.5 w-10 rounded-full bg-transparent transition-colors group-hover:bg-primary-accent/70 group-focus-visible:bg-primary-accent" />
    </div>
  );
}
