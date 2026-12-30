// 列枚举候选值解析（MySQL enum(...) 与 PostgreSQL pg_enum）

import type { ColumnMeta } from "@/lib/tauri-api";

/** MySQL ENUM 括号后的合法字符集/排序规则修饰词 */
const ENUM_TRAILING_MODIFIER_PATTERN =
  /^(?:\s+(?:character\s+set\s+[a-zA-Z0-9_]+|charset\s+[a-zA-Z0-9_]+|collate\s+[a-zA-Z0-9_]+|binary|ascii|unicode))*$/i;

/**
 * 线性解析 MySQL `enum('a', 'b', ...)` 类型定义中的枚举候选值：
 * - 正确反转义 SQL 双写单引号 `''` 与反斜杠转义（`\'`、`\\`）；
 * - 刻意忽略多选语义的 `set(...)` 与非枚举类型，解析失败返回 null。
 */
export function parseMysqlEnumValues(dataType: string): string[] | null {
  const trimmed = dataType.trim();
  const head = /^enum\s*\(/i.exec(trimmed);
  if (!head) return null;

  const values: string[] = [];
  let index = head[0].length;
  const len = trimmed.length;

  while (index < len) {
    while (index < len && /\s/.test(trimmed[index])) index += 1;
    if (index >= len || trimmed[index] !== "'") return null;
    index += 1;

    let current = "";
    let closed = false;
    while (index < len) {
      const ch = trimmed[index];
      if (ch === "\\") {
        if (index + 1 >= len) return null;
        current += trimmed[index + 1];
        index += 2;
        continue;
      }
      if (ch === "'") {
        if (index + 1 < len && trimmed[index + 1] === "'") {
          current += "'";
          index += 2;
          continue;
        }
        index += 1;
        closed = true;
        break;
      }
      current += ch;
      index += 1;
    }

    if (!closed) return null;
    values.push(current);

    while (index < len && /\s/.test(trimmed[index])) index += 1;
    if (index >= len) return null;
    if (trimmed[index] === ",") {
      index += 1;
      continue;
    }
    if (trimmed[index] === ")") {
      index += 1;
      const tail = trimmed.slice(index);
      if (!ENUM_TRAILING_MODIFIER_PATTERN.test(tail) || values.length === 0) {
        return null;
      }
      return values;
    }
    return null;
  }

  return null;
}

/** 枚举列的下拉编辑配置 */
export interface ColumnEnumSpec {
  options: string[];
  nullable: boolean;
}

/**
 * 从列元信息提取枚举候选值：
 * 优先使用后端显式提供的 `enumValues`（PostgreSQL `pg_enum`），
 * 其次解析 `dataType` 中的 MySQL `enum(...)`。
 */
export function getColumnEnumSpec(
  columnMeta: ColumnMeta | null | undefined,
): ColumnEnumSpec | null {
  if (!columnMeta) return null;
  if (Array.isArray(columnMeta.enumValues) && columnMeta.enumValues.length > 0) {
    return {
      options: columnMeta.enumValues,
      nullable: columnMeta.nullable,
    };
  }
  const parsed = parseMysqlEnumValues(columnMeta.dataType);
  if (!parsed || parsed.length === 0) return null;
  return {
    options: parsed,
    nullable: columnMeta.nullable,
  };
}
