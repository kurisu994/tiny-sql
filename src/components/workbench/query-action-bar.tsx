"use client";

import {
  CheckIcon,
  ChevronDownIcon,
  DownloadIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  GaugeIcon,
  ListVideoIcon,
  Loader2Icon,
  PlayIcon,
  RouteIcon,
  ShieldIcon,
  SparklesIcon,
  SquareIcon,
  Undo2Icon,
  WandSparklesIcon,
} from "lucide-react";

import {
  APP_SHORTCUTS,
  formatShortcut,
} from "@/components/shared/shortcut-manager";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ExportFormat } from "@/lib/tauri-api";
import type { QueryTab } from "@/stores/session-store";

export interface QueryActionBarProps {
  connected: boolean;
  readOnly: boolean;
  aiEnabled: boolean;
  aiOpen: boolean;
  activeTab: QueryTab | null;
  formatting: boolean;
  exporting: boolean;
  onRunCurrent: () => void;
  onRunAll: () => void;
  onCancel: () => void;
  onFormat: () => void;
  onExplain: (analyze: boolean) => void;
  onToggleAi: () => void;
  onBeginTransaction: () => void;
  onCommitTransaction: () => void;
  onRollbackTransaction: () => void;
  onExport: (format: ExportFormat) => void;
}

/**
 * SQL 编辑器三组渐进式动作栏（Apple HIG §3.3.3）：
 * 1. 左主执行组：执行（运行中平滑切换为醒目取消按钮 + 加载指示）与执行全部；
 * 2. 中辅助组：格式化、解释、ANALYZE 与 AI 助手（⌘I）；
 * 3. 右事务与导出组：只读态前端同步禁用开启事务，导出菜单收纳 CSV / Excel。
 */
export function QueryActionBar({
  connected,
  readOnly,
  aiEnabled,
  aiOpen,
  activeTab,
  formatting,
  exporting,
  onRunCurrent,
  onRunAll,
  onCancel,
  onFormat,
  onExplain,
  onToggleAi,
  onBeginTransaction,
  onCommitTransaction,
  onRollbackTransaction,
  onExport,
}: QueryActionBarProps) {
  const running = Boolean(activeTab?.queryRunning);
  const emptySql = !activeTab || activeTab.sqlText.trim().length === 0;
  const runDisabled = !connected || running || emptySql;
  const inTransaction = Boolean(activeTab?.transaction?.inTransaction);
  const exportDisabled =
    !connected || exporting || running || emptySql || Boolean(activeTab?.multiResults);

  const runShortcut = formatShortcut(APP_SHORTCUTS.executeQuery);
  const aiShortcut = formatShortcut(APP_SHORTCUTS.aiAssist);

  return (
    <div className="flex min-h-9.5 flex-wrap items-center gap-1.5 border-t border-border bg-sidebar/55 px-3 py-1.5">
      {/* 组 1：核心执行控制（运行中保持取消按钮常驻可见） */}
      <div className="flex items-center gap-1.5">
        {running ? (
          <>
            <Button
              type="button"
              variant="destructive-subtle"
              size="sm"
              onClick={onCancel}
              title="取消正在执行的 SQL 查询"
            >
              <SquareIcon className="size-3 fill-current" strokeWidth={1.75} />
              取消
            </Button>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2Icon
                className="size-3 animate-spin text-primary-accent"
                strokeWidth={2}
                aria-hidden="true"
              />
              执行中…
            </span>
          </>
        ) : (
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={onRunCurrent}
            disabled={runDisabled}
            title={`执行光标所在语句或选区 (${runShortcut})`}
            className="gap-1.5 px-2.5"
          >
            <PlayIcon
              className="size-3 fill-current stroke-none"
              aria-hidden="true"
            />
            <span>执行</span>
            <kbd className="inline-flex h-4 items-center rounded bg-primary-foreground/15 px-1 font-mono text-[10px] leading-none font-normal text-primary-foreground/90">
              {runShortcut}
            </kbd>
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRunAll}
          disabled={runDisabled}
          title="按顺序执行编辑器中的全部语句"
        >
          <ListVideoIcon className="size-3.5" strokeWidth={1.75} />
          全部
        </Button>
      </div>

      <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

      {/* 组 2：SQL 辅助工具 */}
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onFormat}
          disabled={runDisabled || formatting}
          title="按当前连接方言格式化 SQL"
        >
          <WandSparklesIcon className="size-3.5" strokeWidth={1.75} />
          {formatting ? "格式化…" : "格式化"}
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onExplain(false)}
          disabled={runDisabled}
          title="查看 SQL 执行计划（不执行语句）"
        >
          <RouteIcon className="size-3.5" strokeWidth={1.75} />
          解释
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onExplain(true)}
          disabled={readOnly || runDisabled}
          title={
            readOnly
              ? "应用只读连接已禁用 EXPLAIN ANALYZE"
              : "执行 EXPLAIN ANALYZE（会实际运行语句）"
          }
        >
          <GaugeIcon className="size-3.5" strokeWidth={1.75} />
          ANALYZE
        </Button>

        {aiEnabled && (
          <Button
            type="button"
            variant={aiOpen ? "secondary" : "ghost"}
            size="sm"
            onClick={onToggleAi}
            disabled={!connected || !activeTab}
            title={`AI SQL 副驾驶 (${aiShortcut})`}
            className="text-primary hover:bg-primary-subtle hover:text-primary dark:text-primary-accent"
          >
            <SparklesIcon className="size-3.5" strokeWidth={1.75} />
            AI 助手
          </Button>
        )}
      </div>

      {/* 组 3：事务与导出 */}
      <div className="ml-auto flex items-center gap-1.5">
        {inTransaction ? (
          <div className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2 text-xs">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-violet-500"
            />
            <span className="font-medium text-violet-700 dark:text-violet-300">
              事务进行中
            </span>
            <button
              type="button"
              onClick={onCommitTransaction}
              disabled={!connected || running}
              className="inline-flex h-5 items-center gap-0.5 rounded-md bg-violet-600 px-1.5 text-[11px] font-medium text-white transition-colors hover:bg-violet-700 disabled:opacity-50"
            >
              <CheckIcon className="size-3" strokeWidth={2} />
              提交
            </button>
            <button
              type="button"
              onClick={onRollbackTransaction}
              disabled={!connected || running}
              className="inline-flex h-5 items-center gap-0.5 rounded-md border border-violet-500/35 px-1.5 text-[11px] font-medium text-violet-700 transition-colors hover:bg-violet-500/15 disabled:opacity-50 dark:text-violet-300"
            >
              <Undo2Icon className="size-3" strokeWidth={1.75} />
              回滚
            </button>
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onBeginTransaction}
            disabled={readOnly || !connected || !activeTab || running}
            title={
              readOnly
                ? "应用只读连接已禁用事务"
                : "开启事务：本标签页后续 SQL 固定同一物理连接执行"
            }
          >
            <ShieldIcon className="size-3.5" strokeWidth={1.75} />
            开始事务
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportDisabled}
              title="将当前查询结果导出为 CSV 或 Excel"
            >
              <DownloadIcon className="size-3.5" strokeWidth={1.75} />
              {exporting ? "导出中…" : "导出"}
              <ChevronDownIcon className="size-3 opacity-70" strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>导出查询结果</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => onExport("csv")}>
              <FileTextIcon className="size-3.5" strokeWidth={1.75} />
              <span>导出 CSV (.csv)</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onExport("xlsx")}>
              <FileSpreadsheetIcon className="size-3.5" strokeWidth={1.75} />
              <span>导出 Excel (.xlsx)</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <p className="px-2 py-1 text-[10px] leading-4 text-muted-foreground">
              导出将按 10 万行上限在后端重新执行只读查询并流式写入文件。
            </p>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
