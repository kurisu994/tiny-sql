// Data Diff 纯逻辑：差异统计、筛选、勾选行 → TableEdit[] 与参数化 DML 预览（FR-261c）。

import type { DataDiffKind, DataDiffResult, DataDiffRow } from "@/lib/api/data-diff";
import type { DriverKind, EditCell, TableEdit } from "@/lib/tauri-api";

export interface DataDiffTargetInfo {
  driver: DriverKind;
  database: string;
  schema?: string | null;
  table: string;
}

export interface DataDiffCounts {
  added: number;
  modified: number;
  deleted: number;
  unchanged: number;
  totalDiffs: number;
}

export interface DataDiffFilter {
  kind?: DataDiffKind | "all";
  search?: string;
}

/** 汇总新增 / 修改 / 删除 / 一致行数。 */
export function summarizeDiffCounts(result: DataDiffResult): DataDiffCounts {
  let added = 0;
  let modified = 0;
  let deleted = 0;
  for (const row of result.rows) {
    if (row.kind === "added") added += 1;
    else if (row.kind === "modified") modified += 1;
    else deleted += 1;
  }
  return {
    added,
    modified,
    deleted,
    unchanged: result.unchangedCount,
    totalDiffs: result.rows.length,
  };
}

/** 按类型与关键字过滤差异行。 */
export function filterDiffRows(
  rows: DataDiffRow[],
  filter: DataDiffFilter,
): DataDiffRow[] {
  const kind = filter.kind ?? "all";
  const keyword = filter.search?.trim().toLowerCase() ?? "";

  return rows.filter((row) => {
    if (kind !== "all" && row.kind !== kind) return false;
    if (!keyword) return true;
    const haystack = [
      ...row.pkValues,
      ...(row.sourceValues ?? []),
      ...(row.destValues ?? []),
    ]
      .filter((v): v is string => v !== null)
      .join("\u0000")
      .toLowerCase();
    return haystack.includes(keyword) || row.key.toLowerCase().includes(keyword);
  });
}

function buildPkCells(pkColumns: string[], pkValues: (string | null)[]): EditCell[] {
  return pkColumns.map((column, idx) => ({
    column,
    value: pkValues[idx] ?? null,
  }));
}

/** 把用户勾选的差异行转为可提交给后端 `db_data_diff_apply` 的 TableEdit 批。 */
export function buildTableEditsFromDiff(
  diff: DataDiffResult,
  selectedKeys: ReadonlySet<string>,
): TableEdit[] {
  const edits: TableEdit[] = [];
  for (const row of diff.rows) {
    if (!selectedKeys.has(row.key)) continue;

    if (row.kind === "added") {
      if (!row.sourceValues) continue;
      const values: EditCell[] = diff.sharedColumns.map((column, idx) => ({
        column,
        value: row.sourceValues?.[idx] ?? null,
      }));
      if (values.length > 0) {
        edits.push({ kind: "insert", values });
      }
      continue;
    }

    if (row.kind === "modified") {
      if (!row.sourceValues || diff.pkColumns.length === 0) continue;
      const pk = buildPkCells(diff.pkColumns, row.pkValues);
      const changes: EditCell[] = row.changedColumns
        .filter((idx) => idx >= 0 && idx < diff.sharedColumns.length)
        .map((idx) => ({
          column: diff.sharedColumns[idx],
          value: row.sourceValues?.[idx] ?? null,
        }));
      if (pk.length > 0 && changes.length > 0) {
        edits.push({ kind: "update", pk, changes });
      }
      continue;
    }

    if (row.kind === "deleted") {
      if (diff.pkColumns.length === 0) continue;
      const pk = buildPkCells(diff.pkColumns, row.pkValues);
      if (pk.length > 0) {
        edits.push({ kind: "delete", pk });
      }
    }
  }
  return edits;
}

function quoteIdent(driver: DriverKind, name: string): string {
  if (driver === "mysql") {
    return `\`${name.replace(/`/g, "``")}\``;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

function qualifiedTable(target: DataDiffTargetInfo): string {
  if (target.driver === "mysql") {
    return `${quoteIdent("mysql", target.database.trim())}.${quoteIdent("mysql", target.table.trim())}`;
  }
  if (target.driver === "sqlite") {
    const db = target.database.trim() || "main";
    return `${quoteIdent("sqlite", db)}.${quoteIdent("sqlite", target.table.trim())}`;
  }
  const schema = target.schema?.trim() || "public";
  return `${quoteIdent("postgresql", schema)}.${quoteIdent("postgresql", target.table.trim())}`;
}

function placeholderAt(driver: DriverKind, index1Based: number): string {
  return driver === "postgresql" ? `$${index1Based}` : "?";
}

function formatEditPreview(edit: TableEdit, target: DataDiffTargetInfo): string | null {
  const tableSql = qualifiedTable(target);
  const params: string[] = [];
  const nextPh = (value: string): string => {
    params.push(value);
    return placeholderAt(target.driver, params.length);
  };

  let sql: string;
  if (edit.kind === "insert") {
    if (edit.values.length === 0) return null;
    const cols = edit.values.map((c) => quoteIdent(target.driver, c.column)).join(", ");
    const vals = edit.values
      .map((c) => (c.value === null ? "NULL" : nextPh(c.value)))
      .join(", ");
    sql = `INSERT INTO ${tableSql} (${cols}) VALUES (${vals});`;
  } else if (edit.kind === "update") {
    if (edit.pk.length === 0 || edit.changes.length === 0) return null;
    const setSql = edit.changes
      .map((c) => {
        const col = quoteIdent(target.driver, c.column);
        return c.value === null ? `${col} = NULL` : `${col} = ${nextPh(c.value)}`;
      })
      .join(", ");
    const whereSql = edit.pk
      .map((c) => {
        const col = quoteIdent(target.driver, c.column);
        return c.value === null ? `${col} IS NULL` : `${col} = ${nextPh(c.value)}`;
      })
      .join(" AND ");
    sql = `UPDATE ${tableSql} SET ${setSql} WHERE ${whereSql};`;
  } else {
    if (edit.pk.length === 0) return null;
    const whereSql = edit.pk
      .map((c) => {
        const col = quoteIdent(target.driver, c.column);
        return c.value === null ? `${col} IS NULL` : `${col} = ${nextPh(c.value)}`;
      })
      .join(" AND ");
    sql = `DELETE FROM ${tableSql} WHERE ${whereSql};`;
  }

  return params.length > 0 ? `${sql} -- params: ${JSON.stringify(params)}` : sql;
}

/** 生成带参数占位的单事务同步 DML 预览文本。 */
export function buildDmlPreview(
  diff: DataDiffResult,
  selectedKeys: ReadonlySet<string>,
  target: DataDiffTargetInfo,
): string {
  const edits = buildTableEditsFromDiff(diff, selectedKeys);
  if (edits.length === 0) {
    return "-- 未勾选任何差异行";
  }
  const statements = edits
    .map((edit) => formatEditPreview(edit, target))
    .filter((line): line is string => line !== null);
  if (statements.length === 0) {
    return "-- 未勾选任何差异行";
  }
  return ["BEGIN;", ...statements, "COMMIT;"].join("\n");
}
