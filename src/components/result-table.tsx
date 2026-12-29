"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BarChart3Icon,
  BracesIcon,
  CheckIcon,
  CopyIcon,
  FileCode2Icon,
  PanelRightIcon,
  RotateCcwIcon,
  Table2Icon,
  TableIcon,
} from "lucide-react";
import { Virtuoso } from "react-virtuoso";

import { CellInspector } from "@/components/grid/cell-inspector";
import { GridCellValue } from "@/components/grid/cell-value";
import {
  CopySelectionMenu,
  type GridCopyFormat,
} from "@/components/grid/copy-selection-menu";
import { useRowSelection } from "@/components/grid/use-row-selection";
import { QuickChartPanel } from "@/components/quick-chart-panel";
import {
  APP_SHORTCUTS,
  formatShortcut,
  isEditableTarget,
  isImeComposing,
  matchesShortcut,
} from "@/components/shared/shortcut-manager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useColumnWidths } from "@/hooks/use-column-widths";
import {
  formatRowsAsInsertSql,
  formatRowsAsJson,
  formatRowsAsMarkdown,
} from "@/lib/grid-copy";
import type { ConstraintMeta, DriverKind, RowSet } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 单元格游标定位 */
interface CellCoords {
  ri: number;
  ci: number;
}

/** 轻量客户端排序状态（仅在未提供外部 onSort 时生效） */
interface ClientSortState {
  columnIndex: number;
  column: string;
  descending: boolean;
}

const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** 比较两个网格单元格值：纯数字按数值序，其余按本地字典序，NULL 始终排末尾 */
function compareGridValues(
  a: string | null,
  b: string | null,
  descending: boolean,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  const trimA = a.trim();
  const trimB = b.trim();
  let cmp: number;
  if (NUMERIC_LITERAL_RE.test(trimA) && NUMERIC_LITERAL_RE.test(trimB)) {
    const numA = Number(trimA);
    const numB = Number(trimB);
    cmp =
      Number.isFinite(numA) && Number.isFinite(numB)
        ? numA - numB
        : a.localeCompare(b);
  } else {
    cmp = a.localeCompare(b);
  }
  return descending ? -cmp : cmp;
}

/** 双击只读单元格时回调载荷 */
export interface ResultTableCellDoubleClickInfo {
  ri: number;
  ci: number;
  column: string;
  value: string | null;
}

/** ResultTable 公开属性契约（与 schema-browser.tsx 保持完全向后兼容） */
export interface ResultTableProps {
  rowSet: RowSet;
  connectionId: string;
  truncated?: boolean;
  /** 当前排序（FR-242）；与 onSort 同时提供时走服务端排序，否则启用轻量客户端排序 */
  sort?: { column: string; descending: boolean } | null;
  onSort?: (column: string) => void;
  constraints?: ConstraintMeta[];
  onOpenForeignKey?: (
    table: string,
    filters: { column: string; value: string }[],
  ) => void;
  /** 双击单元格后的可选外部回调（如 BrowseView 只读浏览编辑引导） */
  onCellDoubleClick?: (info: ResultTableCellDoubleClickInfo) => void;
  /** 仅 SQL 查询结果启用「图表」切换；表数据浏览模式保持 false */
  showChartToggle?: boolean;
  /** 当前连接数据库方言（用于 INSERT 语句转义；缺省按 mysql 处理） */
  driver?: DriverKind;
  /** 当前结果所属表名（用于 INSERT 语句目标表） */
  tableName?: string | null;
  /** 当前结果所属数据库名 */
  database?: string | null;
  /** 当前结果所属 Schema 名（PostgreSQL 使用） */
  schema?: string | null;
}

/**
 * 高密度虚拟滚动结果表格（Apple Numbers / TablePlus 风格，FR-111 / FR-264 / R1）：
 * - 基于 react-virtuoso 虚拟滚动，表头半透明吸顶，序号列冻结且背景不透字；
 * - 响应全局紧凑/标准密度 CSS Token（--density-row-height / --density-grid-font-size）；
 * - 支持单行/多行选中（单击、Cmd/Ctrl+单击、Shift+单击、Cmd/Ctrl+A 全选）与右键/快捷键复制为 JSON / Markdown / 方言 INSERT；
 * - 支持单击焦点、方向键游标移动、无选区时 Cmd/Ctrl+C 复制单元格原值、响应式右侧检查器抽屉；
 * - 当 `showChartToggle` 为 true（仅 SQL 查询结果）时，工具栏提供统一分段式「表格 / 图表」切换。
 */
export function ResultTable({
  rowSet,
  connectionId,
  truncated,
  sort,
  onSort,
  constraints,
  onOpenForeignKey,
  onCellDoubleClick,
  showChartToggle = false,
  driver = "mysql",
  tableName = null,
  database = null,
  schema = null,
}: ResultTableProps) {
  const [activeCell, setActiveCell] = useState<CellCoords | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "chart">("table");
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [clientSort, setClientSort] = useState<ClientSortState | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { widthOf, customized, startResize, autoFitColumn, reset } =
    useColumnWidths(connectionId, rowSet.columns);

  const displayRows = useMemo(() => {
    if (onSort || !clientSort) return rowSet.rows;
    const { columnIndex, descending } = clientSort;
    if (columnIndex < 0 || columnIndex >= rowSet.columns.length) {
      return rowSet.rows;
    }
    return [...rowSet.rows].sort((rowA, rowB) =>
      compareGridValues(
        rowA[columnIndex] ?? null,
        rowB[columnIndex] ?? null,
        descending,
      ),
    );
  }, [clientSort, onSort, rowSet.columns.length, rowSet.rows]);

  const {
    selectedRows,
    selectRow,
    ensureRowSelectedForContextMenu,
    selectAll,
    clearSelection,
    orderedSelectedIndices,
  } = useRowSelection(displayRows.length);

  // 统一的横纵滚动容器：Virtuoso 通过 customScrollParent 复用它，
  // 表头 sticky top 与序号列 sticky left 才能相对同一滚动框生效
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);

  // 监测主区宽度：窄于 480px 时右侧检查器自动切为浮动覆盖抽屉（Apple HIG §2.1C）
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      setContainerWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 结果集变化时收起过期焦点、多行选区、检查器与客户端排序态
  useEffect(() => {
    setActiveCell(null);
    setInspectorOpen(false);
    setClientSort(null);
    clearSelection();
  }, [rowSet, clearSelection]);

  /** 无外部 onSort 时，切换轻量客户端三态排序并同步清空行选区 */
  const handleToggleClientSort = useCallback(
    (columnIndex: number, column: string) => {
      clearSelection();
      setActiveCell(null);
      setInspectorOpen(false);
      setClientSort((prev) => {
        if (!prev || prev.columnIndex !== columnIndex) {
          return { columnIndex, column, descending: false };
        }
        if (!prev.descending) {
          return { columnIndex, column, descending: true };
        }
        return null;
      });
    },
    [clearSelection],
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const flashCopyFeedback = useCallback((message: string) => {
    setCopyFeedback(message);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyFeedback(null), 1600);
  }, []);

  const writeClipboard = useCallback(
    (text: string, feedbackMessage: string) => {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        return;
      }
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          flashCopyFeedback(feedbackMessage);
        })
        .catch(() => {
          // 忽略剪贴板不可用异常
        });
    },
    [flashCopyFeedback],
  );

  const copyActiveCell = useCallback(() => {
    if (!activeCell) return;
    const row = displayRows[activeCell.ri];
    if (!row) return;
    const raw = row[activeCell.ci];
    const text = raw === null || raw === undefined ? "NULL" : raw;
    writeClipboard(text, "已复制单元格");
  }, [activeCell, displayRows, writeClipboard]);

  const copySelectedRows = useCallback(
    (format: GridCopyFormat) => {
      const indices = orderedSelectedIndices(activeCell?.ri ?? null);
      if (indices.length === 0) return;
      const targetRows = indices
        .map((i) => displayRows[i])
        .filter((row): row is (string | null)[] => Boolean(row));
      if (targetRows.length === 0) return;

      if (format === "json") {
        writeClipboard(
          formatRowsAsJson(rowSet.columns, targetRows),
          `已复制 ${targetRows.length} 行 JSON`,
        );
      } else if (format === "markdown") {
        writeClipboard(
          formatRowsAsMarkdown(rowSet.columns, targetRows),
          `已复制 ${targetRows.length} 行 Markdown`,
        );
      } else {
        writeClipboard(
          formatRowsAsInsertSql({
            driver,
            table: tableName,
            database,
            schema,
            columns: rowSet.columns,
            rows: targetRows,
          }),
          `已复制 ${targetRows.length} 行 INSERT`,
        );
      }
    },
    [
      activeCell?.ri,
      database,
      displayRows,
      driver,
      orderedSelectedIndices,
      rowSet.columns,
      schema,
      tableName,
      writeClipboard,
    ],
  );

  /** 键盘游标导航 + Cmd/Ctrl+A 全选 + 多行格式化复制 + 无选区 Cmd/Ctrl+C + Enter 打开检查器 */
  const handleGridKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposing(e.nativeEvent) || isEditableTarget(e.target)) return;
      const rowCount = displayRows.length;
      const colCount = rowSet.columns.length;
      if (rowCount === 0 || colCount === 0) return;

      if (e.key === "Escape" && inspectorOpen) {
        e.preventDefault();
        setInspectorOpen(false);
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "a"
      ) {
        e.preventDefault();
        selectAll();
        return;
      }

      if (matchesShortcut(e.nativeEvent, APP_SHORTCUTS.copyAsJson)) {
        e.preventDefault();
        copySelectedRows("json");
        return;
      }

      if (matchesShortcut(e.nativeEvent, APP_SHORTCUTS.copyAsMarkdown)) {
        e.preventDefault();
        copySelectedRows("markdown");
        return;
      }

      if (matchesShortcut(e.nativeEvent, APP_SHORTCUTS.copyAsInsert)) {
        e.preventDefault();
        copySelectedRows("insert");
        return;
      }

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "c"
      ) {
        const selection =
          typeof window !== "undefined" ? window.getSelection() : null;
        if (!selection || selection.isCollapsed) {
          if (activeCell) {
            e.preventDefault();
            copyActiveCell();
          }
        }
        return;
      }

      if ((e.key === "Enter" || e.key === " ") && activeCell) {
        e.preventDefault();
        setInspectorOpen(true);
        return;
      }

      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        e.preventDefault();
        const cur = activeCell ?? { ri: 0, ci: 0 };
        const next: CellCoords =
          e.key === "ArrowUp"
            ? { ri: Math.max(0, cur.ri - 1), ci: cur.ci }
            : e.key === "ArrowDown"
              ? { ri: Math.min(rowCount - 1, cur.ri + 1), ci: cur.ci }
              : e.key === "ArrowLeft"
                ? { ri: cur.ri, ci: Math.max(0, cur.ci - 1) }
                : { ri: cur.ri, ci: Math.min(colCount - 1, cur.ci + 1) };
        setActiveCell(next);
        // 同步 DOM 焦点到新游标单元格，保证 VoiceOver 与 Enter/Space 一致作用于当前活动单元格
        const targetCell = scrollEl?.querySelector<HTMLElement>(
          `[data-cell-coord="${next.ri}:${next.ci}"]`,
        );
        targetCell?.focus({ preventScroll: false });
      }
    },
    [
      activeCell,
      copyActiveCell,
      copySelectedRows,
      displayRows.length,
      inspectorOpen,
      rowSet.columns.length,
      scrollEl,
      selectAll,
    ],
  );

  if (rowSet.columns.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
        空结果集
      </div>
    );
  }

  const effectiveMode = showChartToggle ? viewMode : "table";
  const showToolbar = Boolean(
    truncated ||
      customized ||
      showChartToggle ||
      copyFeedback ||
      selectedRows.size > 1,
  );
  const gridTemplateColumns = `52px ${rowSet.columns
    .map((_, i) => `${widthOf(i)}px`)
    .join(" ")}`;
  const minWidth =
    52 + rowSet.columns.reduce((sum, _, i) => sum + widthOf(i), 0);

  const inspectedRow =
    inspectorOpen && activeCell ? displayRows[activeCell.ri] : null;
  const inspectedColumn =
    inspectorOpen && activeCell ? (rowSet.columns[activeCell.ci] ?? "") : "";
  const inspectedValue =
    inspectedRow && activeCell ? (inspectedRow[activeCell.ci] ?? null) : null;
  const useOverlayInspector = containerWidth > 0 && containerWidth < 480;
  const copyTargetCount = orderedSelectedIndices(activeCell?.ri ?? null).length;

  return (
    <div
      ref={containerRef}
      data-slot="result-table"
      className="flex h-full flex-col bg-background"
    >
      {showToolbar && (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-sidebar/45 px-3 text-xs">
          {showChartToggle && (
            <div
              role="group"
              aria-label="结果展示模式"
              className="inline-flex items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
            >
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="表格视图"
                aria-pressed={effectiveMode === "table"}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-all",
                  effectiveMode === "table"
                    ? "bg-background text-foreground shadow-xs dark:bg-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Table2Icon className="size-3" strokeWidth={1.75} />
                表格
              </button>
              <button
                type="button"
                onClick={() => setViewMode("chart")}
                aria-label="图表视图"
                aria-pressed={effectiveMode === "chart"}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-all",
                  effectiveMode === "chart"
                    ? "bg-background text-foreground shadow-xs dark:bg-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <BarChart3Icon className="size-3" strokeWidth={1.75} />
                图表
              </button>
            </div>
          )}

          {truncated && (
            <Badge variant="warning" size="xs">
              <AlertTriangleIcon className="size-2.5" strokeWidth={2} />
              已截断，请补充 LIMIT 缩小结果集
            </Badge>
          )}

          {selectedRows.size > 1 && effectiveMode === "table" && (
            <Badge variant="secondary" size="xs" className="tabular-nums">
              已选 {selectedRows.size} 行
            </Badge>
          )}

          {effectiveMode === "table" && displayRows.length > 0 && (
            <CopySelectionMenu
              rowCount={copyTargetCount}
              onCopy={copySelectedRows}
            />
          )}

          {copyFeedback && (
            <Badge variant="success" size="xs" className="animate-in fade-in-0">
              <CheckIcon className="size-2.5" strokeWidth={2} />
              {copyFeedback}
            </Badge>
          )}

          {customized && effectiveMode === "table" && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={reset}
              className="ml-auto h-6 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <RotateCcwIcon className="size-3" strokeWidth={1.75} />
              恢复默认列宽
            </Button>
          )}
        </div>
      )}

      {effectiveMode === "chart" ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <QuickChartPanel rowSet={rowSet} />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div
                ref={setScrollEl}
                tabIndex={0}
                onKeyDown={handleGridKeyDown}
                className="min-h-0 min-w-0 flex-1 overflow-auto outline-none"
              >
                <div
                  className="flex min-h-full flex-col text-[length:var(--density-grid-font-size)]"
                  style={{ minWidth }}
                >
                  {/* 吸顶半透明表头 */}
                  <div
                    className="sticky top-0 z-20 grid border-b border-border bg-sidebar/95 backdrop-blur-sm"
                    style={{ gridTemplateColumns }}
                  >
                    <div className="sticky left-0 z-30 flex h-[var(--density-row-height)] items-center justify-end border-r border-border bg-sidebar px-2 font-mono text-[11px] font-medium text-muted-foreground tabular-nums select-none">
                      #
                    </div>
                    {rowSet.columns.map((c, ci) => {
                      const isSorted = onSort
                        ? sort?.column === c
                        : clientSort?.columnIndex === ci;
                      const isDescending = onSort
                        ? Boolean(sort?.descending)
                        : Boolean(clientSort?.descending);
                      return (
                        <div
                          key={`${ci}-${c}`}
                          aria-sort={
                            isSorted
                              ? isDescending
                                ? "descending"
                                : "ascending"
                              : "none"
                          }
                          className="relative flex h-[var(--density-row-height)] cursor-pointer items-center gap-1 border-r border-grid-border px-[var(--density-pad-x)] text-left font-medium text-foreground/90 transition-colors select-none last:border-r-0 hover:bg-accent/70"
                          title={c}
                          onClick={() => {
                            if (onSort) {
                              onSort(c);
                            } else {
                              handleToggleClientSort(ci, c);
                            }
                          }}
                        >
                          <span className="truncate">{c}</span>
                          {isSorted &&
                            (isDescending ? (
                              <ArrowDownIcon
                                className="size-3 shrink-0 text-primary-accent"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            ) : (
                              <ArrowUpIcon
                                className="size-3 shrink-0 text-primary-accent"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            ))}
                          <span
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={`拖拽调整 ${c} 列宽`}
                            title="拖拽调整列宽，双击自适应列宽"
                            onMouseDown={(e) => startResize(ci, e)}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              autoFitColumn(
                                ci,
                                displayRows.slice(0, 200).map((r) => r[ci] ?? null),
                              );
                            }}
                            onClick={(e) => e.stopPropagation()}
                            className="absolute inset-y-0 -right-1 z-10 w-2.5 cursor-col-resize after:absolute after:inset-y-1 after:left-1 after:w-0.5 after:rounded-full after:bg-transparent hover:after:bg-primary-accent/70"
                          />
                        </div>
                      );
                    })}
                  </div>

                  {displayRows.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                      暂无匹配数据（0 行）
                    </div>
                  ) : (
                    <Virtuoso
                      customScrollParent={scrollEl ?? undefined}
                      data={displayRows}
                      itemContent={(ri, row) => {
                        const isEven = ri % 2 === 1;
                        const isActiveRow = activeCell?.ri === ri;
                        const isSelectedRow = selectedRows.has(ri);
                        return (
                          <div
                            data-selected-row={isSelectedRow ? "true" : undefined}
                            className={cn(
                              "group grid transition-colors",
                              isSelectedRow
                                ? "bg-primary-subtle/50"
                                : isEven
                                  ? "bg-muted/25"
                                  : "bg-background",
                              !isSelectedRow &&
                                isActiveRow &&
                                "bg-primary-subtle/35",
                              "hover:bg-primary-subtle/50",
                            )}
                            style={{ gridTemplateColumns }}
                          >
                            {/* 冻结序号列：不透明 bg-background 垫底 + 叠层继承斑马纹、选中态与悬停底色 */}
                            <div
                              onClick={(e) =>
                                selectRow(ri, {
                                  ctrlOrMeta: e.metaKey || e.ctrlKey,
                                  shift: e.shiftKey,
                                })
                              }
                              onContextMenu={() =>
                                ensureRowSelectedForContextMenu(ri)
                              }
                              className={cn(
                                "sticky left-0 z-10 flex h-[var(--density-row-height)] cursor-pointer items-center justify-end border-r border-b border-grid-border bg-background px-2 font-mono text-[11px] text-muted-foreground/80 tabular-nums select-none",
                                isSelectedRow &&
                                  "font-semibold text-primary-accent",
                              )}
                            >
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "pointer-events-none absolute inset-0 transition-colors",
                                  isSelectedRow
                                    ? "bg-primary-subtle/50"
                                    : isEven
                                      ? "bg-muted/25"
                                      : "",
                                  !isSelectedRow &&
                                    isActiveRow &&
                                    "bg-primary-subtle/35",
                                  "group-hover:bg-primary-subtle/50",
                                )}
                              />
                              <span className="relative z-10">{ri + 1}</span>
                            </div>

                            {row.map((cell, ci) => {
                              const isFocused =
                                activeCell?.ri === ri && activeCell?.ci === ci;
                              const isTabStop = activeCell
                                ? isFocused
                                : ri === 0 && ci === 0;
                              return (
                                <div
                                  key={ci}
                                  role="button"
                                  tabIndex={isTabStop ? 0 : -1}
                                  data-cell-coord={`${ri}:${ci}`}
                                  onClick={(e) => {
                                    setActiveCell({ ri, ci });
                                    selectRow(ri, {
                                      ctrlOrMeta: e.metaKey || e.ctrlKey,
                                      shift: e.shiftKey,
                                    });
                                  }}
                                  onContextMenu={() => {
                                    setActiveCell({ ri, ci });
                                    ensureRowSelectedForContextMenu(ri);
                                  }}
                                  onDoubleClick={() => {
                                    setActiveCell({ ri, ci });
                                    setInspectorOpen(true);
                                    onCellDoubleClick?.({
                                      ri,
                                      ci,
                                      column: rowSet.columns[ci] ?? "",
                                      value: cell,
                                    });
                                  }}
                                  className={cn(
                                    "flex h-[var(--density-row-height)] items-center overflow-hidden border-r border-b border-grid-border px-[var(--density-pad-x)] outline-none last:border-r-0",
                                    isFocused &&
                                      "bg-primary-subtle/60 ring-1 ring-inset ring-primary-accent",
                                  )}
                                  title={cell ?? "NULL"}
                                >
                                  <GridCellValue value={cell} />
                                </div>
                              );
                            })}
                          </div>
                        );
                      }}
                    />
                  )}
                </div>
              </div>
            </ContextMenuTrigger>

            <ContextMenuContent className="w-56">
              <ContextMenuItem
                disabled={!activeCell}
                onSelect={copyActiveCell}
              >
                <CopyIcon className="size-3.5" strokeWidth={1.75} />
                复制单元格
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={copyTargetCount === 0}
                onSelect={() => copySelectedRows("json")}
              >
                <BracesIcon className="size-3.5" strokeWidth={1.75} />
                复制为 JSON
                <ContextMenuShortcut>
                  {formatShortcut(APP_SHORTCUTS.copyAsJson)}
                </ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem
                disabled={copyTargetCount === 0}
                onSelect={() => copySelectedRows("markdown")}
              >
                <TableIcon className="size-3.5" strokeWidth={1.75} />
                复制为 Markdown 表格
                <ContextMenuShortcut>
                  {formatShortcut(APP_SHORTCUTS.copyAsMarkdown)}
                </ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem
                disabled={copyTargetCount === 0}
                onSelect={() => copySelectedRows("insert")}
              >
                <FileCode2Icon className="size-3.5" strokeWidth={1.75} />
                复制为 INSERT 语句
                <ContextMenuShortcut>
                  {formatShortcut(APP_SHORTCUTS.copyAsInsert)}
                </ContextMenuShortcut>
              </ContextMenuItem>
              {activeCell && (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem onSelect={() => setInspectorOpen(true)}>
                    <PanelRightIcon className="size-3.5" strokeWidth={1.75} />
                    在检查器中查看
                  </ContextMenuItem>
                </>
              )}
            </ContextMenuContent>
          </ContextMenu>

          {inspectorOpen && inspectedRow && (
            <CellInspector
              column={inspectedColumn}
              value={inspectedValue}
              row={inspectedRow}
              columns={rowSet.columns}
              constraints={constraints ?? []}
              overlay={useOverlayInspector}
              onClose={() => setInspectorOpen(false)}
              onOpenForeignKey={onOpenForeignKey}
            />
          )}
        </div>
      )}
    </div>
  );
}
