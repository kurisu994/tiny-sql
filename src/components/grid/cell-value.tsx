"use client";

import { BracesIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/** 判断单元格文本是否为纯数值（用于启用 tabular-nums 等宽数字对齐） */
export function isNumericCellValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 32) return false;
  return /^-?\d+(?:\.\d+)?$/.test(trimmed);
}

/** 判断单元格文本是否为布尔字面量 */
export function isBooleanCellValue(value: string): boolean {
  const lower = value.trim().toLowerCase();
  return lower === "true" || lower === "false";
}

/** 判断单元格文本是否为合法 JSON 对象或数组 */
export function isJsonCellValue(value: string): boolean {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 网格单元格值渲染器（Apple Numbers / TablePlus 风格）：
 * - NULL：柔和斜体等宽胶囊（文本保持严格 "NULL"，确保测试与语义一致）
 * - 空字符串 ""：幽灵虚线边框 EMPTY 标记，明确区分 NULL
 * - 布尔值 true / false：柔和语义胶囊
 * - JSON：微缩括号图标提示 + 等宽单行预览
 * - 数值：tabular-nums 等宽数字对齐
 */
export function GridCellValue({
  value,
  deleted = false,
  className,
}: {
  value: string | null;
  deleted?: boolean;
  className?: string;
}) {
  if (value === null) {
    return (
      <span
        data-cell-kind="null"
        className={cn(
          "inline-flex items-center rounded bg-muted/85 px-1.5 py-px font-mono text-[10px] leading-4 italic text-muted-foreground/85 select-none",
          deleted && "line-through",
          className,
        )}
      >
        NULL
      </span>
    );
  }

  if (value === "") {
    return (
      <span
        data-cell-kind="empty"
        className={cn(
          "inline-flex items-center rounded border border-dashed border-border px-1.5 py-px font-mono text-[10px] leading-4 text-muted-foreground/75 select-none",
          deleted && "line-through",
          className,
        )}
      >
        EMPTY
      </span>
    );
  }

  if (isBooleanCellValue(value)) {
    const isTrue = value.trim().toLowerCase() === "true";
    return (
      <span
        data-cell-kind="boolean"
        className={cn(
          "inline-flex items-center rounded-full px-1.5 py-px font-mono text-[11px] leading-4 font-medium",
          isTrue
            ? "bg-success-subtle text-success-foreground"
            : "bg-muted text-muted-foreground",
          deleted && "line-through",
          className,
        )}
      >
        {value}
      </span>
    );
  }

  if (isJsonCellValue(value)) {
    return (
      <span
        data-cell-kind="json"
        className={cn(
          "inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-[11.5px] text-foreground/90",
          deleted && "line-through",
          className,
        )}
      >
        <BracesIcon
          className="size-3 shrink-0 text-info-foreground/80"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="truncate">{value}</span>
      </span>
    );
  }

  if (isNumericCellValue(value)) {
    return (
      <span
        data-cell-kind="number"
        className={cn(
          "block truncate font-mono tabular-nums text-foreground",
          deleted && "line-through",
          className,
        )}
      >
        {value}
      </span>
    );
  }

  return (
    <span
      data-cell-kind="text"
      className={cn("block truncate text-foreground", deleted && "line-through", className)}
    >
      {value}
    </span>
  );
}
