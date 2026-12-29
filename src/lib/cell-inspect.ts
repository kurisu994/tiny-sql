// 单元格检查器（FR-273 / R2）：JSON 格式化、语法校验与多行编辑辅助。

/** JSON 草稿检查结果 */
export interface JsonValidationResult {
  /** 是否以 `{` 或 `[` 开头（疑似 JSON） */
  looksLikeJson: boolean;
  /** 当 `looksLikeJson` 为 true 时是否能被 `JSON.parse` 成功解析 */
  valid: boolean;
  /** 解析失败时的错误信息；合法或非 JSON 时为 null */
  error: string | null;
}

/** 格式化单元格只读展示值，JSON 解析失败时保持原文 */
export function formatCellDisplay(value: string | null): {
  kind: "null" | "empty" | "json" | "text";
  text: string;
} {
  if (value === null) return { kind: "null", text: "NULL" };
  if (value === "") return { kind: "empty", text: "（空字符串）" };
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return { kind: "json", text: JSON.stringify(JSON.parse(trimmed), null, 2) };
    } catch {
      // 不是合法 JSON，按原文展示
    }
  }
  return { kind: "text", text: value };
}

/** 实时检测检查器草稿文本是否为疑似 JSON 及语法是否有效 */
export function inspectJsonDraft(text: string): JsonValidationResult {
  const trimmed = text.trim();
  const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!looksLikeJson) {
    return { looksLikeJson: false, valid: false, error: null };
  }
  try {
    JSON.parse(trimmed);
    return { looksLikeJson: true, valid: true, error: null };
  } catch (err) {
    return {
      looksLikeJson: true,
      valid: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 将 JSON 草稿文本美化为 2 空格缩进格式；非合法 JSON 时返回错误 */
export function beautifyJsonDraft(
  text: string,
): { ok: true; formatted: string } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: "内容为空" };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, formatted: JSON.stringify(parsed, null, 2) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
