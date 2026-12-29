// 表格编辑提交前 DML SQL 预览构造器（仅用于确认弹窗只读审阅）
//
// 按数据库连接方言转义标识符与字面量，与后端单事务提交的 insert / update / delete
// 语义对齐；单次预览默认最多展示 50 条语句，超出部分以注释说明省略条数。

import { quoteSqlIdentifier, quoteSqlLiteral } from "@/lib/grid-copy";
import type { DriverKind } from "@/lib/tauri-api";
import type { PendingEdit } from "@/stores/session-store";

/** 构造表编辑提交前 DML 预览 SQL 的入参 */
export interface BuildPendingEditsSqlPreviewInput {
  driver: DriverKind;
  database?: string | null;
  schema?: string | null;
  table: string;
  pkColumns: readonly string[];
  pendingEdits: readonly PendingEdit[];
  /** 最多展示的语句条数，默认 50 */
  maxStatements?: number;
}

/** 按方言拼装带库 / Schema 限定的目标表名 */
function formatQualifiedTable(
  driver: DriverKind,
  table: string,
  database?: string | null,
  schema?: string | null,
): string {
  const quotedTable = quoteSqlIdentifier(driver, table);
  if (driver === "postgresql") {
    const trimmedSchema = schema?.trim();
    return trimmedSchema
      ? `${quoteSqlIdentifier(driver, trimmedSchema)}.${quotedTable}`
      : quotedTable;
  }
  const trimmedDb = database?.trim();
  return trimmedDb
    ? `${quoteSqlIdentifier(driver, trimmedDb)}.${quotedTable}`
    : quotedTable;
}

/** 从 rowKey 兜底解析主键列值（当 original 缺失某主键字段时使用） */
function parseRowKeyParts(rowKey: string): (string | null)[] {
  return rowKey.split("\u0001").map((raw) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : String(parsed);
    } catch {
      return raw;
    }
  });
}

/** 构造基于显式主键列的 WHERE 条件 */
function buildPkWhereClause(
  driver: DriverKind,
  pkColumns: readonly string[],
  edit: PendingEdit,
): string {
  const fallbackParts = parseRowKeyParts(edit.rowKey);
  return pkColumns
    .map((column, index) => {
      const hasOriginal =
        edit.original !== null && Object.prototype.hasOwnProperty.call(edit.original, column);
      const value = hasOriginal
        ? edit.original![column]
        : (fallbackParts[index] ?? null);
      const ident = quoteSqlIdentifier(driver, column);
      if (value === null) {
        return `${ident} IS NULL`;
      }
      return `${ident} = ${quoteSqlLiteral(driver, value)}`;
    })
    .join(" AND ");
}

/** 为单条 PendingEdit 生成可读 DML 预览语句 */
function formatEditStatement(
  driver: DriverKind,
  target: string,
  pkColumns: readonly string[],
  edit: PendingEdit,
): string {
  if (edit.kind === "insert") {
    // 与 session-store.buildTableEdits 一致：新增行未填值的列按 DEFAULT 处理
    const filled = Object.entries(edit.values).filter(([, value]) => value !== null);
    if (filled.length === 0) {
      return driver === "mysql"
        ? `INSERT INTO ${target} () VALUES ();`
        : `INSERT INTO ${target} DEFAULT VALUES;`;
    }
    const cols = filled.map(([col]) => quoteSqlIdentifier(driver, col)).join(", ");
    const vals = filled.map(([, val]) => quoteSqlLiteral(driver, val)).join(", ");
    return `INSERT INTO ${target} (${cols}) VALUES (${vals});`;
  }

  const whereSql = buildPkWhereClause(driver, pkColumns, edit);

  if (edit.kind === "update") {
    const assignments = Object.entries(edit.values)
      .map(
        ([col, val]) =>
          `${quoteSqlIdentifier(driver, col)} = ${quoteSqlLiteral(driver, val)}`,
      )
      .join(", ");
    return `UPDATE ${target} SET ${assignments} WHERE ${whereSql};`;
  }

  return `DELETE FROM ${target} WHERE ${whereSql};`;
}

/**
 * 为待提交的表格编辑生成按方言转义的 DML SQL 预览文本：
 * - 支持 MySQL（反引号）、PostgreSQL / SQLite（双引号）；
 * - 区分 SQL NULL 与空字符串 `''`；
 * - 超过 `maxStatements` 条时截断并在末尾附 `-- 其余 N 条变更已省略`。
 */
export function buildPendingEditsSqlPreview({
  driver,
  database = null,
  schema = null,
  table,
  pkColumns,
  pendingEdits,
  maxStatements = 50,
}: BuildPendingEditsSqlPreviewInput): string {
  if (pendingEdits.length === 0) return "";

  const limit = Math.max(1, Math.floor(maxStatements));
  const target = formatQualifiedTable(driver, table, database, schema);
  const shown = pendingEdits.slice(0, limit);
  const statements = shown.map((edit) =>
    formatEditStatement(driver, target, pkColumns, edit),
  );

  const omitted = pendingEdits.length - shown.length;
  if (omitted > 0) {
    statements.push(`-- 其余 ${omitted} 条变更已省略`);
  }

  return statements.join("\n");
}
