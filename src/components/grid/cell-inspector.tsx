"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BracesIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  Link2Icon,
  LockIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import {
  beautifyJsonDraft,
  formatCellDisplay,
  inspectJsonDraft,
} from "@/lib/cell-inspect";
import type { ColumnEnumSpec } from "@/lib/column-enum";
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
  /** 若为枚举列，提供下拉候选值与可空性 */
  enumSpec?: ColumnEnumSpec | null;
  /** 主区宽度 < 480px 时自动切换为覆盖式抽屉，避免挤压表格列宽 */
  overlay?: boolean;
  /** 是否允许在检查器中直接编辑并写回 dirty 暂存区 */
  editable?: boolean;
  /** 只读态原因说明（如主键列不可修改、已标记删除、正在提交等） */
  readOnlyReason?: string | null;
  /** 当前单元格唯一键（如 `${rowKey}:${column}`），切换单元格时重置本地草稿 */
  cellKey?: string;
  /** 编辑态写回回调 */
  onApplyValue?: (value: string | null) => void;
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
  isEnumColumn = false,
): {
  label: string;
  variant: "muted" | "info" | "success" | "secondary";
} {
  if (isEnumColumn) return { label: "ENUM", variant: "info" };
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
 * 响应式右侧单元格检查器抽屉（Apple HIG §4.2 / R2）：
 * - 宽主区：内联右侧 `w-80` 面板；
 * - 窄主区（< 480px）：毛玻璃覆盖式抽屉，不挤占数据列宽；
 * - 只读模式：展示格式化预览、一键复制与外键穿透跳转；
 * - 编辑模式：提供多行 `<textarea>`、实时 JSON 语法校验、一键格式化美化与 `置为 NULL`，同步写回 dirty 暂存区。
 */
export function CellInspector({
  column,
  value,
  row,
  columns,
  constraints,
  enumSpec = null,
  overlay = false,
  editable = false,
  readOnlyReason = null,
  cellKey,
  onApplyValue,
  onClose,
  onOpenForeignKey,
}: CellInspectorProps) {
  const canEdit = Boolean(editable && onApplyValue);
  const [copied, setCopied] = useState(false);

  // 本地草稿状态，保证连续输入不丢光标且能区分 SQL NULL 与 ""
  const [draftText, setDraftText] = useState<string>(() => value ?? "");
  const [isNullDraft, setIsNullDraft] = useState<boolean>(() => value === null);
  const lastCellKeyRef = useRef<string | undefined>(cellKey);
  const lastSyncedValueRef = useRef<string | null>(value);

  // 切换单元格或外部值与本地同步快照不一致（如放弃所有草稿）时重同步草稿
  useEffect(() => {
    const keyChanged = lastCellKeyRef.current !== cellKey;
    const externalDiverged = value !== lastSyncedValueRef.current;
    if (keyChanged || externalDiverged) {
      lastCellKeyRef.current = cellKey;
      lastSyncedValueRef.current = value;
      setDraftText(value ?? "");
      setIsNullDraft(value === null);
    }
  }, [cellKey, value]);

  // 切换单元格时重置复制反馈状态
  useEffect(() => {
    setCopied(false);
  }, [cellKey, column, value]);

  const effectiveValue = canEdit ? (isNullDraft ? null : draftText) : value;
  const display = formatCellDisplay(effectiveValue);
  const typeMeta = resolveTypeMeta(
    effectiveValue,
    display.kind,
    Boolean(enumSpec),
  );
  const charLength = effectiveValue !== null ? effectiveValue.length : 0;
  const jsonStatus =
    canEdit && !isNullDraft
      ? inspectJsonDraft(draftText)
      : { looksLikeJson: false, valid: false, error: null };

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

  const canJump = Boolean(
    onOpenForeignKey && fk && effectiveValue !== null && !fkMissingValue,
  );

  async function handleCopy() {
    const raw = canEdit
      ? isNullDraft
        ? "NULL"
        : draftText
      : value === null
        ? "NULL"
        : display.kind === "json"
          ? display.text
          : value;
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  function applyDraftChange(nextValue: string | null) {
    if (!onApplyValue) return;
    lastSyncedValueRef.current = nextValue;
    if (nextValue === null) {
      setIsNullDraft(true);
      setDraftText("");
    } else {
      setIsNullDraft(false);
      setDraftText(nextValue);
    }
    onApplyValue(nextValue);
  }

  function handleBeautifyJson() {
    if (!canEdit || isNullDraft) return;
    const res = beautifyJsonDraft(draftText);
    if (res.ok) {
      applyDraftChange(res.formatted);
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

      {/* 主体：编辑模式为多行文本/JSON 编辑器；只读模式为等宽预览 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{canEdit ? "内联编辑（同步暂存区）" : "值预览"}</span>
          {effectiveValue !== null && (
            <span className="font-mono tabular-nums">{charLength} 字符</span>
          )}
        </div>

        {!canEdit && readOnlyReason && (
          <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <LockIcon className="size-3 shrink-0" strokeWidth={1.75} />
            <span>{readOnlyReason}</span>
          </div>
        )}

        {canEdit ? (
          enumSpec ? (
            <div className="flex flex-col gap-2">
              <NativeSelect
                aria-label="枚举值选择"
                value={isNullDraft ? "null" : `v:${draftText}`}
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw === "null") {
                    if (enumSpec.nullable) applyDraftChange(null);
                    return;
                  }
                  applyDraftChange(raw.startsWith("v:") ? raw.slice(2) : raw);
                }}
                wrapperClassName="w-full"
                className="font-mono text-xs"
              >
                {enumSpec.nullable ? (
                  <option value="null">NULL</option>
                ) : isNullDraft ? (
                  <option value="null" disabled>
                    请选择…
                  </option>
                ) : null}
                {!isNullDraft && !enumSpec.options.includes(draftText) && (
                  <option value={`v:${draftText}`} disabled>
                    {draftText === "" ? '""（当前值）' : `${draftText}（当前值）`}
                  </option>
                )}
                {enumSpec.options.map((opt) => (
                  <option key={opt} value={`v:${opt}`}>
                    {opt === "" ? '""（空串）' : opt}
                  </option>
                ))}
              </NativeSelect>
              {enumSpec.nullable && (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant={isNullDraft ? "secondary" : "outline"}
                    size="xs"
                    onClick={() => applyDraftChange(null)}
                    className="h-6 text-[11px]"
                  >
                    置为 NULL
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isNullDraft || !jsonStatus.valid}
                  onClick={handleBeautifyJson}
                  className="h-6 gap-1 text-[11px]"
                >
                  <BracesIcon className="size-3" strokeWidth={1.75} />
                  格式化 JSON
                </Button>
                <Button
                  type="button"
                  variant={isNullDraft ? "secondary" : "outline"}
                  size="xs"
                  onClick={() => applyDraftChange(null)}
                  className="h-6 text-[11px]"
                >
                  置为 NULL
                </Button>
              </div>

              {jsonStatus.looksLikeJson && (
                <div
                  role="status"
                  className={cn(
                    "flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]",
                    jsonStatus.valid
                      ? "border-success/30 bg-success-subtle/60 text-success-foreground"
                      : "border-danger/30 bg-danger-subtle/60 text-danger-foreground",
                  )}
                >
                  {jsonStatus.valid ? (
                    <>
                      <CheckCircle2Icon
                        className="mt-0.5 size-3.5 shrink-0"
                        strokeWidth={1.75}
                      />
                      <span>JSON 语法有效</span>
                    </>
                  ) : (
                    <>
                      <AlertCircleIcon
                        className="mt-0.5 size-3.5 shrink-0"
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 break-all">
                        JSON 语法错误：{jsonStatus.error}
                      </span>
                    </>
                  )}
                </div>
              )}

              <textarea
                aria-label="单元格编辑区"
                spellCheck={false}
                value={isNullDraft ? "" : draftText}
                placeholder={
                  isNullDraft
                    ? "当前为 SQL NULL（输入内容将转为文本）"
                    : "输入多行文本或 JSON…"
                }
                onChange={(e) => applyDraftChange(e.target.value)}
                className="min-h-40 w-full flex-1 resize-y rounded-lg border border-border bg-card p-2.5 font-mono text-[11.5px] leading-relaxed text-foreground shadow-2xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </>
          )
        ) : (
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
        )}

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
            {canJump && effectiveValue !== null ? (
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
            ) : onOpenForeignKey ? (
              <p className="text-[11px] text-muted-foreground">
                当前行存在 NULL 外键列，无法定位引用行。
              </p>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}
