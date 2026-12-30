// MySQL 列顺序感知 ALTER TABLE 生成模块（FR-253 扩展）
//
// 从 src/lib/ddl.ts 独立拆出以控制单文件体量：
// - 用带权最长递增子序列（LIS）最小化列移动语句数量，优先将主键列锚定在静止骨架，
//   避免对未改动的自增主键列发出 MODIFY COLUMN；
// - 维护服务端实时列序模拟列表，精确计算 FIRST / AFTER `<prev>` 位置子句；
// - 安全保留列注释与 MySQL information_schema 未加引号的字符串/枚举默认值。

import type { AlterColumnInput, AlterKind, AlterStatement } from "@/lib/ddl";
import type { ColumnMeta } from "@/lib/tauri-api";

function quoteMysqlIdent(name: string): string {
  return `\`${name.replace(/`/g, "``")}\``;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function normalizeType(dataType: string): string {
  return dataType.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeDefault(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** MySQL 字符串/枚举/集合/日期时间类类型（information_schema 默认值常不带引号） */
const STRING_LIKE_MYSQL_TYPE =
  /^(?:var)?char\b|^(?:tiny|medium|long)?text\b|^enum\b|^set\b|^date(?:time)?\b|^timestamp\b|^time\b|^year\b/i;

/** 属于 SQL 关键字或时间函数表达式的默认值，绝不能加单引号 */
const SQL_DEFAULT_EXPR_PATTERN =
  /^(?:null|current_timestamp|current_date|current_time|localtime|localtimestamp|now)(?:\s*\(\s*\d*\s*\))?(?:\s+on\s+update\s+.+)?$/i;

/**
 * 规范化 MySQL 列默认值表达式：
 * `information_schema.columns.column_default` 对枚举/字符串列常返回裸字面量（如 `fully_compliant`），
 * 拼回 `MODIFY COLUMN ... DEFAULT` 时若不加引号会报 1064 语法错误；已有引号、NULL、
 * 函数/时间关键字或 MySQL 8 括号表达式 `(expr)` 原样保留。
 */
export function formatMysqlDefaultExpression(
  dataType: string,
  defaultValue: string,
  quoteUnquotedLiteral: boolean,
): string {
  const trimmed = defaultValue.trim();
  if (!quoteUnquotedLiteral || !trimmed) return trimmed;
  if (!STRING_LIKE_MYSQL_TYPE.test(dataType.trim())) return trimmed;
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith("(") && trimmed.endsWith(")")) ||
    /^[bx]'/i.test(trimmed) ||
    SQL_DEFAULT_EXPR_PATTERN.test(trimmed)
  ) {
    return trimmed;
  }
  return quoteLiteral(trimmed);
}

/** 拼装 MySQL 列定义片段（类型 + NOT NULL + DEFAULT + 可选 COMMENT） */
export function formatMysqlColumnDef(
  column: {
    dataType: string;
    nullable: boolean;
    defaultValue: string;
    comment?: string | null;
  },
  quoteUnquotedDefault = false,
): string {
  let def = column.dataType.trim();
  if (!column.nullable) def += " NOT NULL";
  const defaultValue = normalizeDefault(column.defaultValue);
  if (defaultValue !== null) {
    def += ` DEFAULT ${formatMysqlDefaultExpression(column.dataType, defaultValue, quoteUnquotedDefault)}`;
  }
  const comment = column.comment?.trim();
  if (comment) {
    def += ` COMMENT ${quoteLiteral(comment)}`;
  }
  return def;
}

/**
 * 判断 MySQL 改表输入是否存在列顺序调整：
 * 1. 保留存量列的相对顺序相对 `original` 发生变化；
 * 2. 新增列被拖动到了任意保留存量列之前（不再是单纯末尾追加）。
 */
export function hasMysqlColumnOrderChange(
  original: ColumnMeta[],
  columns: AlterColumnInput[],
): boolean {
  const origIndexByKey = new Map(
    original.map((col, idx) => [col.name.toLowerCase(), idx] as const),
  );
  let lastOrigIdx = -1;
  let seenNewColumn = false;

  for (const col of columns) {
    if (!col.originName) {
      seenNewColumn = true;
      continue;
    }
    const idx = origIndexByKey.get(col.originName.trim().toLowerCase());
    if (idx === undefined) continue;
    // 新增列出现在保留列之前，需要显式 FIRST / AFTER 定位
    if (seenNewColumn) return true;
    if (idx < lastOrigIdx) return true;
    lastOrigIdx = idx;
  }
  return false;
}

/**
 * 计算 MySQL 改表中需要显式挪动位置的保留列集合（小写原列名）：
 * 通过带权最长递增子序列（LIS）保留尽可能多的静止列，并将主键列权重设极高以锚定不动，
 * 既最小化 `MODIFY COLUMN` 数量，又防止误触未携带 `AUTO_INCREMENT` 的主键列。
 */
export function computeMovedMysqlColumnKeys(
  original: ColumnMeta[],
  columns: AlterColumnInput[],
): Set<string> {
  const origMetaByKey = new Map(
    original.map((col, idx) => [col.name.toLowerCase(), { col, idx }] as const),
  );
  const kept: Array<{ key: string; origIdx: number; weight: number }> = [];
  for (const column of columns) {
    if (!column.originName) continue;
    const key = column.originName.trim().toLowerCase();
    const info = origMetaByKey.get(key);
    if (!info) continue;
    kept.push({
      key,
      origIdx: info.idx,
      weight: info.col.columnKey === "PRI" ? 10_000 : 1,
    });
  }

  const n = kept.length;
  if (n <= 1) return new Set();

  const dp = new Array<number>(n).fill(0);
  const origSum = new Array<number>(n).fill(0);
  const prev = new Array<number>(n).fill(-1);
  let bestEnd = 0;

  for (let i = 0; i < n; i += 1) {
    dp[i] = kept[i].weight;
    origSum[i] = kept[i].origIdx;
    for (let j = 0; j < i; j += 1) {
      if (kept[j].origIdx < kept[i].origIdx) {
        const candWeight = dp[j] + kept[i].weight;
        const candSum = origSum[j] + kept[i].origIdx;
        if (
          candWeight > dp[i] ||
          (candWeight === dp[i] && candSum < origSum[i])
        ) {
          dp[i] = candWeight;
          origSum[i] = candSum;
          prev[i] = j;
        }
      }
    }
    // 等权时优先保留原下标更靠前的静止骨架，让后方被上拖的列直接生成 AFTER 语句
    if (
      dp[i] > dp[bestEnd] ||
      (dp[i] === dp[bestEnd] && origSum[i] < origSum[bestEnd])
    ) {
      bestEnd = i;
    }
  }

  const stationary = new Set<string>();
  for (let cur = bestEnd; cur !== -1; cur = prev[cur]) {
    stationary.add(kept[cur].key);
  }

  const moved = new Set<string>();
  for (const item of kept) {
    if (!stationary.has(item.key)) {
      moved.add(item.key);
    }
  }
  return moved;
}

/**
 * 在检测到 MySQL 列顺序变化时，按服务端列序状态机生成最小化且位置精确的 ALTER 语句序列。
 */
export function buildOrderedMysqlAlterStatements(params: {
  tableSql: string;
  mysqlMajor?: number | null;
  original: ColumnMeta[];
  columns: AlterColumnInput[];
}): AlterStatement[] {
  const { tableSql, mysqlMajor, original, columns } = params;
  const originals = new Map(
    original.map((col) => [col.name.toLowerCase(), col] as const),
  );
  const movedKeys = computeMovedMysqlColumnKeys(original, columns);
  const keptOriginKeys = new Set<string>();
  const statements: AlterStatement[] = [];

  const push = (kind: AlterKind, clause: string, dangerous: boolean) => {
    statements.push({
      kind,
      sql: `ALTER TABLE ${tableSql} ${clause};`,
      dangerous,
    });
  };

  // 维护当前服务端实时列顺序与列名（随 RENAME / ADD / MODIFY / DROP 演进）
  const simCols: Array<{ key: string; serverName: string }> = original.map(
    (col) => ({
      key: col.name.toLowerCase(),
      serverName: col.name,
    }),
  );

  const serverNameByOrigin = new Map<string, string>(
    original.map((col) => [col.name.toLowerCase(), col.name] as const),
  );

  // 第一阶段：先处理静止保留列的改名、改类型、改空性与改默认值（保证后续 AFTER 引用最新列名）
  for (const column of columns) {
    if (!column.originName) continue;
    const originKey = column.originName.trim().toLowerCase();
    const orig = originals.get(originKey);
    if (!orig) continue;
    keptOriginKeys.add(originKey);
    if (movedKeys.has(originKey)) continue;

    const newName = column.name.trim();
    const renamed = orig.name !== newName;
    const typeChanged =
      normalizeType(orig.dataType) !== normalizeType(column.dataType);
    const nullChanged = orig.nullable !== column.nullable;
    const oldDefault = normalizeDefault(orig.defaultValue);
    const newDefault = normalizeDefault(column.defaultValue);
    const defaultChanged = oldDefault !== newDefault;
    const isPrimary = orig.columnKey === "PRI";
    const legacyRename =
      renamed && !isPrimary && (mysqlMajor == null || mysqlMajor < 8);

    if (legacyRename) {
      const defChanged = typeChanged || nullChanged || defaultChanged;
      push(
        "rename",
        `CHANGE COLUMN ${quoteMysqlIdent(orig.name)} ${quoteMysqlIdent(newName)} ${formatMysqlColumnDef(
          { ...column, comment: orig.comment },
          !defaultChanged,
        )}`,
        defChanged,
      );
      serverNameByOrigin.set(originKey, newName);
      const simEntry = simCols.find((item) => item.key === originKey);
      if (simEntry) simEntry.serverName = newName;
      continue;
    }

    if (renamed && !isPrimary) {
      push(
        "rename",
        `RENAME COLUMN ${quoteMysqlIdent(orig.name)} TO ${quoteMysqlIdent(newName)}`,
        false,
      );
      serverNameByOrigin.set(originKey, newName);
      const simEntry = simCols.find((item) => item.key === originKey);
      if (simEntry) simEntry.serverName = newName;
    }

    if (typeChanged) {
      push(
        "modify_type",
        `MODIFY COLUMN ${quoteMysqlIdent(newName)} ${formatMysqlColumnDef(
          {
            dataType: column.dataType,
            nullable: orig.nullable,
            defaultValue: oldDefault ?? "",
            comment: orig.comment,
          },
          true,
        )}`,
        true,
      );
    }
    if (nullChanged) {
      push(
        orig.nullable ? "set_not_null" : "drop_not_null",
        `MODIFY COLUMN ${quoteMysqlIdent(newName)} ${formatMysqlColumnDef(
          {
            dataType: column.dataType,
            nullable: column.nullable,
            defaultValue: oldDefault ?? "",
            comment: orig.comment,
          },
          true,
        )}`,
        true,
      );
    }
    if (defaultChanged) {
      if (newDefault === null) {
        push(
          "drop_default",
          `ALTER COLUMN ${quoteMysqlIdent(newName)} DROP DEFAULT`,
          true,
        );
      } else {
        push(
          "set_default",
          `ALTER COLUMN ${quoteMysqlIdent(newName)} SET DEFAULT ${newDefault}`,
          false,
        );
      }
    }
  }

  // 第二阶段：按目标顺序逐项落位新增列与被移动的保留列，精确附加 FIRST / AFTER
  let lastPlacedServerName: string | null = null;
  for (let i = 0; i < columns.length; i += 1) {
    const column = columns[i];
    const newName = column.name.trim();
    const posClause =
      lastPlacedServerName === null
        ? "FIRST"
        : `AFTER ${quoteMysqlIdent(lastPlacedServerName)}`;

    if (!column.originName) {
      const isNaturalTail =
        lastPlacedServerName !== null &&
        simCols.length > 0 &&
        simCols[simCols.length - 1].serverName === lastPlacedServerName;
      const clause = isNaturalTail
        ? `ADD COLUMN ${quoteMysqlIdent(newName)} ${formatMysqlColumnDef(column, false)}`
        : `ADD COLUMN ${quoteMysqlIdent(newName)} ${formatMysqlColumnDef(column, false)} ${posClause}`;
      push("add", clause, false);

      const newEntry = { key: `__new_${i}_${newName.toLowerCase()}`, serverName: newName };
      if (lastPlacedServerName === null) {
        simCols.unshift(newEntry);
      } else {
        const anchorIdx = simCols.findIndex(
          (item) => item.serverName === lastPlacedServerName,
        );
        if (anchorIdx >= 0) {
          simCols.splice(anchorIdx + 1, 0, newEntry);
        } else {
          simCols.push(newEntry);
        }
      }
      lastPlacedServerName = newName;
      continue;
    }

    const originKey = column.originName.trim().toLowerCase();
    const orig = originals.get(originKey);
    if (!orig) continue;

    if (!movedKeys.has(originKey)) {
      lastPlacedServerName = serverNameByOrigin.get(originKey) ?? newName;
      continue;
    }

    const renamed = orig.name !== newName;
    const typeChanged =
      normalizeType(orig.dataType) !== normalizeType(column.dataType);
    const nullChanged = orig.nullable !== column.nullable;
    const oldDefault = normalizeDefault(orig.defaultValue);
    const newDefault = normalizeDefault(column.defaultValue);
    const defaultChanged = oldDefault !== newDefault;
    const isPrimary = orig.columnKey === "PRI";
    const legacyRename =
      renamed && !isPrimary && (mysqlMajor == null || mysqlMajor < 8);
    const droppedDefault = defaultChanged && newDefault === null;

    const colDef = formatMysqlColumnDef(
      { ...column, comment: orig.comment },
      !defaultChanged,
    );

    if (legacyRename) {
      const defChanged = typeChanged || nullChanged || defaultChanged;
      push(
        defChanged ? "rename" : "reorder",
        `CHANGE COLUMN ${quoteMysqlIdent(orig.name)} ${quoteMysqlIdent(newName)} ${colDef} ${posClause}`,
        defChanged,
      );
    } else {
      if (renamed && !isPrimary) {
        push(
          "rename",
          `RENAME COLUMN ${quoteMysqlIdent(orig.name)} TO ${quoteMysqlIdent(newName)}`,
          false,
        );
      }
      const kind: AlterKind = typeChanged
        ? "modify_type"
        : nullChanged
          ? orig.nullable
            ? "set_not_null"
            : "drop_not_null"
          : droppedDefault
            ? "drop_default"
            : "reorder";
      push(
        kind,
        `MODIFY COLUMN ${quoteMysqlIdent(newName)} ${colDef} ${posClause}`,
        typeChanged || nullChanged || droppedDefault,
      );
    }

    // 同步模拟表中的列位置与最新列名
    const currentIdx = simCols.findIndex((item) => item.key === originKey);
    if (currentIdx >= 0) {
      simCols.splice(currentIdx, 1);
    }
    const movedEntry = { key: originKey, serverName: newName };
    if (lastPlacedServerName === null) {
      simCols.unshift(movedEntry);
    } else {
      const anchorIdx = simCols.findIndex(
        (item) => item.serverName === lastPlacedServerName,
      );
      if (anchorIdx >= 0) {
        simCols.splice(anchorIdx + 1, 0, movedEntry);
      } else {
        simCols.push(movedEntry);
      }
    }
    serverNameByOrigin.set(originKey, newName);
    lastPlacedServerName = newName;
  }

  // 第三阶段：最后执行删除列
  for (const orig of original) {
    const key = orig.name.toLowerCase();
    if (keptOriginKeys.has(key)) continue;
    if (
      columns.some(
        (c) => !c.originName && c.name.trim().toLowerCase() === key,
      )
    ) {
      continue;
    }
    push("drop", `DROP COLUMN ${quoteMysqlIdent(orig.name)}`, true);
  }

  return statements;
}
