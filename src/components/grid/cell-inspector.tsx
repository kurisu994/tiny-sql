"use client";

import { useEffect, useState } from "react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  Link2Icon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCellDisplay } from "@/lib/cell-inspect";
import { parseForeignKey } from "@/lib/schema-er";
import type { ConstraintMeta } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { isBooleanCellValue, isNumericCellValue } from "@/components/grid/cell-value";

/** 右侧单元格检查器属性 */
export interface CellInspectorProps {
  column: string;
  value: string | null;
  row: (string | null)[];
  columns: string[];
  constraints: ConstraintMeta[];
  /** 主区宽度 < 480px 时自动切换为覆盖式抽屉，避免挤压表格列宽 */
  overlay?: boolean;
  onClose: () => void;
  onOpenForeignKey?: (
    table: string,
    filters: { column: string; value: string }[],
  ) => void;
}

/** 根据单元格原值计算语义类型徽章文案与样式 */
function resolveTypeMeta(
  value: string | null,
  kind: ReturnType<typeof formatCellDisplay>["kind"],
): {
  label: string;
  variant: "muted" | "info" | "success" | "secondary";
} {
  if (kind === "null") return { label: "SQL NULL", variant: "muted" };
  if (kind === "empty") return { label: "空字符串", variant: "muted" };
  if (kind === "json") return { label: "JSON", variant: "info" };
  if (value !== null && isBooleanCellValue(value)) {
    return { label: "布尔值", variant: "success" };
  }
  if (value !== null && isNumericCellValue(value)) {
    return { label: "数值", variant: "secondary" };
  }
  return { label: "文本", variant: "secondary" };
}

/**
 * 响应式右侧单元格检查器抽屉（Apple HIG §4.2）：
 * - 宽主区：内联右侧 `w-80` 面板；
 * - 窄主区（< 480px）：毛玻璃覆盖式抽屉，不挤占数据列宽；
 * - 支持一键复制单元格原文、JSON 格式化预览与单列/复合外键穿透跳转。
 */
export function CellInspector({
  column,
  value,
  row,
  columns,
  constraints,
  overlay = false,
  onClose,
  onOpenForeignKey,
}: CellInspectorProps) {
  const [copied, setCopied] = useState(false);

  // 切换单元格时重置复制反馈状态
  useEffect(() => {
    setCopied(false);
  }, [column, value]);

  const display = formatCellDisplay(value);
  const typeMeta = resolveTypeMeta(value, display.kind);
  const charLength = value !== null ? value.length : 0;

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

  const fkMissingValue =
    fk &&
    !fk.constraint.columns.every((name) => {
      const i = columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
      return i >= 0 && row[i] !== null;
    });

  const canJump = Boolean(fk && value !== null && !fkMissingValue);

  async function handleCopy() {
    const raw = value === null ? "NULL" : display.kind === "json" ? display.text : value;
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  return (
    <aside
      data-slot="cell-inspector"
      data-overlay={overlay ? "true" : "false"}
      aria-label={`单元格检查器：${column}`}
      className={cn(
        "flex w-80 max-w-[85%] shrink-0 flex-col border-l border-border text-xs",
        overlay
          ? "surface-frosted absolute inset-y-0 right-0 z-30 shadow-2xl"
          : "bg-sidebar/55",
      )}
    >
      {/* 头部：列名 + 类型徽章 + 复制 + 关闭 */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="truncate font-mono text-xs font-semibold text-foreground"
            title={column}
          >
            {column}
          </span>
          <Badge variant={typeMeta.variant} size="xs">
            {typeMeta.label}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void handleCopy()}
            aria-label="复制单元格内容"
            className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <>
                <CheckIcon className="size-3 text-success" strokeWidth={2} />
                已复制
              </>
            ) : (
              <>
                <CopyIcon className="size-3" strokeWidth={1.75} />
                复制
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="关闭检查器"
            className="text-muted-foreground hover:text-foreground"
          >
            <XIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      {/* 主体：等宽值滚动预览 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>值预览</span>
          {value !== null && (
            <span className="font-mono tabular-nums">{charLength} 字符</span>
          )}
        </div>

        <div className="min-h-20 flex-1 overflow-auto rounded-lg border border-border bg-card p-2.5 shadow-2xs">
          {display.kind === "null" ? (
            <p className="font-mono text-xs italic text-muted-foreground">
              SQL NULL（无值）
            </p>
          ) : display.kind === "empty" ? (
            <p className="font-mono text-xs text-muted-foreground">
              &quot;&quot;（空字符串，非 NULL）
            </p>
          ) : (
            <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all text-foreground select-text">
              {display.text}
            </pre>
          )}
        </div>

        {/* 外键穿透跳转卡片 */}
        {fk && (
          <div className="rounded-xl border border-border bg-card p-2.5 shadow-2xs">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <Link2Icon className="size-3 text-primary-accent" strokeWidth={1.75} />
              <span>外键引用</span>
              <span className="truncate font-mono text-foreground">
                {fk.parsed.table}.{fk.parsed.columns.join(", ")}
              </span>
            </div>
            {canJump && value !== null ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full justify-between"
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
                <span className="truncate font-mono text-xs">
                  打开引用行 {fk.parsed.table}.{fk.parsed.columns[fk.index]}
                </span>
                <ArrowUpRightIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              </Button>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                当前行存在 NULL 外键列，无法定位引用行。
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
