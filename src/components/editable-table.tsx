"use client";

import { useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { LockIcon, RotateCcwIcon, Trash2Icon, Undo2Icon } from "lucide-react";

import { GridCellValue } from "@/components/grid/cell-value";
import { Button } from "@/components/ui/button";
import { useColumnWidths } from "@/hooks/use-column-widths";
import type { RowSet } from "@/lib/tauri-api";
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

/** EditableTable 公开属性契约 */
export interface EditableTableProps {
  rowSet: RowSet;
  connectionId: string;
  pkColumns: string[];
  pendingEdits: PendingEdit[];
  onCellEdit: (rowKey: string, column: string, value: string | null) => void;
  onToggleDelete: (rowKey: string) => void;
  onAddRow: () => void;
}

/**
 * 带主键单表原位编辑表格（Apple Numbers / TablePlus 风格，FR-250）：
 * - 响应全局紧凑/标准密度 Token，配极细 --grid-border 纵横网格线与吸顶表头；
 * - 冻结 60px 序号列完整继承脏行底色并配 3px 左侧语义色条，主键列头带 LockIcon 提示；
 * - 精准单元格级脏标（仅变更单元格加深底色 + 右上角 5px 琥珀角标）；
 * - 零抖动内嵌编辑框，内置鼠标/键盘双可达「置为 NULL」按钮并防止单次编辑重复提交或误把 NULL 改为空串。
 */
export function EditableTable({
  rowSet,
  connectionId,
  pkColumns,
  pendingEdits,
  onCellEdit,
  onToggleDelete,
  onAddRow,
}: EditableTableProps) {
  const { widthOf, customized, startResize, reset } = useColumnWidths(
    connectionId,
    rowSet.columns,
  );
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [focusedCell, setFocusedCell] = useState<{
    rowKey: string;
    column: string;
  } | null>(null);

  const editingRef = useRef<EditingCell | null>(null);
  editingRef.current = editing;
  // 防止 Enter / 点击 NULL 按钮提交后卸载触发 onBlur 二次写回
  const committedRef = useRef(false);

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

  /** 行当前展示值：update dirty 覆盖变更列，其余取行数据 */
  function displayedRow(row: Array<string | null>, rowKey: string | null) {
    if (!rowKey) return row;
    const edit = pendingEdits.find(
      (e) => e.rowKey === rowKey && e.kind === "update",
    );
    if (!edit) return row;
    return row.map((value, index) => {
      const column = rowSet.columns[index];
      return column in edit.values ? edit.values[column] : value;
    });
  }

  function dirtyOf(rowKey: string | null): PendingEdit | undefined {
    if (!rowKey) return undefined;
    return pendingEdits.find((e) => e.rowKey === rowKey);
  }

  /** 双击或 F2 / Enter 进入编辑：delete 行不可编辑；已有行禁止编辑主键列（新增行允许） */
  function beginEdit(
    rowKey: string,
    column: string,
    currentValue: string | null,
  ) {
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

  const rows = rowSet.rows;
  const insertDrafts = pendingEdits.filter((e) => e.kind === "insert");

  return (
    <div data-slot="editable-table" className="flex h-full flex-col bg-background">
      {customized && (
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-sidebar/45 px-3 text-xs">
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
        </div>
      )}

      <div ref={setScrollEl} className="min-h-0 flex-1 overflow-auto">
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
                    onMouseDown={(e) => startResize(ci, e)}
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

              const rowTintClass = deleted
                ? "bg-danger-subtle/55"
                : updated
                  ? "bg-warning-subtle/45"
                  : isEven
                    ? "bg-muted/25"
                    : "";

              return (
                <div
                  data-row-state={
                    deleted ? "deleted" : updated ? "updated" : "clean"
                  }
                  className={cn(
                    "group grid transition-colors",
                    rowTintClass || "bg-background",
                    deleted && "opacity-75",
                    !deleted && !updated && "hover:bg-primary-subtle/45",
                  )}
                  style={{ gridTemplateColumns }}
                >
                  {/* 冻结序号列：不透明 bg-background 垫底 + 状态叠层 + 左侧 3px 状态色条 */}
                  <div
                    className={cn(
                      "sticky left-0 z-10 flex h-[var(--density-row-height)] items-center justify-end gap-1 border-r border-b border-grid-border border-l-[3px] bg-background px-1.5 font-mono text-[11px] text-muted-foreground/85 tabular-nums select-none",
                      deleted
                        ? "border-l-danger"
                        : updated
                          ? "border-l-warning"
                          : "border-l-transparent",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute inset-0 transition-colors",
                        rowTintClass,
                        !deleted && !updated && "group-hover:bg-primary-subtle/45",
                      )}
                    />
                    <span className="relative z-10">{ri + 1}</span>
                    {rowKey && (
                      <button
                        type="button"
                        onClick={() => onToggleDelete(rowKey)}
                        aria-label={deleted ? "撤销删除" : "删除行"}
                        title={deleted ? "撤销删除" : "删除行"}
                        className={cn(
                          "relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
                          deleted
                            ? "text-primary-accent opacity-100 hover:bg-primary-subtle"
                            : "text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-danger-subtle hover:text-danger-foreground",
                        )}
                      >
                        {deleted ? (
                          <Undo2Icon className="size-3" strokeWidth={2} />
                        ) : (
                          <Trash2Icon className="size-3" strokeWidth={1.75} />
                        )}
                      </button>
                    )}
                  </div>

                  {display.map((cell, ci) => {
                    const column = rowSet.columns[ci];
                    const isEditing =
                      editing?.rowKey === rowKey && editing.column === column;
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
                        onClick={() => {
                          if (rowKey) setFocusedCell({ rowKey, column });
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
          {insertDrafts.map((insert) => (
            <div
              key={insert.rowKey}
              data-row-state="inserted"
              className="group grid bg-success-subtle/45 transition-colors"
              style={{ gridTemplateColumns }}
            >
              <div className="sticky left-0 z-10 flex h-[var(--density-row-height)] items-center justify-end gap-1 border-r border-b border-grid-border border-l-[3px] border-l-success bg-background px-1.5 font-mono text-[11px] font-semibold text-success-foreground select-none">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-success-subtle/45"
                />
                <span className="relative z-10">+</span>
                <button
                  type="button"
                  onClick={() => onToggleDelete(insert.rowKey)}
                  aria-label="移除新增行"
                  title="移除新增行"
                  className="relative z-10 inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-danger-subtle hover:text-danger-foreground"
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
                  column in insert.values && insert.values[column] !== null;
                const isFocused =
                  focusedCell?.rowKey === insert.rowKey &&
                  focusedCell?.column === column;

                return (
                  <div
                    key={ci}
                    tabIndex={0}
                    data-dirty-cell={isFilled ? "true" : undefined}
                    onClick={() =>
                      setFocusedCell({ rowKey: insert.rowKey, column })
                    }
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
          ))}

          {/* 表格末尾：新增行按钮（保留精确 "+ 新增行" 文案以兼容单测） */}
          <button
            type="button"
            onClick={onAddRow}
            className="flex h-[var(--density-row-height)] w-full items-center gap-1.5 border-b border-grid-border px-3 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-primary-subtle/40 hover:text-primary-accent"
          >
            + 新增行
          </button>
        </div>
      </div>
    </div>
  );
}
