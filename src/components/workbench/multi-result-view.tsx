"use client";

import { useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  SkipForwardIcon,
  XCircleIcon,
} from "lucide-react";

import { ResultTable } from "@/components/result-table";
import { Badge } from "@/components/ui/badge";
import { extractTargetTableFromSql } from "@/lib/grid-copy";
import { translateError, type DriverKind } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useSessionStore, type QueryTab } from "@/stores/session-store";

export interface MultiResultViewProps {
  tab: QueryTab;
  connectionId: string;
  driver?: DriverKind;
  database?: string | null;
  schema?: string | null;
}

/**
 * 多语句脚本的执行结果视图（Apple HIG §3.3.4 / FR-243）：
 * - 使用 Lucide 状态图标与清晰 Tooltip 替代裸符号；
 * - 底部展示当前结果集对应的子 SQL 并支持一键复制。
 */
export function MultiResultView({
  tab,
  connectionId,
  driver = "mysql",
  database = null,
  schema = null,
}: MultiResultViewProps) {
  const setActiveResultIndex = useSessionStore((s) => s.setActiveResultIndex);
  const [copied, setCopied] = useState(false);

  const results = tab.multiResults ?? [];
  if (results.length === 0) return null;

  const activeIndex = Math.min(tab.activeResultIndex, results.length - 1);
  const current = results[activeIndex];

  async function handleCopySql() {
    try {
      await navigator.clipboard?.writeText(current.sql);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* 结果集切换条 */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-sidebar/45 px-2 py-1">
        {results.map((result, index) => {
          const active = index === activeIndex;
          const status = result.outcome.status;
          const statusTitle =
            status === "ok"
              ? "执行成功"
              : status === "error"
                ? "执行失败"
                : "已跳过";
          return (
            <button
              key={index}
              type="button"
              onClick={() => setActiveResultIndex(tab.id, index)}
              title={`结果 ${index + 1}：${statusTitle}`}
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs transition-colors",
                active
                  ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/80 dark:bg-card"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {status === "ok" && (
                <CheckCircle2Icon
                  className="size-3 text-success"
                  strokeWidth={2}
                  aria-label="成功"
                />
              )}
              {status === "error" && (
                <XCircleIcon
                  className="size-3 text-danger"
                  strokeWidth={2}
                  aria-label="失败"
                />
              )}
              {status === "skipped" && (
                <SkipForwardIcon
                  className="size-3 text-muted-foreground"
                  strokeWidth={2}
                  aria-label="已跳过"
                />
              )}
              <span className="tabular-nums">结果 {index + 1}</span>
            </button>
          );
        })}

        <Badge variant="muted" size="xs" className="ml-auto tabular-nums">
          共 {results.length} 条语句
        </Badge>
      </div>

      {/* 当前结果主体 */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {current.outcome.status === "ok" ? (
          <ResultTable
            rowSet={current.outcome.rowSet}
            connectionId={connectionId}
            truncated={current.outcome.rowSet.truncated}
            showChartToggle={true}
            driver={driver}
            database={database}
            schema={schema}
            tableName={extractTargetTableFromSql(current.sql)}
          />
        ) : current.outcome.status === "error" ? (
          <div className="p-4">
            <div className="inline-flex max-w-2xl items-start gap-2 rounded-xl border border-danger/25 bg-danger-subtle px-3 py-2.5 text-xs text-danger-foreground">
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
              <span>
                {translateError({
                  key: current.outcome.key,
                  line: current.outcome.line,
                })}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
            已跳过（前序语句失败或被取消）
          </div>
        )}
      </div>

      {/* 子 SQL 预览与一键复制 */}
      <div className="flex shrink-0 items-center gap-2 border-t border-border bg-sidebar/40 px-3 py-1">
        <span
          className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
          title={current.sql}
        >
          {current.sql}
        </span>
        <button
          type="button"
          onClick={() => void handleCopySql()}
          aria-label="复制当前语句 SQL"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {copied ? (
            <>
              <CheckIcon className="size-3 text-success" strokeWidth={2} />
              已复制
            </>
          ) : (
            <>
              <CopyIcon className="size-3" strokeWidth={1.75} />
              复制 SQL
            </>
          )}
        </button>
      </div>
    </div>
  );
}
