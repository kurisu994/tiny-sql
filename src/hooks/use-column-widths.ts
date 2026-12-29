// 结果表格列宽拖拽与一键自适应 hook（FR-111）
//
// 拖拽表头右缘手柄调整列宽，实时更新并在松手时持久化到 localStorage；
// 双击表头分隔线可按列名与最多 200 行样本自适应列宽（钳位 72..480px）；
// reset 恢复默认等宽布局。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  clampColumnWidth,
  clearColumnWidths,
  columnWidthsKey,
  DEFAULT_COLUMN_WIDTH,
  loadColumnWidths,
  saveColumnWidths,
} from "@/lib/column-widths";

/** 一键自适应列宽下限（px） */
export const AUTO_FIT_MIN_WIDTH = 72;
/** 一键自适应列宽上限（px） */
export const AUTO_FIT_MAX_WIDTH = 480;
/** 一键自适应最多采样的单元格行数 */
const AUTO_FIT_MAX_SAMPLES = 200;
/** 单值宽度估算扫描字符上限（防止超大 JSON 扫描开销） */
const AUTO_FIT_CHAR_SCAN_LIMIT = 120;

/** 估算单行文本的近似像素宽（12px 网格字号，中日韩字符按双宽计） */
function estimateTextWidthPx(text: string): number {
  let width = 0;
  const limit = Math.min(text.length, AUTO_FIT_CHAR_SCAN_LIMIT);
  for (let i = 0; i < limit; i += 1) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") break;
    width += ch.charCodeAt(0) > 0x2e7f ? 13 : 7.4;
  }
  return width;
}

/**
 * 按列名与最多 200 行样本估算最佳列宽并钳位到 72..480px。
 */
export function estimateAutoFitColumnWidth(
  columnName: string,
  sampleValues: readonly (string | null | undefined)[],
): number {
  // 表头留出内边距、排序/主键图标与手柄余量
  let widest = estimateTextWidthPx(columnName) + 44;
  const count = Math.min(sampleValues.length, AUTO_FIT_MAX_SAMPLES);
  for (let i = 0; i < count; i += 1) {
    const raw = sampleValues[i];
    const display = raw === null || raw === undefined ? "NULL" : raw;
    const cellWidth = estimateTextWidthPx(display) + 24;
    if (cellWidth > widest) {
      widest = cellWidth;
      if (widest >= AUTO_FIT_MAX_WIDTH) {
        return AUTO_FIT_MAX_WIDTH;
      }
    }
  }
  return Math.min(
    AUTO_FIT_MAX_WIDTH,
    Math.max(AUTO_FIT_MIN_WIDTH, Math.round(widest)),
  );
}

export interface ColumnWidthsController {
  /** 取某列当前宽度（未自定义时为默认值） */
  widthOf: (index: number) => number;
  /** 是否有自定义列宽（决定「恢复默认」按钮可用性） */
  customized: boolean;
  /** 表头手柄 onMouseDown：开始拖拽 */
  startResize: (index: number, event: React.MouseEvent) => void;
  /** 双击表头分隔线或主动触发：按列名与最多 200 行样本自适应列宽并持久化 */
  autoFitColumn: (
    column: number | string,
    sampleValues: readonly (string | null | undefined)[],
  ) => void;
  /** 恢复默认列宽并清除持久化 */
  reset: () => void;
}

export function useColumnWidths(
  connectionId: string | null,
  columns: string[],
): ColumnWidthsController {
  const storageKey = useMemo(
    () => (connectionId ? columnWidthsKey(connectionId, columns) : null),
    [connectionId, columns],
  );
  const [widths, setWidths] = useState<Record<number, number>>({});
  const dragRef = useRef<{ index: number; startX: number; startWidth: number } | null>(
    null,
  );

  // 结果结构变化时载入对应持久化列宽
  useEffect(() => {
    setWidths(storageKey ? loadColumnWidths(storageKey) : {});
  }, [storageKey]);

  const startResize = useCallback(
    (index: number, event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = {
        index,
        startX: event.clientX,
        startWidth: widths[index] ?? DEFAULT_COLUMN_WIDTH,
      };

      const onMove = (e: MouseEvent) => {
        const drag = dragRef.current;
        if (!drag) return;
        const next = clampColumnWidth(drag.startWidth + (e.clientX - drag.startX));
        setWidths((prev) => ({ ...prev, [drag.index]: next }));
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        dragRef.current = null;
        // 松手才持久化，避免拖拽中高频写 localStorage
        if (storageKey) {
          setWidths((prev) => {
            saveColumnWidths(storageKey, prev);
            return prev;
          });
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [widths, storageKey],
  );

  const autoFitColumn = useCallback(
    (
      column: number | string,
      sampleValues: readonly (string | null | undefined)[],
    ) => {
      const index =
        typeof column === "number" ? column : columns.indexOf(column);
      if (index < 0 || index >= columns.length) return;
      const columnName =
        typeof column === "string" ? column : (columns[index] ?? "");
      const fitted = estimateAutoFitColumnWidth(columnName, sampleValues);
      setWidths((prev) => {
        const next = { ...prev, [index]: fitted };
        if (storageKey) saveColumnWidths(storageKey, next);
        return next;
      });
    },
    [columns, storageKey],
  );

  const widthOf = useCallback(
    (index: number) => widths[index] ?? DEFAULT_COLUMN_WIDTH,
    [widths],
  );

  const reset = useCallback(() => {
    setWidths({});
    if (storageKey) clearColumnWidths(storageKey);
  }, [storageKey]);

  return {
    widthOf,
    customized: Object.keys(widths).length > 0,
    startResize,
    autoFitColumn,
    reset,
  };
}
