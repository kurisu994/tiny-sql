"use client";

import { useState } from "react";
import { BarChart3Icon, Table2Icon } from "lucide-react";
import { Virtuoso } from "react-virtuoso";

import { QuickChartPanel } from "@/components/quick-chart-panel";
import { Button } from "@/components/ui/button";
import { useColumnWidths } from "@/hooks/use-column-widths";
import { formatCellDisplay } from "@/lib/cell-inspect";
import { parseForeignKey } from "@/lib/schema-er";
import type { ConstraintMeta, RowSet } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/**
 * 结果集表格（react-virtuoso 虚拟滚动，表头吸顶，序号列冻结，列宽可拖拽并持久化 FR-111）。
 * 当 `showChartToggle` 为 true（仅 SQL 查询结果）时，工具栏提供「表格 / 图表」切换（FR-264）。
 */
export function ResultTable({
  rowSet,
  connectionId,
  truncated,
  sort,
  onSort,
  constraints,
  onOpenForeignKey,
  showChartToggle = false,
}: {
  rowSet: RowSet;
  connectionId: string;
  truncated?: boolean;
  /** 当前排序（FR-242）；与 onSort 同时提供时列头可点击切换 */
  sort?: { column: string; descending: boolean } | null;
  onSort?: (column: string) => void;
  constraints?: ConstraintMeta[];
  onOpenForeignKey?: (
    table: string,
    filters: { column: string; value: string }[],
  ) => void;
  /** 仅 SQL 查询结果启用「图表」切换；表数据浏览模式保持 false */
  showChartToggle?: boolean;
}) {
  const [inspect, setInspect] = useState<{
    column: string;
    value: string | null;
    row: (string | null)[];
  } | null>(null);
  const [viewMode, setViewMode] = useState<"table" | "chart">("table");
  const { widthOf, customized, startResize, reset } = useColumnWidths(
    connectionId,
    rowSet.columns,
  );
  // 统一的横纵滚动容器：Virtuoso 通过 customScrollParent 复用它，
  // 表头 sticky top 与序号列 sticky left 才能相对同一滚动框生效
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  if (rowSet.columns.length === 0) {
    return <p className="p-4 text-sm text-neutral-500">（空结果集）</p>;
  }

  const effectiveMode = showChartToggle ? viewMode : "table";
  const showToolbar = Boolean(truncated || customized || showChartToggle);
  const gridTemplateColumns = `48px ${rowSet.columns
    .map((_, i) => `${widthOf(i)}px`)
    .join(" ")}`;
  const minWidth =
    48 + rowSet.columns.reduce((sum, _, i) => sum + widthOf(i), 0);

  return (
    <div className="flex h-full flex-col">
      {showToolbar && (
        <div className="flex items-center gap-2 border-b border-neutral-100 px-3 py-1 text-xs dark:border-neutral-800">
          {showChartToggle && (
            <div className="flex overflow-hidden rounded border border-neutral-300 dark:border-neutral-700">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="表格视图"
                className={cn(
                  "flex items-center gap-1 px-2 py-0.5 text-xs",
                  effectiveMode === "table"
                    ? "bg-neutral-700 text-white dark:bg-neutral-600"
                    : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800",
                )}
              >
                <Table2Icon className="size-3" />
                表格
              </button>
              <button
                type="button"
                onClick={() => setViewMode("chart")}
                aria-label="图表视图"
                className={cn(
                  "flex items-center gap-1 px-2 py-0.5 text-xs",
                  effectiveMode === "chart"
                    ? "bg-blue-600 text-white"
                    : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800",
                )}
              >
                <BarChart3Icon className="size-3" />
                图表
              </button>
            </div>
          )}
          {truncated && (
            <span className="text-amber-600 dark:text-amber-300">
              已截断，请补充 LIMIT 缩小结果集
            </span>
          )}
          {customized && effectiveMode === "table" && (
            <button
              type="button"
              onClick={reset}
              className="ml-auto rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
            >
              恢复默认列宽
            </button>
          )}
        </div>
      )}

      {effectiveMode === "chart" ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <QuickChartPanel rowSet={rowSet} />
        </div>
      ) : (
        <>
          <div ref={setScrollEl} className="min-h-0 flex-1 overflow-auto">
            <div className="flex min-h-full flex-col text-xs" style={{ minWidth }}>
              <div
                className="sticky top-0 z-20 grid bg-neutral-100 dark:bg-neutral-800"
                style={{ gridTemplateColumns }}
              >
                <div className="sticky left-0 z-30 border-r border-b border-neutral-200 bg-neutral-100 px-2 py-1 text-right font-mono text-neutral-400 dark:border-neutral-700 dark:bg-neutral-800">
                  #
                </div>
                {rowSet.columns.map((c, ci) => (
                  <div
                    key={`${ci}-${c}`}
                    className={cn(
                      "relative truncate border-b border-neutral-200 px-2 py-1 text-left font-medium dark:border-neutral-700",
                      onSort &&
                        "cursor-pointer select-none hover:bg-neutral-200/70 dark:hover:bg-neutral-700/60",
                    )}
                    title={c}
                    onClick={onSort ? () => onSort(c) : undefined}
                  >
                    {c}
                    {sort?.column === c && (
                      <span className="ml-0.5 text-blue-500">
                        {sort.descending ? "↓" : "↑"}
                      </span>
                    )}
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`拖拽调整 ${c} 列宽`}
                      onMouseDown={(e) => startResize(ci, e)}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize hover:bg-blue-400/60"
                    />
                  </div>
                ))}
              </div>
              {rowSet.rows.length === 0 ? (
                <p className="p-4 text-sm text-neutral-500">（0 行）</p>
              ) : (
                <Virtuoso
                  customScrollParent={scrollEl ?? undefined}
                  data={rowSet.rows}
                  itemContent={(ri, row) => (
                    <div
                      className="group grid hover:bg-neutral-50 dark:hover:bg-neutral-900"
                      style={{ gridTemplateColumns }}
                    >
                      <div className="sticky left-0 z-10 border-r border-b border-neutral-100 bg-background px-2 py-1 text-right font-mono text-neutral-400 group-hover:bg-neutral-50 dark:border-neutral-900 dark:group-hover:bg-neutral-900">
                        {ri + 1}
                      </div>
                      {row.map((cell, ci) => (
                        <div
                          key={ci}
                          role="button"
                          tabIndex={0}
                          onDoubleClick={() =>
                            setInspect({
                              column: rowSet.columns[ci] ?? "",
                              value: cell,
                              row,
                            })
                          }
                          className="truncate border-b border-neutral-100 px-2 py-1 dark:border-neutral-900"
                          title={cell ?? "NULL"}
                        >
                          {cell === null ? (
                            <span className="italic text-neutral-400">NULL</span>
                          ) : (
                            cell
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                />
              )}
            </div>
          </div>
          {inspect && (
            <CellInspector
              column={inspect.column}
              value={inspect.value}
              row={inspect.row}
              columns={rowSet.columns}
              constraints={constraints ?? []}
              onClose={() => setInspect(null)}
              onOpenForeignKey={onOpenForeignKey}
            />
          )}
        </>
      )}
    </div>
  );
}

function CellInspector({
  column,
  value,
  row,
  columns,
  constraints,
  onClose,
  onOpenForeignKey,
}: {
  column: string;
  value: string | null;
  row: (string | null)[];
  columns: string[];
  constraints: ConstraintMeta[];
  onClose: () => void;
  onOpenForeignKey?: (
    table: string,
    filters: { column: string; value: string }[],
  ) => void;
}) {
  const display = formatCellDisplay(value);
  const fk = constraints
    .map((constraint) => {
      const parsed = parseForeignKey(constraint);
      if (!parsed) return null;
      const index = constraint.columns.findIndex(
        (name) => name.toLowerCase() === column.toLowerCase(),
      );
      if (index < 0) return null;
      return { constraint, parsed, index };
    })
    .find(Boolean);
  const canJump =
    fk &&
    value !== null &&
    fk.constraint.columns.every((name) => {
      const i = columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
      return i >= 0 && row[i] !== null;
    });

  return (
    <div className="max-h-56 shrink-0 overflow-auto border-t border-neutral-200 p-2 text-xs dark:border-neutral-800">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-mono font-medium">{column}</span>
        <button type="button" className="text-neutral-500" onClick={onClose}>
          关闭
        </button>
      </div>
      <p className="mb-1 text-neutral-500">
        {display.kind === "null"
          ? "SQL NULL"
          : display.kind === "empty"
            ? "空字符串（不是 NULL）"
            : display.kind === "json"
              ? "JSON"
              : "文本"}
      </p>
      <pre className="whitespace-pre-wrap break-all font-mono">{display.text}</pre>
      {canJump && fk && value && (
        <Button
          type="button"
          size="sm"
          className="mt-2"
          onClick={() => {
            const filters = fk.constraint.columns.flatMap((src, i) => {
              const rowIndex = columns.findIndex(
                (c) => c.toLowerCase() === src.toLowerCase(),
              );
              const dest = fk.parsed.columns[i];
              const cell = rowIndex >= 0 ? row[rowIndex] : null;
              return dest && cell !== null && cell !== undefined
                ? [{ column: dest, value: cell }]
                : [];
            });
            if (filters.length === fk.constraint.columns.length) {
              onOpenForeignKey?.(fk.parsed.table, filters);
            }
          }}
        >
          打开引用行 {fk.parsed.table}.{fk.parsed.columns[fk.index]}
        </Button>
      )}
    </div>
  );
}
