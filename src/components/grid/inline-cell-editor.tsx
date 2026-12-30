"use client";

import { ChevronDownIcon } from "lucide-react";

import type { ColumnEnumSpec } from "@/lib/column-enum";

/** 编码枚举选项值，彻底避免枚举字符串本身与 SQL NULL 占位发生值碰撞 */
const NULL_OPTION_TOKEN = "null";

function encodeEnumOption(value: string): string {
  return `v:${value}`;
}

function decodeEnumOption(encoded: string): string | null {
  if (encoded === NULL_OPTION_TOKEN) return null;
  return encoded.startsWith("v:") ? encoded.slice(2) : encoded;
}

export interface InlineCellEditorProps {
  column: string;
  draft: string;
  initialValue: string | null;
  /** 若当前列为枚举列，提供有序候选值与可空性；否则走常规文本输入框 */
  enumSpec: ColumnEnumSpec | null;
  onDraftChange: (nextDraft: string) => void;
  onCommitValue: (valueOverride?: string) => void;
  onCommitNull: () => void;
  onCommitBlur: () => void;
  onCancel: () => void;
}

/**
 * 表格原位单元格编辑器（从 EditableTable 抽离以控制单文件体量）：
 * - 枚举列渲染贴合行高的原生 `<select>` 下拉（选中即提交写回，支持 `NULL` 与历史非候选值兜底）；
 * - 普通列保持等宽 `<input>` + 右侧 `NULL` 快捷按钮，支持 Enter / Shift+Enter / Esc。
 */
export function InlineCellEditor({
  column,
  draft,
  initialValue,
  enumSpec,
  onDraftChange,
  onCommitValue,
  onCommitNull,
  onCommitBlur,
  onCancel,
}: InlineCellEditorProps) {
  if (enumSpec) {
    const isCurrentNull = initialValue === null;
    const currentEncoded = isCurrentNull
      ? NULL_OPTION_TOKEN
      : encodeEnumOption(draft);
    const hasLegacyOutOfListValue =
      !isCurrentNull && !enumSpec.options.includes(draft);

    return (
      <div
        className="absolute inset-0 z-10 flex items-center bg-background ring-2 ring-inset ring-primary-accent"
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          onCommitBlur();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      >
        <div className="relative flex h-full min-w-0 flex-1 items-center">
          <select
            autoFocus
            aria-label={`选择 ${column} 枚举值`}
            value={currentEncoded}
            title="选择枚举值即保存 · Esc 取消"
            onChange={(e) => {
              const decoded = decodeEnumOption(e.target.value);
              if (decoded === null) {
                if (enumSpec.nullable) {
                  onCommitNull();
                }
                return;
              }
              onCommitValue(decoded);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && e.shiftKey && enumSpec.nullable) {
                e.preventDefault();
                onCommitNull();
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (isCurrentNull) {
                  if (enumSpec.nullable) onCommitNull();
                  else onCancel();
                } else {
                  onCommitValue(draft);
                }
              }
            }}
            className="h-full w-full appearance-none bg-transparent pr-5 pl-1.5 font-mono text-[length:var(--density-grid-font-size)] text-foreground outline-none"
          >
            {enumSpec.nullable ? (
              <option value={NULL_OPTION_TOKEN}>NULL</option>
            ) : isCurrentNull ? (
              <option value={NULL_OPTION_TOKEN} disabled>
                请选择…
              </option>
            ) : null}
            {hasLegacyOutOfListValue && (
              <option value={encodeEnumOption(draft)} disabled>
                {draft === "" ? '""（当前值）' : `${draft}（当前值）`}
              </option>
            )}
            {enumSpec.options.map((opt) => (
              <option key={opt} value={encodeEnumOption(opt)}>
                {opt === "" ? '""（空串）' : opt}
              </option>
            ))}
          </select>
          <ChevronDownIcon
            className="pointer-events-none absolute right-1 size-3 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </div>
        {enumSpec.nullable && (
          <button
            type="button"
            aria-label="置为 NULL"
            title="置为 SQL NULL (Shift+Enter)"
            onClick={onCommitNull}
            className="mr-1 shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            NULL
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0 z-10 flex items-center bg-background ring-2 ring-inset ring-primary-accent"
      onBlur={(e) => {
        // 焦点仍在当前编辑容器内（如 Tab 移到「置为 NULL」按钮）时不触发提交与卸载
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        onCommitBlur();
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        autoFocus
        defaultValue={draft}
        title="Enter 保存 · Shift+Enter 置为 NULL · Esc 取消"
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && e.shiftKey) {
            e.preventDefault();
            onCommitNull();
          } else if (e.key === "Enter") {
            e.preventDefault();
            onCommitValue();
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent px-1.5 font-mono text-[length:var(--density-grid-font-size)] text-foreground outline-none"
      />
      <button
        type="button"
        aria-label="置为 NULL"
        title="置为 SQL NULL (Shift+Enter)"
        onClick={onCommitNull}
        className="mr-1 shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-none font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        NULL
      </button>
    </div>
  );
}
