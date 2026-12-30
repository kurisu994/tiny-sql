// DDL 预览拼装（FR-251）：PostgreSQL 由已加载 metadata 重建建表语句。
//
// MySQL 直接走后端 `SHOW CREATE TABLE` 服务端原文，SQLite 走 sqlite_master 原文，
// 都不经过本模块。本模块输出是「重建预览」而非服务端原文：列定义、主键、约束、
// 索引按 information_schema / pg_catalog 已加载数据拼装，注释与表选项不还原。
//
// SQLite 的 ALTER TABLE 只支持 RENAME / ADD COLUMN / DROP COLUMN，改类型、改空性、
// 改默认值都要重建表 —— 这类改动在校验阶段直接拒绝，不生成执行必失败的 SQL。

import {
  buildOrderedMysqlAlterStatements,
  computeMovedMysqlColumnKeys,
  hasMysqlColumnOrderChange,
} from "@/lib/ddl-mysql-order";
import type { ColumnMeta, ConstraintMeta, DriverKind, IndexMeta } from "@/lib/tauri-api";

export { computeMovedMysqlColumnKeys, hasMysqlColumnOrderChange };

/** PG / SQLite 双引号标识符引用（内部双引号双写转义） */
function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * 是否为 SQLite 自动创建的隐式索引。
 *
 * 表定义里的 UNIQUE / PRIMARY KEY 约束会生成 `sqlite_autoindex_<表>_<n>`，
 * 这类索引不能单独 DROP，只能重建表。命名规则由 SQLite 保证。
 */
export function isSqliteImplicitIndex(name: string): boolean {
  return name.trim().toLowerCase().startsWith("sqlite_autoindex_");
}

/** SQLite 的库名即 ATTACH 名，未指定时是主库 main */
function sqliteDatabase(database: string | null | undefined): string {
  return database?.trim() || "main";
}

/** MySQL 反引号标识符引用（内部反引号双写转义） */
function quoteMysqlIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

// === 新建表 SQL 生成（FR-251）===

/** 新建表单列输入 */
export interface CreateTableColumnInput {
  name: string;
  /** 类型文本，须通过 [`isValidDataType`] 白名单格式校验 */
  dataType: string;
  nullable: boolean;
  /** 默认值表达式（空 = 无默认值）；原样拼入 SQL，由 SQL 预览展示给用户确认 */
  defaultValue: string;
  primaryKey: boolean;
  /** MySQL AUTO_INCREMENT（仅数值主键列有意义） */
  autoIncrement: boolean;
}

/** 新建表输入 */
export interface CreateTableInput {
  driver: DriverKind;
  /** MySQL 用于全限定表名 */
  database: string;
  /** PostgreSQL 目标 schema（缺省 public） */
  schema?: string | null;
  table: string;
  columns: CreateTableColumnInput[];
  /** MySQL 表注释 */
  comment?: string;
}

/** 通用 SQL 类型白名单格式（支持多词标准类型、精度/参数、MySQL 修饰词与 PostgreSQL 数组），拒绝注入字符 */
const GENERAL_DATA_TYPE_PATTERN =
  /^(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?(?:double\s+precision|(?:national\s+)?(?:character|char)\s+varying|bit\s+varying|long\s+(?:varbinary|varchar)|(?:unsigned\s+)?big\s+int|interval(?:\s+(?:year|month|day|hour|minute|second)(?:\s+to\s+(?:year|month|day|hour|minute|second))?)?|[a-zA-Z_][a-zA-Z0-9_]*)(?:\s*\(\s*[a-zA-Z0-9_]+(?:\s*,\s*[a-zA-Z0-9_]+)*\s*\))?(?:\s+(?:unsigned|zerofill|binary|ascii|unicode|with\s+time\s+zone|without\s+time\s+zone|character\s+set\s+[a-zA-Z0-9_]+|charset\s+[a-zA-Z0-9_]+|collate\s+[a-zA-Z0-9_]+))*(?:\s*\[\s*\d*\s*\])*$/i;

/** MySQL ENUM/SET 括号后的合法字符集/排序规则修饰词 */
const ENUM_SET_TRAILING_PATTERN =
  /^(?:\s+(?:character\s+set\s+[a-zA-Z0-9_]+|charset\s+[a-zA-Z0-9_]+|collate\s+[a-zA-Z0-9_]+|binary|ascii|unicode))*$/i;

/**
 * 线性校验 MySQL `enum('a', 'b', ...)` / `set('a', 'b', ...)` 字面量列表，
 * 支持单引号双写 `''` 与反斜杠转义 `\'`，拒绝空列表、未闭合引号及括号外注入片段。
 */
function isValidEnumOrSetType(trimmed: string): boolean {
  const head = /^(?:enum|set)\s*\(/i.exec(trimmed);
  if (!head) return false;

  let index = head[0].length;
  let itemCount = 0;
  const len = trimmed.length;

  while (index < len) {
    while (index < len && /\s/.test(trimmed[index])) index += 1;
    // 每一项都必须是以单引号包裹的字符串字面量
    if (index >= len || trimmed[index] !== "'") return false;
    index += 1;

    let closed = false;
    while (index < len) {
      const ch = trimmed[index];
      if (ch === "\\") {
        // MySQL 反斜杠转义：必须存在后续被转义字符
        if (index + 1 >= len) return false;
        index += 2;
        continue;
      }
      if (ch === "'") {
        if (index + 1 < len && trimmed[index + 1] === "'") {
          // SQL 标准双写单引号转义
          index += 2;
          continue;
        }
        index += 1;
        closed = true;
        break;
      }
      index += 1;
    }
    if (!closed) return false;
    itemCount += 1;

    while (index < len && /\s/.test(trimmed[index])) index += 1;
    if (index >= len) return false;
    if (trimmed[index] === ",") {
      index += 1;
      continue;
    }
    if (trimmed[index] === ")") {
      index += 1;
      const tail = trimmed.slice(index);
      return itemCount > 0 && ENUM_SET_TRAILING_PATTERN.test(tail);
    }
    return false;
  }

  return false;
}

/** 类型文本合法性（建表/改表表单用；支持 MySQL enum/set、PG 多词与数组类型，拒绝注入字符） */
export function isValidDataType(dataType: string): boolean {
  const trimmed = dataType.trim();
  if (!trimmed) return false;
  if (/^(?:enum|set)\s*\(/i.test(trimmed)) {
    return isValidEnumOrSetType(trimmed);
  }
  return GENERAL_DATA_TYPE_PATTERN.test(trimmed);
}

/** 新建表表单校验：返回首个错误文案，合法返回 null */
export function validateCreateTable(input: CreateTableInput): string | null {
  if (!input.table.trim()) return "表名不能为空";
  if (input.columns.length === 0) return "至少需要一列";
  for (const column of input.columns) {
    if (!column.name.trim()) return "列名不能为空";
    if (!isValidDataType(column.dataType)) {
      return `列「${column.name}」类型不合法：${column.dataType}`;
    }
  }
  const names = input.columns.map((c) => c.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return "列名不能重复";
  const pkColumns = input.columns.filter((c) => c.primaryKey);
  for (const pk of pkColumns) {
    if (pk.nullable) return `主键列「${pk.name}」必须 NOT NULL`;
  }
  // SQLite 的 AUTOINCREMENT 只能用在单列 INTEGER PRIMARY KEY 上
  if (input.driver === "sqlite") {
    const auto = input.columns.filter((c) => c.autoIncrement);
    for (const column of auto) {
      if (!column.primaryKey || pkColumns.length !== 1) {
        return `列「${column.name}」自增要求它是唯一的主键列`;
      }
      if (normalizeType(column.dataType) !== "integer") {
        return `列「${column.name}」自增要求类型为 INTEGER`;
      }
    }
  }
  return null;
}

/** 转义 SQL 字符串字面量（MySQL 表注释用）：单引号双写 */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * 按 MySQL / PostgreSQL / SQLite 生成 CREATE TABLE SQL（FR-251）。
 * 调用前必须先过 [`validateCreateTable`]；默认值表达式原样拼入（SQL 预览给用户确认）。
 */
export function buildCreateTableSql(input: CreateTableInput): string {
  const mysql = input.driver === "mysql";
  const sqlite = input.driver === "sqlite";
  const quote = mysql ? quoteMysqlIdent : quoteIdent;
  const qualified = qualifiedTable(input);

  const pkColumns = input.columns.filter((c) => c.primaryKey);
  // SQLite 的 AUTOINCREMENT 必须写成列内联的 INTEGER PRIMARY KEY AUTOINCREMENT，
  // 拆到表级 PRIMARY KEY 子句里会语法错误
  const inlinePk =
    sqlite && pkColumns.length === 1 && pkColumns[0].autoIncrement ? pkColumns[0] : null;
  const lines: string[] = [];
  for (const column of input.columns) {
    let line = `  ${quote(column.name.trim())} ${column.dataType.trim()}`;
    if (column === inlinePk) {
      line += " PRIMARY KEY AUTOINCREMENT";
    } else if (!column.nullable) {
      line += " NOT NULL";
    }
    if (column.defaultValue.trim()) line += ` DEFAULT ${column.defaultValue.trim()}`;
    if (mysql && column.autoIncrement) line += " AUTO_INCREMENT";
    lines.push(line);
  }
  if (pkColumns.length > 0 && !inlinePk) {
    lines.push(
      `  PRIMARY KEY (${pkColumns.map((c) => quote(c.name.trim())).join(", ")})`,
    );
  }

  let sql = `CREATE TABLE ${qualified} (\n${lines.join(",\n")}\n)`;
  if (mysql && input.comment?.trim()) {
    sql += ` COMMENT = ${quoteLiteral(input.comment.trim())}`;
  }
  return `${sql};`;
}

/**
 * 由元数据拼装 PostgreSQL 建表预览语句。
 *
 * - 列：类型原样使用 information_schema 完整类型；default 含 nextval 时按原样保留
 *   （serial/identity 由服务端 default 表达式体现）；NOT NULL 按 nullable 输出。
 * - 主键 / 唯一 / CHECK / 外键约束从 pg_constraint 定义文本（`pg_get_constraintdef`）
 *   提取，PRIMARY KEY / UNIQUE 由 columns 列表重建，CHECK / FOREIGN KEY 用 definition。
 * - 非主键索引另起 CREATE INDEX 语句。
 */
export function buildPostgresCreateTablePreview(
  schema: string,
  table: string,
  columns: ColumnMeta[],
  constraints: ConstraintMeta[],
  indexes: IndexMeta[],
): string {
  const lines: string[] = [];
  const qualified = `${quoteIdent(schema)}.${quoteIdent(table)}`;

  for (const column of columns) {
    let line = `  ${quoteIdent(column.name)} ${column.dataType}`;
    if (column.defaultValue !== null) {
      line += ` DEFAULT ${column.defaultValue}`;
    }
    if (!column.nullable) {
      line += " NOT NULL";
    }
    lines.push(line);
  }

  const pk = constraints.find((c) => c.constraintType === "PRIMARY KEY");
  if (pk && pk.columns.length > 0) {
    lines.push(
      `  CONSTRAINT ${quoteIdent(pk.name)} PRIMARY KEY (${pk.columns.map(quoteIdent).join(", ")})`,
    );
  }
  for (const constraint of constraints) {
    if (constraint.constraintType === "UNIQUE" && constraint.columns.length > 0) {
      lines.push(
        `  CONSTRAINT ${quoteIdent(constraint.name)} UNIQUE (${constraint.columns.map(quoteIdent).join(", ")})`,
      );
    } else if (constraint.constraintType === "CHECK" && constraint.reference) {
      lines.push(
        `  CONSTRAINT ${quoteIdent(constraint.name)} ${constraint.reference}`,
      );
    } else if (constraint.constraintType === "FOREIGN KEY" && constraint.reference) {
      lines.push(
        `  CONSTRAINT ${quoteIdent(constraint.name)} ${constraint.reference}`,
      );
    }
  }

  const statements = [`CREATE TABLE ${qualified} (\n${lines.join(",\n")}\n);`];

  const constraintBackedIndexNames = new Set(
    constraints
      .filter((c) => c.constraintType === "PRIMARY KEY" || c.constraintType === "UNIQUE")
      .map((c) => c.name),
  );

  // 非主键/非约束底层索引（PK 与 UNIQUE 约束会自动建同名索引），并跳过空列索引
  for (const index of indexes) {
    if (index.indexType === "PRIMARY") continue;
    if (constraintBackedIndexNames.has(index.name)) continue;
    if (index.columns.length === 0) continue;
    const unique = index.unique ? "UNIQUE " : "";
    const columnList = index.columns.map(quoteIdent).join(", ");
    statements.push(
      `CREATE ${unique}INDEX ${quoteIdent(index.name)} ON ${qualified} (${columnList});`,
    );
  }

  return statements.join("\n\n");
}

/**
 * 由元数据拼装 SQLite 建表预览语句（表结构复制用）。
 *
 * 表结构页展示的 DDL 走 `sqlite_master.sql` 服务端原文，不用本函数。
 * 外键的 `reference` 由 db-driver 统一成 `目标表(列, 列)` 文本，这里解析回
 * 标准 `REFERENCES` 子句；解析不出来的外键直接跳过，不产出半截 SQL。
 */
export function buildSqliteCreateTablePreview(
  table: string,
  columns: ColumnMeta[],
  constraints: ConstraintMeta[],
): string {
  const lines: string[] = [];
  for (const column of columns) {
    let line = `  ${quoteIdent(column.name)} ${column.dataType}`;
    if (!column.nullable) line += " NOT NULL";
    if (column.defaultValue !== null) line += ` DEFAULT ${column.defaultValue}`;
    lines.push(line);
  }

  const pk = constraints.find((c) => c.constraintType === "PRIMARY KEY");
  if (pk && pk.columns.length > 0) {
    lines.push(`  PRIMARY KEY (${pk.columns.map(quoteIdent).join(", ")})`);
  }
  for (const constraint of constraints) {
    if (constraint.constraintType === "UNIQUE" && constraint.columns.length > 0) {
      lines.push(`  UNIQUE (${constraint.columns.map(quoteIdent).join(", ")})`);
    } else if (constraint.constraintType === "FOREIGN KEY" && constraint.reference) {
      const match = constraint.reference.match(/^(.+?)\(([^)]*)\)$/);
      if (!match || constraint.columns.length === 0) continue;
      const target = match[1].trim();
      const targetColumns = match[2]
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (!target || targetColumns.length === 0) continue;
      lines.push(
        `  FOREIGN KEY (${constraint.columns.map(quoteIdent).join(", ")}) ` +
          `REFERENCES ${quoteIdent(target)} (${targetColumns.map(quoteIdent).join(", ")})`,
      );
    }
  }

  return `CREATE TABLE ${quoteIdent(table)} (\n${lines.join(",\n")}\n);`;
}

// === 修改表 SQL 生成（FR-253）===

/** 修改表单中的一列。非主键可改名：MySQL 8+ / PostgreSQL / SQLite 用 RENAME COLUMN，MySQL 5.7 用 CHANGE COLUMN。 */
export interface AlterColumnInput {
  /** 原列名；新增列为 null */
  originName: string | null;
  name: string;
  dataType: string;
  nullable: boolean;
  /** 默认值表达式（空 = 无默认值） */
  defaultValue: string;
}

/** 修改表输入：original 为当前服务端列，columns 为表单目标态 */
export interface AlterTableInput {
  driver: DriverKind;
  /**
   * MySQL 主版本。8 及以上用 `RENAME COLUMN`；
   * 缺省或小于 8 用 `CHANGE COLUMN`（5.7 不认识 RENAME COLUMN）。
   */
  mysqlMajor?: number | null;
  database: string;
  schema?: string | null;
  table: string;
  original: ColumnMeta[];
  columns: AlterColumnInput[];
}

/** 单条 ALTER 的语义分类，便于预览里把危险语句单独成条 */
export type AlterKind =
  | "add"
  | "drop"
  | "modify_type"
  | "set_not_null"
  | "drop_not_null"
  | "set_default"
  | "drop_default"
  | "rename"
  | "reorder";

/** 一条独立 ALTER TABLE 语句 */
export interface AlterStatement {
  kind: AlterKind;
  sql: string;
  /** 改类型 / 丢默认值 / DROP COLUMN / 改空性 */
  dangerous: boolean;
}

function qualifiedTable(input: {
  driver: DriverKind;
  database: string;
  schema?: string | null;
  table: string;
}): string {
  if (input.driver === "mysql") {
    return `${quoteMysqlIdent(input.database)}.${quoteMysqlIdent(input.table.trim())}`;
  }
  if (input.driver === "sqlite") {
    return `${quoteIdent(sqliteDatabase(input.database))}.${quoteIdent(input.table.trim())}`;
  }
  return `${quoteIdent(input.schema?.trim() || "public")}.${quoteIdent(input.table.trim())}`;
}

function normalizeType(dataType: string): string {
  return dataType.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeDefault(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function isPrimaryColumn(column: ColumnMeta): boolean {
  return column.columnKey === "PRI";
}

/** 判断存量列是否完全未改动（未改动列不会生成任何 ALTER 语句） */
function isUnchangedExistingColumn(
  column: AlterColumnInput,
  originals: Map<string, ColumnMeta>,
): boolean {
  if (!column.originName) return false;
  const original = originals.get(column.originName.trim().toLowerCase());
  if (!original) return false;
  return (
    original.name === column.name.trim() &&
    normalizeType(original.dataType) === normalizeType(column.dataType) &&
    original.nullable === column.nullable &&
    normalizeDefault(original.defaultValue) === normalizeDefault(column.defaultValue)
  );
}

/** 修改表单校验：返回首个错误文案，合法返回 null */
export function validateAlterTable(input: AlterTableInput): string | null {
  if (!input.table.trim()) return "表名不能为空";
  if (input.columns.length === 0) return "至少需要一列";
  const originals = new Map(
    input.original.map((item) => [item.name.toLowerCase(), item]),
  );
  const movedMysqlKeys =
    input.driver === "mysql"
      ? computeMovedMysqlColumnKeys(input.original, input.columns)
      : new Set<string>();
  for (const column of input.columns) {
    if (!column.name.trim()) return "列名不能为空";
    const movedMysql =
      column.originName !== null &&
      movedMysqlKeys.has(column.originName.trim().toLowerCase());
    // 完全未修改且未移动的存量列不会拼入任何 ALTER SQL，豁免其服务端原始类型校验
    if (
      (!isUnchangedExistingColumn(column, originals) || movedMysql) &&
      !isValidDataType(column.dataType)
    ) {
      return `列「${column.name}」类型不合法：${column.dataType}`;
    }
    if (
      column.originName &&
      column.originName.trim() !== column.name.trim()
    ) {
      const original = originals.get(column.originName.trim().toLowerCase());
      if (original && isPrimaryColumn(original)) {
        return `不能重命名主键列「${original.name}」`;
      }
    }
  }
  const names = input.columns.map((c) => c.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return "列名不能重复";

  const kept = new Set(
    input.columns
      .filter((c) => c.originName)
      .map((c) => c.originName!.trim().toLowerCase()),
  );
  for (const original of input.original) {
    if (isPrimaryColumn(original) && !kept.has(original.name.toLowerCase())) {
      return `不能删除主键列「${original.name}」`;
    }
  }
  if (input.driver === "sqlite") {
    return validateSqliteAlterTable(input);
  }
  return null;
}

/**
 * SQLite ALTER TABLE 只支持 RENAME / ADD COLUMN / DROP COLUMN。
 * 改类型、改空性、改默认值都要「建新表 + 搬数据 + 换名」，不在本对话框范围内，
 * 这里直接拒绝，避免生成一条执行必然失败的语句。
 */
function validateSqliteAlterTable(input: AlterTableInput): string | null {
  const originals = new Map(
    input.original.map((column) => [column.name.toLowerCase(), column]),
  );
  for (const column of input.columns) {
    if (!column.originName) continue;
    const original = originals.get(column.originName.trim().toLowerCase());
    if (!original) continue;
    if (normalizeType(original.dataType) !== normalizeType(column.dataType)) {
      return `SQLite 不支持修改列类型：「${original.name}」需重建表`;
    }
    if (original.nullable !== column.nullable) {
      return `SQLite 不支持修改列空性：「${original.name}」需重建表`;
    }
    if (normalizeDefault(original.defaultValue) !== normalizeDefault(column.defaultValue)) {
      return `SQLite 不支持修改列默认值：「${original.name}」需重建表`;
    }
  }
  return null;
}

function mysqlColumnDef(
  column: { dataType: string; nullable: boolean; defaultValue: string },
): string {
  let def = column.dataType.trim();
  if (!column.nullable) def += " NOT NULL";
  const defaultValue = normalizeDefault(column.defaultValue);
  if (defaultValue !== null) def += ` DEFAULT ${defaultValue}`;
  return def;
}

/**
 * 从 `SELECT VERSION()` 取 MySQL 主版本。
 * 解析失败返回 null，调用方按 5.7 生成 `CHANGE COLUMN`。
 */
export function mysqlMajorFromVersion(version: string | null | undefined): number | null {
  const match = /^(\d+)/.exec(version?.trim() ?? "");
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isInteger(major) ? major : null;
}

/**
 * 按 MySQL / PostgreSQL / SQLite 生成列级 ALTER 语句序列（FR-253）。
 * 每条危险语义独立成句，不与 ADD COLUMN 合并。调用前须先过 [`validateAlterTable`]。
 */
export function buildAlterTableStatements(input: AlterTableInput): AlterStatement[] {
  const quote = input.driver === "mysql" ? quoteMysqlIdent : quoteIdent;
  const table = qualifiedTable(input);
  // MySQL 检测到列顺序调整或新增列插队时，委托顺序感知引擎生成带 FIRST / AFTER 的最小化语句
  if (
    input.driver === "mysql" &&
    hasMysqlColumnOrderChange(input.original, input.columns)
  ) {
    return buildOrderedMysqlAlterStatements({
      tableSql: table,
      mysqlMajor: input.mysqlMajor,
      original: input.original,
      columns: input.columns,
    });
  }
  const originals = new Map(
    input.original.map((column) => [column.name.toLowerCase(), column]),
  );
  const kept = new Set<string>();
  const adds: AlterStatement[] = [];
  const changes: AlterStatement[] = [];
  const drops: AlterStatement[] = [];

  const push = (
    bucket: AlterStatement[],
    kind: AlterKind,
    clause: string,
    dangerous: boolean,
  ) => {
    bucket.push({
      kind,
      sql: `ALTER TABLE ${table} ${clause};`,
      dangerous,
    });
  };

  for (const column of input.columns) {
    const key = (column.originName ?? column.name).trim().toLowerCase();
    if (!column.originName) {
      if (input.driver === "mysql") {
        push(
          adds,
          "add",
          `ADD COLUMN ${quote(column.name.trim())} ${mysqlColumnDef(column)}`,
          false,
        );
      } else {
        let clause = `ADD COLUMN ${quote(column.name.trim())} ${column.dataType.trim()}`;
        if (!column.nullable) clause += " NOT NULL";
        const defaultValue = normalizeDefault(column.defaultValue);
        if (defaultValue !== null) clause += ` DEFAULT ${defaultValue}`;
        push(adds, "add", clause, false);
      }
      continue;
    }

    const original = originals.get(key);
    if (!original) continue;
    kept.add(key);

    const newName = column.name.trim();
    const renamed = original.name !== newName;
    const typeChanged =
      normalizeType(original.dataType) !== normalizeType(column.dataType);
    const nullChanged = original.nullable !== column.nullable;
    const oldDefault = normalizeDefault(original.defaultValue);
    const newDefault = normalizeDefault(column.defaultValue);
    const defaultChanged = oldDefault !== newDefault;
    // 未知版本也走 CHANGE：5.7 上 RENAME COLUMN 会 1064，而 CHANGE 在 5.7 和 8.0 都能执行。
    const mysqlLegacyRename =
      input.driver === "mysql" &&
      renamed &&
      !isPrimaryColumn(original) &&
      (input.mysqlMajor == null || input.mysqlMajor < 8);

    if (mysqlLegacyRename) {
      const defChanged = typeChanged || nullChanged || defaultChanged;
      push(
        changes,
        "rename",
        `CHANGE COLUMN ${quote(original.name)} ${quote(newName)} ${mysqlColumnDef(column)}`,
        defChanged,
      );
      // 列定义已经写进 CHANGE，不再跟 MODIFY / ALTER COLUMN
      continue;
    }

    if (renamed && !isPrimaryColumn(original)) {
      push(
        changes,
        "rename",
        `RENAME COLUMN ${quote(original.name)} TO ${quote(newName)}`,
        false,
      );
    }

    if (input.driver === "sqlite") {
      // 类型 / 空性 / 默认值的差异已在 validateAlterTable 里拒绝，这里只做 rename + add/drop
      continue;
    }

    if (input.driver === "mysql") {
      if (typeChanged) {
        // 改类型时沿用旧空性与旧默认，避免和改空性/默认混在一句
        push(
          changes,
          "modify_type",
          `MODIFY COLUMN ${quote(column.name.trim())} ${mysqlColumnDef({
            dataType: column.dataType,
            nullable: original.nullable,
            defaultValue: oldDefault ?? "",
          })}`,
          true,
        );
      }
      if (nullChanged) {
        push(
          changes,
          original.nullable ? "set_not_null" : "drop_not_null",
          `MODIFY COLUMN ${quote(column.name.trim())} ${mysqlColumnDef({
            dataType: column.dataType,
            nullable: column.nullable,
            defaultValue: oldDefault ?? "",
          })}`,
          true,
        );
      }
    } else {
      if (typeChanged) {
        push(
          changes,
          "modify_type",
          `ALTER COLUMN ${quote(column.name.trim())} TYPE ${column.dataType.trim()}`,
          true,
        );
      }
      if (nullChanged) {
        push(
          changes,
          original.nullable ? "set_not_null" : "drop_not_null",
          `ALTER COLUMN ${quote(column.name.trim())} ${column.nullable ? "DROP NOT NULL" : "SET NOT NULL"}`,
          true,
        );
      }
    }

    if (defaultChanged) {
      if (newDefault === null) {
        push(
          changes,
          "drop_default",
          `ALTER COLUMN ${quote(column.name.trim())} DROP DEFAULT`,
          true,
        );
      } else {
        push(
          changes,
          "set_default",
          `ALTER COLUMN ${quote(column.name.trim())} SET DEFAULT ${newDefault}`,
          false,
        );
      }
    }
  }

  for (const original of input.original) {
    if (kept.has(original.name.toLowerCase())) continue;
    if (
      input.columns.some(
        (c) => !c.originName && c.name.trim().toLowerCase() === original.name.toLowerCase(),
      )
    ) {
      continue;
    }
    push(drops, "drop", `DROP COLUMN ${quote(original.name)}`, true);
  }

  return [...adds, ...changes, ...drops];
}

/** 将 ALTER 序列拼成预览文本（每条独立成行） */
export function buildAlterTableSql(input: AlterTableInput): string {
  return buildAlterTableStatements(input)
    .map((item) => item.sql)
    .join("\n");
}

// === 索引 / 约束 SQL（FR-253）===

const IDENT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 新建索引输入 */
export interface CreateIndexInput {
  driver: DriverKind;
  database: string;
  schema?: string | null;
  table: string;
  name: string;
  columns: string[];
  unique: boolean;
}

/** 删除索引 / 约束的公共定位 */
export interface DropObjectInput {
  driver: DriverKind;
  database: string;
  schema?: string | null;
  table: string;
  name: string;
}

function validateIdentName(label: string, name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return `${label}不能为空`;
  if (!IDENT_NAME_PATTERN.test(trimmed)) return `${label}不合法：${trimmed}`;
  return null;
}

/** 新建索引校验 */
export function validateCreateIndex(input: CreateIndexInput): string | null {
  const nameError = validateIdentName("索引名", input.name);
  if (nameError) return nameError;
  if (input.columns.length === 0) return "至少选择一列";
  for (const column of input.columns) {
    if (!column.trim()) return "列名不能为空";
    if (!IDENT_NAME_PATTERN.test(column.trim())) {
      return `列名不合法：${column}`;
    }
  }
  return null;
}

/** 按 driver 生成 CREATE INDEX / MySQL ALTER TABLE ADD INDEX */
export function buildCreateIndexSql(input: CreateIndexInput): string {
  const name = input.name.trim();
  if (input.driver === "mysql") {
    const unique = input.unique ? "UNIQUE " : "";
    const cols = input.columns.map((c) => quoteMysqlIdent(c.trim())).join(", ");
    return `ALTER TABLE ${qualifiedTable(input)} ADD ${unique}INDEX ${quoteMysqlIdent(name)} (${cols});`;
  }
  const unique = input.unique ? "UNIQUE " : "";
  const cols = input.columns.map((c) => quoteIdent(c.trim())).join(", ");
  if (input.driver === "sqlite") {
    // SQLite 限定的是索引名而不是表名：ON 后面只能写裸表名
    const qualifiedIndex = `${quoteIdent(sqliteDatabase(input.database))}.${quoteIdent(name)}`;
    return `CREATE ${unique}INDEX ${qualifiedIndex} ON ${quoteIdent(input.table.trim())} (${cols});`;
  }
  return `CREATE ${unique}INDEX ${quoteIdent(name)} ON ${qualifiedTable(input)} (${cols});`;
}

/** 按 driver 生成 DROP INDEX（禁止用于主键） */
export function buildDropIndexSql(input: DropObjectInput): string {
  if (input.driver === "mysql") {
    return `ALTER TABLE ${qualifiedTable(input)} DROP INDEX ${quoteMysqlIdent(input.name.trim())};`;
  }
  if (input.driver === "sqlite") {
    return `DROP INDEX ${quoteIdent(sqliteDatabase(input.database))}.${quoteIdent(input.name.trim())};`;
  }
  const schema = quoteIdent(input.schema?.trim() || "public");
  return `DROP INDEX ${schema}.${quoteIdent(input.name.trim())};`;
}

/**
 * 删除约束：MySQL 外键 / CHECK 走 ALTER TABLE DROP …；
 * UNIQUE 请用 [`buildDropIndexSql`]；PostgreSQL 统一 DROP CONSTRAINT。
 */
export function buildDropConstraintSql(
  input: DropObjectInput & { constraintType: string },
): string {
  const table = qualifiedTable(input);
  if (input.driver === "sqlite") {
    // 只有 CREATE UNIQUE INDEX 建出来的索引能删；表定义里 `c INT UNIQUE` 背后是
    // sqlite_autoindex_*，SQLite 明确拒绝 DROP（"index associated with UNIQUE or
    // PRIMARY KEY constraint cannot be dropped"），只能重建表。
    if (
      input.constraintType.toUpperCase() === "UNIQUE" &&
      !isSqliteImplicitIndex(input.name)
    ) {
      return buildDropIndexSql(input);
    }
    return `-- SQLite 不支持删除 ${input.constraintType} 约束，需要重建表`;
  }
  if (input.driver === "postgresql") {
    return `ALTER TABLE ${table} DROP CONSTRAINT ${quoteIdent(input.name.trim())};`;
  }
  const kind = input.constraintType.toUpperCase();
  if (kind === "FOREIGN KEY") {
    return `ALTER TABLE ${table} DROP FOREIGN KEY ${quoteMysqlIdent(input.name.trim())};`;
  }
  if (kind === "CHECK") {
    return `ALTER TABLE ${table} DROP CHECK ${quoteMysqlIdent(input.name.trim())};`;
  }
  return `ALTER TABLE ${table} DROP INDEX ${quoteMysqlIdent(input.name.trim())}`;
}
