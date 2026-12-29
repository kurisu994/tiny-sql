// 结果集多行复制格式化工具（JSON / Markdown 表格 / 方言 INSERT INTO）

import type { DriverKind } from "@/lib/tauri-api";

/**
 * 为结果集列名生成无碰撞的 JSON 对象键名列表：
 * - 唯一列名保持原样；
 * - 仅在出现重复列名时按 `_2`、`_3`… 确定性追加后缀，并避开已占用的键名。
 */
export function buildUniqueColumnKeys(columns: readonly string[]): string[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();

  return columns.map((col) => {
    const seen = (counts.get(col) ?? 0) + 1;
    counts.set(col, seen);

    if (seen === 1 && !used.has(col)) {
      used.add(col);
      return col;
    }

    let suffix = Math.max(2, seen);
    let candidate = `${col}_${suffix}`;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${col}_${suffix}`;
    }
    used.add(candidate);
    return candidate;
  });
}

/**
 * 将选中的多行格式化为 JSON 对象数组字符串：
 * - `null` 保持 JSON `null`；
 * - `""` 保持 JSON `""`；
 * - 重复列名通过 `buildUniqueColumnKeys` 去重。
 */
export function formatRowsAsJson(
  columns: readonly string[],
  rows: readonly (readonly (string | null)[])[],
): string {
  const keys = buildUniqueColumnKeys(columns);
  const objects = rows.map((row) => {
    const obj: Record<string, string | null> = {};
    for (let i = 0; i < keys.length; i += 1) {
      obj[keys[i]] = row[i] ?? null;
    }
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}

/** 将 Markdown 表格单元格内容转义：`|` -> `\|`，换行统一替换为 `<br>` */
function escapeMarkdownCell(text: string): string {
  return text
    .replace(/\|/g, "\\|")
    .replace(/\r\n/g, "<br>")
    .replace(/\r/g, "<br>")
    .replace(/\n/g, "<br>");
}

/**
 * 将选中的多行格式化为 GFM Markdown 表格：
 * - `null` 渲染为 `NULL`；
 * - `""` 渲染为空单元格；
 * - 转义 `|` 并把换行转为 `<br>`。
 */
export function formatRowsAsMarkdown(
  columns: readonly string[],
  rows: readonly (readonly (string | null)[])[],
): string {
  if (columns.length === 0) return "";
  const headerLine = `| ${columns.map(escapeMarkdownCell).join(" | ")} |`;
  const separatorLine = `| ${columns.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map((row) => {
    const cells = columns.map((_, i) => {
      const value = row[i] ?? null;
      if (value === null) return "NULL";
      if (value === "") return "";
      return escapeMarkdownCell(value);
    });
    return `| ${cells.join(" | ")} |`;
  });
  return [headerLine, separatorLine, ...bodyLines].join("\n");
}

/**
 * 按连接方言转义 SQL 标识符：
 * - MySQL 使用反引号 `` `name` ``（内部 `` ` `` 转义为 `` `` ``）；
 * - PostgreSQL / SQLite 使用双引号 `"name"`（内部 `"` 转义为 `""`）。
 */
export function quoteSqlIdentifier(driver: DriverKind, name: string): string {
  if (driver === "mysql") {
    return "`" + name.replace(/`/g, "``") + "`";
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

/**
 * 按连接方言转义 SQL 字面量，严格区分 `NULL` 与空字符串 `''`：
 * - `null` -> `NULL`
 * - `""` -> `''`
 * - MySQL：转义 `\`、`'`、`\0`、`\n`、`\r`、`\x1a`
 * - SQLite：转义 `'` -> `''`（反斜杠按普通字符保留）
 * - PostgreSQL：转义 `'` -> `''`；若含 NUL 字节 `\0`，按 `chr(0)` 拼接以避免字面量非法
 */
export function quoteSqlLiteral(
  driver: DriverKind,
  value: string | null,
): string {
  if (value === null) return "NULL";
  if (value === "") return "''";

  if (driver === "mysql") {
    const escaped = value
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "''")
      .replace(/\0/g, "\\0")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\x1a/g, "\\Z");
    return `'${escaped}'`;
  }

  if (driver === "postgresql" && value.includes("\0")) {
    const parts = value.split("\0");
    const segments: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i].length > 0) {
        segments.push(`'${parts[i].replace(/'/g, "''")}'`);
      }
      if (i < parts.length - 1) {
        segments.push("chr(0)");
      }
    }
    return segments.length > 0 ? segments.join(" || ") : "''";
  }

  return `'${value.replace(/'/g, "''")}'`;
}

export interface FormatInsertSqlOptions {
  driver: DriverKind;
  table?: string | null;
  database?: string | null;
  schema?: string | null;
  columns: readonly string[];
  rows: readonly (readonly (string | null)[])[];
}

/** 构造方言限定的目标表名 */
function formatInsertTarget(options: FormatInsertSqlOptions): string {
  const { driver, table, database, schema } = options;
  const tableName = table?.trim() || "table_name";

  if (driver === "postgresql") {
    const trimmedSchema = schema?.trim();
    return trimmedSchema
      ? `${quoteSqlIdentifier(driver, trimmedSchema)}.${quoteSqlIdentifier(driver, tableName)}`
      : quoteSqlIdentifier(driver, tableName);
  }

  const trimmedDb = database?.trim();
  return trimmedDb
    ? `${quoteSqlIdentifier(driver, trimmedDb)}.${quoteSqlIdentifier(driver, tableName)}`
    : quoteSqlIdentifier(driver, tableName);
}

/**
 * 将选中的多行格式化为按方言转义的 `INSERT INTO` 语句（每行一条语句）。
 */
export function formatRowsAsInsertSql(options: FormatInsertSqlOptions): string {
  const { driver, columns, rows } = options;
  if (columns.length === 0 || rows.length === 0) return "";

  const target = formatInsertTarget(options);
  const colsSql = columns.map((c) => quoteSqlIdentifier(driver, c)).join(", ");

  return rows
    .map((row) => {
      const valsSql = columns
        .map((_, i) => quoteSqlLiteral(driver, row[i] ?? null))
        .join(", ");
      return `INSERT INTO ${target} (${colsSql}) VALUES (${valsSql});`;
    })
    .join("\n");
}

/** 去除常见 SQL 标识符外层引号并还原内部转义 */
function unquoteIdentifierToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length >= 2) {
    if (trimmed.startsWith("`") && trimmed.endsWith("`")) {
      return trimmed.slice(1, -1).replace(/``/g, "`");
    }
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/""/g, '"');
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      return trimmed.slice(1, -1).replace(/\]\]/g, "]");
    }
  }
  return trimmed;
}

/** 读取从 pos 开始的单个 SQL 标识符 token（支持反引号、双引号、方括号或裸标识符） */
function readIdentifierToken(
  sql: string,
  start: number,
): { value: string; next: number } | null {
  let i = start;
  while (i < sql.length && /\s/.test(sql[i])) i += 1;
  if (i >= sql.length) return null;

  const ch = sql[i];
  if (ch === "`" || ch === '"') {
    const quote = ch;
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === quote) {
        if (sql[j + 1] === quote) {
          j += 2;
          continue;
        }
        return {
          value: unquoteIdentifierToken(sql.slice(i, j + 1)),
          next: j + 1,
        };
      }
      j += 1;
    }
    return null;
  }

  if (ch === "[") {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === "]") {
        if (sql[j + 1] === "]") {
          j += 2;
          continue;
        }
        return {
          value: unquoteIdentifierToken(sql.slice(i, j + 1)),
          next: j + 1,
        };
      }
      j += 1;
    }
    return null;
  }

  // 子查询或表达式如 FROM (...) 不视为具体表名
  if (!/[A-Za-z_\u0080-\uffff]/.test(ch)) return null;
  let j = i + 1;
  while (j < sql.length && /[A-Za-z0-9_$\u0080-\uffff]/.test(sql[j])) {
    j += 1;
  }
  return { value: sql.slice(i, j), next: j };
}

/**
 * 轻量级 SQL 目标表名提取器（尽力解析顶层 `SELECT ... FROM [db.]table`）：
 * - 跳过注释、字符串字面量与括号内子查询；
 * - 支持 `db.table` / `schema.table` 与反引号/双引号/方括号引用；
 * - 无法确定单一表名（如子查询或无 `FROM`）时返回 `null`。
 */
export function extractTargetTableFromSql(
  sql: string | null | undefined,
): string | null {
  if (!sql) return null;

  let i = 0;
  let depth = 0;

  while (i < sql.length) {
    const ch = sql[i];

    // 跳过空白
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // 跳过单行注释 -- 或 #
    if ((ch === "-" && sql[i + 1] === "-") || ch === "#") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }

    // 跳过块注释 /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }

    // 跳过单引号字符串
    if (ch === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "\\" && i + 1 < sql.length) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 跳过双引号/反引号/方括号标识符内部，防止把名为 "from" 的列误判为 FROM 关键字
    if (ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === "[") {
      i += 1;
      while (i < sql.length && sql[i] !== "]") i += 1;
      if (i < sql.length) i += 1;
      continue;
    }

    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < sql.length && /[A-Za-z0-9_$]/.test(sql[end])) end += 1;
      const word = sql.slice(i, end).toUpperCase();
      if (depth === 0 && word === "FROM") {
        const first = readIdentifierToken(sql, end);
        if (!first) return null;
        let cursor = first.next;
        while (cursor < sql.length && /\s/.test(sql[cursor])) cursor += 1;
        // 若存在限定前缀 `db.table` / `schema.table` / `catalog.schema.table`，取最后一段表名
        let tableName = first.value;
        while (sql[cursor] === ".") {
          const nextPart = readIdentifierToken(sql, cursor + 1);
          if (!nextPart) break;
          tableName = nextPart.value;
          cursor = nextPart.next;
          while (cursor < sql.length && /\s/.test(sql[cursor])) cursor += 1;
        }
        return tableName || null;
      }
      i = end;
      continue;
    }

    i += 1;
  }

  return null;
}
