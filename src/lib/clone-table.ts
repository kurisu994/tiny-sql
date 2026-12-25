// 同库复制为新表（FR-272）。

import { buildPostgresCreateTablePreview, buildSqliteCreateTablePreview } from "@/lib/ddl";
import { copyTargetToken } from "@/lib/table-copy";
import type { ColumnMeta, ConstraintMeta, DriverKind, IndexMeta } from "@/lib/tauri-api";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PG_IDENT_MAX_BYTES = 63;
const utf8Encoder = new TextEncoder();

export function quoteMysqlIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

export function isSafeTableName(name: string): boolean {
  return IDENT.test(name.trim());
}

/** 按 UTF-8 字节上限安全截断标识符，避免截断多字节字符或超出 PG 63 字节限制。 */
function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (utf8Encoder.encode(input).length <= maxBytes) return input;
  let bytes = 0;
  let out = "";
  for (const ch of input) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

/** 为同 schema 复制后的 PG 约束或索引分配不撞名的新标识符（≤ 63 字节）。 */
function allocateUniquePgName(
  destTable: string,
  origName: string,
  usedNames: Set<string>,
): string {
  const base = `${destTable}_${origName}`;
  let candidate = truncateUtf8Bytes(base, PG_IDENT_MAX_BYTES);
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate);
    return candidate;
  }
  for (let i = 2; ; i++) {
    const suffix = `_${i}`;
    const prefix = truncateUtf8Bytes(base, PG_IDENT_MAX_BYTES - suffix.length);
    candidate = `${prefix}${suffix}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }
}

const RENAMED_CONSTRAINT_TYPES = new Set([
  "PRIMARY KEY",
  "UNIQUE",
  "CHECK",
  "FOREIGN KEY",
]);

/** 为同 schema PG 复制表重命名显式约束与非主键索引，防止与源表对象重名冲突。 */
function renamePostgresObjectsForClone(
  destTable: string,
  constraints: ConstraintMeta[],
  indexes: IndexMeta[],
): { constraints: ConstraintMeta[]; indexes: IndexMeta[] } {
  // 预留目标表名，避免与新表 relation 撞名
  const usedNames = new Set<string>([destTable]);
  const constraintBackedIndexNames = new Set(
    constraints
      .filter((c) => c.constraintType === "PRIMARY KEY" || c.constraintType === "UNIQUE")
      .map((c) => c.name),
  );

  const renamedConstraints = constraints.map((constraint) => {
    if (!RENAMED_CONSTRAINT_TYPES.has(constraint.constraintType) || !constraint.name.trim()) {
      return constraint;
    }
    return {
      ...constraint,
      name: allocateUniquePgName(destTable, constraint.name, usedNames),
    };
  });

  // 跳过主键与约束同名底层索引以及空列索引后再重命名独立索引
  const renamedIndexes: IndexMeta[] = [];
  for (const index of indexes) {
    if (index.indexType === "PRIMARY") continue;
    if (constraintBackedIndexNames.has(index.name)) continue;
    if (index.columns.length === 0) continue;
    renamedIndexes.push({
      ...index,
      name: allocateUniquePgName(destTable, index.name, usedNames),
    });
  }

  return { constraints: renamedConstraints, indexes: renamedIndexes };
}

/** MySQL LIKE；PG / SQLite 用结构重建并改名（非服务端原文，SQLite 不含索引）。 */
export function buildCloneTableSql(input: {
  driver: DriverKind;
  database: string;
  schema?: string | null;
  sourceTable: string;
  destTable: string;
  columns?: ColumnMeta[];
  constraints?: ConstraintMeta[];
  indexes?: IndexMeta[];
}): string | null {
  const source = input.sourceTable.trim();
  const dest = input.destTable.trim();
  if (!isSafeTableName(source) || !isSafeTableName(dest) || source === dest) {
    return null;
  }
  if (input.driver === "mysql") {
    return `CREATE TABLE ${quoteMysqlIdent(dest)} LIKE ${quoteMysqlIdent(source)};`;
  }
  if (input.driver === "sqlite") {
    if (!input.columns) return null;
    // 索引名在 SQLite 里是库级唯一的，照搬会撞名，复制表不带索引
    return buildSqliteCreateTablePreview(dest, input.columns, input.constraints ?? []);
  }
  const schema = input.schema?.trim() || "public";
  if (!isSafeTableName(schema) || !input.columns) return null;
  const renamed = renamePostgresObjectsForClone(
    dest,
    input.constraints ?? [],
    input.indexes ?? [],
  );
  return buildPostgresCreateTablePreview(
    schema,
    dest,
    input.columns,
    renamed.constraints,
    renamed.indexes,
  );
}

export function cloneConfirmToken(database: string, table: string): string {
  return copyTargetToken(database, table);
}
