"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import {
  BracesIcon,
  CheckIcon,
  CopyIcon,
  FileCode2Icon,
  LockIcon,
  PanelRightIcon,
  RotateCcwIcon,
  TableIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";

import { CellInspector } from "@/components/grid/cell-inspector";
import { GridCellValue } from "@/components/grid/cell-value";
import {
  CopySelectionMenu,
  type GridCopyFormat,
} from "@/components/grid/copy-selection-menu";
import { useRowSelection } from "@/components/grid/use-row-selection";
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
import { rowKeyOf, type PendingEdit } from "@/stores/session-store";

/** 单元格本地编辑态：记录初始值与输入脏标，避免原 NULL 单元格失焦被误改为 "" */
interface EditingCell {
  rowKey: string;
  column: string;
  draft: string;
  initialValue: string | null;
  dirtyInput: boolean;
}

interface CellRef {
  rowKey: string;
  column: string;
}

/** EditableTable 公开属性契约 */
export interface EditableTableProps {
  rowSet: RowSet;
  connectionId: string;
  pkColumns: string[];
  pendingEdits: PendingEdit[];
  onCellEdit: (rowKey: string, column: string, value: string | null) => void;
  onToggleDelete: (rowKey: string) => void;
  onAddRow: () => void;
  /** 连接处于只读模式时禁用内联与检查器写回 */
  readOnly?: boolean;
  /** 正在提交事务时锁定内联编辑与检查器写回 */
  submitting?: boolean;
  /** 当前表外键约束（用于检查器外键跳转） */
  constraints?: ConstraintMeta[];
  /** 当前连接数据库方言（用于 INSERT 复制转义；缺省按 mysql 处理） */
  driver?: DriverKind;
  /** 当前表名（用于 INSERT 复制目标表） */
  tableName?: string | null;
  /** 当前数据库名 */
  database?: string | null;
  /** 当前 Schema 名（PostgreSQL 使用） */
  schema?: string | null;
}

/**
 * 带主键单表原位编辑表格（Apple Numbers / TablePlus 风格，FR-250 / R1 / R2）：
 * - 响应全局紧凑/标准密度 Token，配极细 --grid-border 纵横网格线与吸顶表头；
 * - 冻结 60px 序号列完整继承脏行底色并配 3px 左侧语义色条，主键列头带 LockIcon 提示；
 * - 精准单元格级脏标（仅变更单元格加深底色 + 右上角 5px 琥珀角标）；
 * - 支持多行选中与右键/快捷键复制为 JSON / Markdown / 方言 INSERT；
 * - 支持右侧 CellInspector 内联编辑多行文本与大 JSON，同步写回 dirty 暂存区并在 submitting / readOnly / deleted / PK 时锁定。
 */
export function EditableTable({
  rowSet,
  connectionId,
  pkColumns,
  pendingEdits,
  onCellEdit,
  onToggleDelete,
  onAddRow,
  readOnly = false,
  submitting = false,
  constraints = [],
  driver = "mysql",
  tableName = null,
  database = null,
  schema = null,
}: EditableTableProps) {
  const { widthOf, customized, startResize, autoFitColumn, reset } =
    useColumnWidths(connectionId, rowSet.columns);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [focusedCell, setFocusedCell] = useState<CellRef | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectedCell, setInspectedCell] = useState<CellRef | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingRef = useRef<EditingCell | null>(null);
  editingRef.current = editing;
  // 防止 Enter / 点击 NULL 按钮提交后卸载触发 onBlur 二次写回
  const committedRef = useRef(false);

  const rows = rowSet.rows;
  const insertDrafts = useMemo(
    () => pendingEdits.filter((e) => e.kind === "insert"),
    [pendingEdits],
  );
  const totalRowCount = rows.length + insertDrafts.length;

  const {
    selectedRows,
    selectRow,
    ensureRowSelectedForContextMenu,
    selectAll,
    clearSelection,
    orderedSelectedIndices,
  } = useRowSelection(totalRowCount);

  // 监测主区宽度：窄于 480px 时右侧检查器自动切为浮动覆盖抽屉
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

  // 结果集变化时复位局部焦点、行选区与检查器
  useEffect(() => {
    setEditing(null);
    setFocusedCell(null);
    setInspectorOpen(false);
    setInspectedCell(null);
    clearSelection();
  }, [rowSet, clearSelection]);

  // 进入 submitting 或 readOnly 时立即收起内嵌输入框，防止在途写回冲突
  useEffect(() => {
    if (submitting || readOnly) {
      committedRef.current = true;
      setEditing(null);
    }
  }, [submitting, readOnly]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  /** 行当前展示值：update dirty 覆盖变更列，其余取行数据 */
  const displayedRow = useCallback(
    (row: Array<string | null>, rowKey: string | null) => {
      if (!rowKey) return row;
      const edit = pendingEdits.find(
        (e) => e.rowKey === rowKey && e.kind === "update",
      );
      if (!edit) return row;
      return row.map((value, index) => {
        const column = rowSet.columns[index];
        return column in edit.values ? edit.values[column] : value;
      });
    },
    [pendingEdits, rowSet.columns],
  );

  const dirtyOf = useCallback(
    (rowKey: string | null): PendingEdit | undefined => {
      if (!rowKey) return undefined;
      return pendingEdits.find((e) => e.rowKey === rowKey);
    },
    [pendingEdits],
  );

  /** 按扁平下标读取展示行（0..rows.length-1 为现有行，其后为新增草稿行） */
  const getFlatRowValues = useCallback(
    (flatIndex: number): Array<string | null> | null => {
      if (flatIndex < 0) return null;
      if (flatIndex < rows.length) {
        const row = rows[flatIndex];
        const rk = rowKeyOf(row, rowSet.columns, pkColumns);
        return displayedRow(row, rk);
      }
      const draftIndex = flatIndex - rows.length;
      const draft = insertDrafts[draftIndex];
      if (!draft) return null;
      return rowSet.columns.map((col) => draft.values[col] ?? null);
    },
    [displayedRow, insertDrafts, pkColumns, rowSet.columns, rows],
  );

  /** 根据 rowKey 反查扁平下标，供未多选时快捷键复制回退当前焦点行 */
  const flatIndexOfRowKey = useCallback(
    (targetRowKey: string | null | undefined): number | null => {
      if (!targetRowKey) return null;
      for (let i = 0; i < rows.length; i += 1) {
        if (rowKeyOf(rows[i], rowSet.columns, pkColumns) === targetRowKey) {
          return i;
        }
      }
      for (let i = 0; i < insertDrafts.length; i += 1) {
        if (insertDrafts[i].rowKey === targetRowKey) {
          return rows.length + i;
        }
      }
      return null;
    },
    [insertDrafts, pkColumns, rowSet.columns, rows],
  );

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

  const focusedFlatIndex = flatIndexOfRowKey(focusedCell?.rowKey);

  const copyFocusedCell = useCallback(() => {
    if (!focusedCell) return;
    const flatRi = flatIndexOfRowKey(focusedCell.rowKey);
    const colIdx = rowSet.columns.indexOf(focusedCell.column);
    if (flatRi === null || colIdx < 0) return;
    const rowValues = getFlatRowValues(flatRi);
    if (!rowValues) return;
    const raw = rowValues[colIdx];
    writeClipboard(
      raw === null || raw === undefined ? "NULL" : raw,
      "已复制单元格",
    );
  }, [flatIndexOfRowKey, focusedCell, getFlatRowValues, rowSet.columns, writeClipboard]);

  const copySelectedRows = useCallback(
    (format: GridCopyFormat) => {
      const indices = orderedSelectedIndices(focusedFlatIndex);
      if (indices.length === 0) return;
      const targetRows = indices
        .map((i) => getFlatRowValues(i))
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
      database,
      driver,
      focusedFlatIndex,
      getFlatRowValues,
      orderedSelectedIndices,
      rowSet.columns,
      schema,
      tableName,
      writeClipboard,
    ],
  );

  const openInspectorForCell = useCallback((target: CellRef | null) => {
    if (!target) return;
    setFocusedCell(target);
    setInspectedCell(target);
    setInspectorOpen(true);
  }, []);

  /** 双击或 F2 / Enter 进入编辑：只读/提交中/delete 行不可编辑；已有行禁止编辑主键列（新增行允许） */
  function beginEdit(
    rowKey: string,
    column: string,
    currentValue: string | null,
  ) {
    if (readOnly || submitting) return;
    const dirty = dirtyOf(rowKey);
    if (dirty?.kind === "delete") return;
    if (dirty?.kind !== "insert" && pkColumns.includes(column)) return;
    committedRef.current = false;
    setFocusedCell({ rowKey, column });
    setEditing({
      rowKey,
      column,
      draft: currentValue ?? "",
      initialValue: currentValue,
      dirtyInput: false,
    });
  }

  /** 提交当前单元格编辑（支持显式提交与失焦保护） */
  function commitEdit(mode: "value" | "null" | "blur") {
    if (committedRef.current) return;
    const current = editingRef.current;
    if (!current) return;
    committedRef.current = true;
    setEditing(null);

    if (readOnly || submitting) return;

    if (mode === "null") {
      onCellEdit(current.rowKey, current.column, null);
      return;
    }
    if (mode === "blur") {
      // 原值为 NULL 且未输入字符时，失焦直接取消，不把 NULL 误转为空字符串 ""
      if (!current.dirtyInput && current.initialValue === null) {
        return;
      }
      // 未改动原值时也不产生无意义脏标记
      if (!current.dirtyInput && current.draft === current.initialValue) {
        return;
      }
    }
    onCellEdit(current.rowKey, current.column, current.draft);
  }

  function cancelEdit() {
    committedRef.current = true;
    setEditing(null);
  }

  /** 零抖动内嵌单元格编辑器：贴合单元格内沿，容器级失焦管理允许 Tab 切至「置为 NULL」按钮 */
  function renderCellEditor(current: EditingCell) {
    return (
      <div
        className="absolute inset-0 z-10 flex items-center bg-background ring-2 ring-inset ring-primary-accent"
        onBlur={(e) => {
          // 焦点仍在当前编辑容器内（如 Tab 移到「置为 NULL」按钮）时不触发提交与卸载
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          commitEdit("blur");
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancelEdit();
          }
        }}
      >
        <input
          autoFocus
          defaultValue={current.draft}
          title="Enter 保存 · Shift+Enter 置为 NULL · Esc 取消"
          onChange={(e) => {
            const nextVal = e.target.value;
            setEditing((prev) =>
              prev ? { ...prev, draft: nextVal, dirtyInput: true } : prev,
            );
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && e.shiftKey) {
              e.preventDefault();
              commitEdit("null");
            } else if (e.key === "Enter") {
              e.preventDefault();
              commitEdit("value");
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent px-1.5 font-mono text-[length:var(--density-grid-font-size)] text-foreground outline-none"
        />
        <button
          type="button"
          aria-label="置为 NULL"
          title="置为 SQL NULL (Shift+Enter)"
          onClick={() => commitEdit("null")}
          className="mr-1 shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          NULL
        </button>
      </div>
    );
  }

  /** 绑定在 scrollEl 上的网格快捷键处理（严格通过 isEditableTarget 隔离检查器与内联输入框） */
  const handleScrollKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposing(e.nativeEvent) || isEditableTarget(e.target)) return;

      if (e.key === "Escape" && inspectorOpen && !editing) {
        e.preventDefault();
        setInspectorOpen(false);
        return;
      }

      if (e.key === " " && focusedCell && !editing) {
        e.preventDefault();
        openInspectorForCell(focusedCell);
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
        e.key.toLowerCase() === "c" &&
        !editing &&
        focusedCell
      ) {
        const selection =
          typeof window !== "undefined" ? window.getSelection() : null;
        if (!selection || selection.isCollapsed) {
          e.preventDefault();
          copyFocusedCell();
        }
      }
    },
    [
      copyFocusedCell,
      copySelectedRows,
      editing,
      focusedCell,
      inspectorOpen,
      openInspectorForCell,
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

  const gridTemplateColumns = `60px ${rowSet.columns
    .map((_, i) => `${widthOf(i)}px`)
    .join(" ")}`;
  const minWidth =
    60 + rowSet.columns.reduce((sum, _, i) => sum + widthOf(i), 0);

  // 解析检查器当前绑定的单元格数据与可编辑状态
  const inspectedResolution = (() => {
    if (!inspectorOpen || !inspectedCell) return null;
    const flatRi = flatIndexOfRowKey(inspectedCell.rowKey);
    const colIdx = rowSet.columns.indexOf(inspectedCell.column);
    if (flatRi === null || colIdx < 0) return null;
    const rowValues = getFlatRowValues(flatRi);
    if (!rowValues) return null;

    const dirty = dirtyOf(inspectedCell.rowKey);
    const deleted = dirty?.kind === "delete";
    const isInsert = dirty?.kind === "insert";
    const isPk = pkColumns.includes(inspectedCell.column);

    let readOnlyReason: string | null = null;
    if (submitting) {
      readOnlyReason = "正在提交变更，暂不可编辑";
    } else if (readOnly) {
      readOnlyReason = "当前连接处于只读模式";
    } else if (deleted) {
      readOnlyReason = "已标记删除，不可编辑";
    } else if (!isInsert && isPk) {
      readOnlyReason = "主键列不可修改";
    }

    return {
      rowKey: inspectedCell.rowKey,
      column: inspectedCell.column,
      value: rowValues[colIdx] ?? null,
      row: rowValues,
      canEdit: readOnlyReason === null,
      readOnlyReason,
    };
  })();

  const useOverlayInspector = containerWidth > 0 && containerWidth < 480;
  const copyTargetCount = orderedSelectedIndices(focusedFlatIndex).length;

  return (
    <div
      ref={containerRef}
      data-slot="editable-table"
      className="flex h-full flex-col bg-background"
    >
      {/* 顶部轻工具栏：检查器入口、多行选区/复制反馈、默认列宽恢复 */}
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-sidebar/45 px-3 text-xs">
        <Button
          type="button"
          variant={inspectorOpen ? "secondary" : "outline"}
          size="xs"
          disabled={!focusedCell}
          onClick={() => {
            if (inspectorOpen) {
              setInspectorOpen(false);
            } else {
              openInspectorForCell(focusedCell);
            }
          }}
          className="h-6 gap-1 text-[11px]"
        >
          <PanelRightIcon className="size-3" strokeWidth={1.75} />
          检查器编辑
        </Button>

        {selectedRows.size > 1 && (
          <Badge variant="secondary" size="xs" className="tabular-nums">
            已选 {selectedRows.size} 行
          </Badge>
        )}

        <CopySelectionMenu
          rowCount={copyTargetCount}
          onCopy={copySelectedRows}
        />

        {copyFeedback && (
          <Badge variant="success" size="xs" className="animate-in fade-in-0">
            <CheckIcon className="size-2.5" strokeWidth={2} />
            {copyFeedback}
          </Badge>
        )}

        {customized && (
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

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={setScrollEl}
              tabIndex={0}
              onKeyDown={handleScrollKeyDown}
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
                    const isPk = pkColumns.includes(c);
                    return (
                      <div
                        key={`${ci}-${c}`}
                        className="relative flex h-[var(--density-row-height)] items-center gap-1 border-r border-grid-border px-[var(--density-pad-x)] text-left font-medium text-foreground/90 select-none last:border-r-0"
                        title={isPk ? `${c}（主键列，已有行不可修改）` : c}
                      >
                        {isPk && (
                          <LockIcon
                            className="size-3 shrink-0 text-warning"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{c}</span>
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
                              rows.slice(0, 200).map((r) => r[ci] ?? null),
                            );
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="absolute inset-y-0 -right-1 z-10 w-2.5 cursor-col-resize after:absolute after:inset-y-1 after:left-1 after:w-0.5 after:rounded-full after:bg-transparent hover:after:bg-primary-accent/70"
                        />
                      </div>
                    );
                  })}
                </div>

                <Virtuoso
                  customScrollParent={scrollEl ?? undefined}
                  data={rows}
                  itemContent={(ri, row) => {
                    const rowKey = rowKeyOf(row, rowSet.columns, pkColumns);
                    const dirty = dirtyOf(rowKey);
                    const display = displayedRow(row, rowKey);
                    const deleted = dirty?.kind === "delete";
                    const updated = dirty?.kind === "update";
                    const isEven = ri % 2 === 1;
                    const isSelectedRow = selectedRows.has(ri);

                    const rowTintClass = deleted
                      ? "bg-danger-subtle/55"
                      : updated
                        ? "bg-warning-subtle/45"
                        : isSelectedRow
                          ? "bg-primary-subtle/50"
                          : isEven
                            ? "bg-muted/25"
                            : "";

                    return (
                      <div
                        data-row-state={
                          deleted ? "deleted" : updated ? "updated" : "clean"
                        }
                        data-selected-row={isSelectedRow ? "true" : undefined}
                        className={cn(
                          "group grid transition-colors",
                          rowTintClass || "bg-background",
                          deleted && "opacity-75",
                          !deleted &&
                            !updated &&
                            !isSelectedRow &&
                            "hover:bg-primary-subtle/45",
                        )}
                        style={{ gridTemplateColumns }}
                      >
                        {/* 冻结序号列：不透明 bg-background 垫底 + 状态叠层 + 左侧 3px 状态色条 */}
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
                            "sticky left-0 z-10 flex h-[var(--density-row-height)] cursor-pointer items-center justify-end gap-1 border-r border-b border-grid-border border-l-[3px] bg-background px-1.5 font-mono text-[11px] text-muted-foreground/85 tabular-nums select-none",
                            deleted
                              ? "border-l-danger"
                              : updated
                                ? "border-l-warning"
                                : isSelectedRow
                                  ? "border-l-primary-accent font-semibold text-primary-accent"
                                  : "border-l-transparent",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "pointer-events-none absolute inset-0 transition-colors",
                              rowTintClass,
                              !deleted &&
                                !updated &&
                                !isSelectedRow &&
                                "group-hover:bg-primary-subtle/45",
                            )}
                          />
                          <span className="relative z-10">{ri + 1}</span>
                          {rowKey && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (submitting) return;
                                onToggleDelete(rowKey);
                              }}
                              aria-label={deleted ? "撤销删除" : "删除行"}
                              title={deleted ? "撤销删除" : "删除行"}
                              className={cn(
                                "relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
                                deleted
                                  ? "text-primary-accent opacity-100 hover:bg-primary-subtle"
                                  : "text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-danger-subtle hover:text-danger-foreground",
                              )}
                            >
                              {deleted ? (
                                <Undo2Icon className="size-3" strokeWidth={2} />
                              ) : (
                                <Trash2Icon
                                  className="size-3"
                                  strokeWidth={1.75}
                                />
                              )}
                            </button>
                          )}
                        </div>

                        {display.map((cell, ci) => {
                          const column = rowSet.columns[ci];
                          const isEditing =
                            editing?.rowKey === rowKey &&
                            editing.column === column;
                          const isCellDirty = Boolean(
                            updated && dirty && column in dirty.values,
                          );
                          const isPk = pkColumns.includes(column);
                          const isFocused =
                            focusedCell?.rowKey === rowKey &&
                            focusedCell?.column === column;

                          return (
                            <div
                              key={ci}
                              tabIndex={rowKey && !deleted ? 0 : -1}
                              data-dirty-cell={isCellDirty ? "true" : undefined}
                              onClick={(e) => {
                                selectRow(ri, {
                                  ctrlOrMeta: e.metaKey || e.ctrlKey,
                                  shift: e.shiftKey,
                                });
                                if (rowKey) {
                                  const nextRef = { rowKey, column };
                                  setFocusedCell(nextRef);
                                  if (inspectorOpen) {
                                    setInspectedCell(nextRef);
                                  }
                                }
                              }}
                              onContextMenu={() => {
                                ensureRowSelectedForContextMenu(ri);
                                if (rowKey) {
                                  setFocusedCell({ rowKey, column });
                                }
                              }}
                              onDoubleClick={() => {
                                if (!rowKey || deleted) return;
                                beginEdit(rowKey, column, cell);
                              }}
                              onKeyDown={(e) => {
                                if (isEditing || !rowKey || deleted) return;
                                if (e.key === "F2" || e.key === "Enter") {
                                  e.preventDefault();
                                  beginEdit(rowKey, column, cell);
                                }
                              }}
                              title={cell ?? "NULL"}
                              className={cn(
                                "relative flex h-[var(--density-row-height)] items-center overflow-hidden border-r border-b border-grid-border px-[var(--density-pad-x)] outline-none last:border-r-0",
                                !rowKey && "cursor-not-allowed opacity-40",
                                isPk && rowKey && "text-muted-foreground/95",
                                isCellDirty && "bg-warning-subtle/85",
                                isFocused &&
                                  !isEditing &&
                                  "ring-1 ring-inset ring-primary-accent/75",
                              )}
                            >
                              {isEditing && editing ? (
                                renderCellEditor(editing)
                              ) : (
                                <>
                                  <GridCellValue value={cell} deleted={deleted} />
                                  {isCellDirty && (
                                    <span
                                      aria-hidden="true"
                                      className="pointer-events-none absolute top-1 right-1 size-[5px] rounded-full bg-warning"
                                    />
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  }}
                />

                {/* 新增草稿行：末尾追加，填值即成为 insert dirty */}
                {insertDrafts.map((insert, draftIdx) => {
                  const flatRi = rows.length + draftIdx;
                  const isSelectedRow = selectedRows.has(flatRi);
                  return (
                    <div
                      key={insert.rowKey}
                      data-row-state="inserted"
                      data-selected-row={isSelectedRow ? "true" : undefined}
                      className={cn(
                        "group grid transition-colors",
                        isSelectedRow
                          ? "bg-primary-subtle/50"
                          : "bg-success-subtle/45",
                      )}
                      style={{ gridTemplateColumns }}
                    >
                      <div
                        onClick={(e) =>
                          selectRow(flatRi, {
                            ctrlOrMeta: e.metaKey || e.ctrlKey,
                            shift: e.shiftKey,
                          })
                        }
                        onContextMenu={() =>
                          ensureRowSelectedForContextMenu(flatRi)
                        }
                        className={cn(
                          "sticky left-0 z-10 flex h-[var(--density-row-height)] cursor-pointer items-center justify-end gap-1 border-r border-b border-grid-border border-l-[3px] bg-background px-1.5 font-mono text-[11px] font-semibold text-success-foreground select-none",
                          isSelectedRow
                            ? "border-l-primary-accent"
                            : "border-l-success",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute inset-0",
                            isSelectedRow
                              ? "bg-primary-subtle/50"
                              : "bg-success-subtle/45",
                          )}
                        />
                        <span className="relative z-10">+</span>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (submitting) return;
                            onToggleDelete(insert.rowKey);
                          }}
                          aria-label="移除新增行"
                          title="移除新增行"
                          className="relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-danger-subtle hover:text-danger-foreground disabled:pointer-events-none disabled:opacity-45"
                        >
                          <Trash2Icon className="size-3" strokeWidth={1.75} />
                        </button>
                      </div>
                      {rowSet.columns.map((column, ci) => {
                        const value = insert.values[column] ?? null;
                        const isEditing =
                          editing?.rowKey === insert.rowKey &&
                          editing.column === column;
                        const isFilled =
                          column in insert.values &&
                          insert.values[column] !== null;
                        const isFocused =
                          focusedCell?.rowKey === insert.rowKey &&
                          focusedCell?.column === column;

                        return (
                          <div
                            key={ci}
                            tabIndex={0}
                            data-dirty-cell={isFilled ? "true" : undefined}
                            onClick={(e) => {
                              selectRow(flatRi, {
                                ctrlOrMeta: e.metaKey || e.ctrlKey,
                                shift: e.shiftKey,
                              });
                              const nextRef = { rowKey: insert.rowKey, column };
                              setFocusedCell(nextRef);
                              if (inspectorOpen) {
                                setInspectedCell(nextRef);
                              }
                            }}
                            onContextMenu={() => {
                              ensureRowSelectedForContextMenu(flatRi);
                              setFocusedCell({ rowKey: insert.rowKey, column });
                            }}
                            onDoubleClick={() =>
                              beginEdit(insert.rowKey, column, value)
                            }
                            onKeyDown={(e) => {
                              if (isEditing) return;
                              if (e.key === "F2" || e.key === "Enter") {
                                e.preventDefault();
                                beginEdit(insert.rowKey, column, value);
                              }
                            }}
                            title={
                              value ??
                              "NULL（未填值的新增列提交时按表默认值 DEFAULT 处理）"
                            }
                            className={cn(
                              "relative flex h-[var(--density-row-height)] items-center overflow-hidden border-r border-b border-grid-border px-[var(--density-pad-x)] outline-none last:border-r-0",
                              isFilled && "bg-success-subtle/75",
                              isFocused &&
                                !isEditing &&
                                "ring-1 ring-inset ring-primary-accent/75",
                            )}
                          >
                            {isEditing && editing ? (
                              renderCellEditor(editing)
                            ) : (
                              <>
                                <GridCellValue value={value} />
                                {isFilled && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute top-1 right-1 size-[5px] rounded-full bg-success"
                                  />
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}

                {/* 表格末尾：新增行按钮（保留精确 "+ 新增行" 文案以兼容单测） */}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    if (submitting) return;
                    onAddRow();
                  }}
                  className="flex h-[var(--density-row-height)] w-full items-center gap-1.5 border-b border-grid-border px-3 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-primary-subtle/40 hover:text-primary-accent disabled:pointer-events-none disabled:opacity-45"
                >
                  + 新增行
                </button>
              </div>
            </div>
          </ContextMenuTrigger>

          <ContextMenuContent className="w-56">
            <ContextMenuItem
              disabled={!focusedCell}
              onSelect={() => openInspectorForCell(focusedCell)}
            >
              <PanelRightIcon className="size-3.5" strokeWidth={1.75} />
              在检查器中查看 / 编辑
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!focusedCell}
              onSelect={copyFocusedCell}
            >
              <CopyIcon className="size-3.5" strokeWidth={1.75} />
              复制单元格
            </ContextMenuItem>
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
          </ContextMenuContent>
        </ContextMenu>

        {inspectedResolution && (
          <CellInspector
            column={inspectedResolution.column}
            value={inspectedResolution.value}
            row={inspectedResolution.row}
            columns={rowSet.columns}
            constraints={constraints}
            overlay={useOverlayInspector}
            editable={inspectedResolution.canEdit}
            readOnlyReason={inspectedResolution.readOnlyReason}
            cellKey={`${inspectedResolution.rowKey}:${inspectedResolution.column}`}
            onApplyValue={(nextVal) =>
              onCellEdit(
                inspectedResolution.rowKey,
                inspectedResolution.column,
                nextVal,
              )
            }
            onClose={() => setInspectorOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
