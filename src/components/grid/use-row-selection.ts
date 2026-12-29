"use client";

import { useCallback, useEffect, useState } from "react";

export interface RowSelectionModifiers {
  ctrlOrMeta?: boolean;
  shift?: boolean;
}

export interface UseRowSelectionResult {
  selectedRows: ReadonlySet<number>;
  anchorRow: number | null;
  selectRow: (ri: number, modifiers?: RowSelectionModifiers) => void;
  ensureRowSelectedForContextMenu: (ri: number) => void;
  selectAll: () => void;
  clearSelection: () => void;
  orderedSelectedIndices: (fallbackRow?: number | null) => number[];
}

/**
 * 网格多行选择状态 Hook（支持单选、Cmd/Ctrl 多选、Shift 连选与 Cmd/Ctrl+A 全选）。
 */
export function useRowSelection(rowCount: number): UseRowSelectionResult {
  const [selectedRows, setSelectedRows] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const [anchorRow, setAnchorRow] = useState<number | null>(null);

  const clearSelection = useCallback(() => {
    setSelectedRows(new Set());
    setAnchorRow(null);
  }, []);

  // 行数变化（如结果集替换或增删草稿行）时重置选择，防止越界残留
  useEffect(() => {
    clearSelection();
  }, [rowCount, clearSelection]);

  const selectRow = useCallback(
    (ri: number, modifiers?: RowSelectionModifiers) => {
      if (ri < 0 || ri >= rowCount) return;

      if (modifiers?.shift) {
        const anchor = anchorRow !== null && anchorRow < rowCount ? anchorRow : ri;
        const start = Math.min(anchor, ri);
        const end = Math.max(anchor, ri);
        const next = new Set<number>();
        for (let i = start; i <= end; i += 1) {
          next.add(i);
        }
        setSelectedRows(next);
        if (anchorRow === null || anchorRow >= rowCount) {
          setAnchorRow(ri);
        }
        return;
      }

      if (modifiers?.ctrlOrMeta) {
        setSelectedRows((prev) => {
          const next = new Set(prev);
          if (next.has(ri)) {
            next.delete(ri);
          } else {
            next.add(ri);
          }
          return next;
        });
        setAnchorRow(ri);
        return;
      }

      setSelectedRows(new Set([ri]));
      setAnchorRow(ri);
    },
    [anchorRow, rowCount],
  );

  const ensureRowSelectedForContextMenu = useCallback(
    (ri: number) => {
      if (ri < 0 || ri >= rowCount) return;
      setSelectedRows((prev) => {
        if (prev.has(ri)) return prev;
        return new Set([ri]);
      });
      setAnchorRow((prevAnchor) => {
        // 若此前已是多选且包含当前行，保持原锚点不变
        return selectedRows.has(ri) ? prevAnchor : ri;
      });
    },
    [rowCount, selectedRows],
  );

  const selectAll = useCallback(() => {
    if (rowCount <= 0) {
      clearSelection();
      return;
    }
    const next = new Set<number>();
    for (let i = 0; i < rowCount; i += 1) {
      next.add(i);
    }
    setSelectedRows(next);
    setAnchorRow(0);
  }, [clearSelection, rowCount]);

  const orderedSelectedIndices = useCallback(
    (fallbackRow?: number | null): number[] => {
      const valid = Array.from(selectedRows)
        .filter((i) => i >= 0 && i < rowCount)
        .sort((a, b) => a - b);
      if (valid.length > 0) return valid;
      if (fallbackRow != null && fallbackRow >= 0 && fallbackRow < rowCount) {
        return [fallbackRow];
      }
      return [];
    },
    [rowCount, selectedRows],
  );

  return {
    selectedRows,
    anchorRow,
    selectRow,
    ensureRowSelectedForContextMenu,
    selectAll,
    clearSelection,
    orderedSelectedIndices,
  };
}
