// 会话与工作台体验纯函数辅助模块：
// 收纳初始库/Schema 挑选、欢迎台 MRU 排序、右键生成 SELECT 语句、耗时格式化与标签批量关闭计算，
// 避免向超大 `session-store.ts` 原位堆砌纯业务逻辑。

import type {
  DatabaseMeta,
  DriverKind,
  SchemaMeta,
  StoredConnection,
} from "@/lib/tauri-api";
import type { QueryTab } from "@/stores/session-store";

/**
 * 打开或重连成功后挑选自动激活并展开的默认数据库。
 *
 * - SQLite：优先 `"main"`，其次首个非临时库（`!db.temporary`）；
 * - PostgreSQL：优先 `db.isCurrent`，其次匹配连接配置的 `database`；
 * - MySQL（及其他默认）：优先匹配连接配置的 `database`，其次 `db.isCurrent`。
 */
export function pickInitialDatabase(
  databases: readonly DatabaseMeta[] | null | undefined,
  connection?: Pick<StoredConnection, "driver" | "database"> | null,
): string | null {
  if (!Array.isArray(databases) || databases.length === 0) return null;

  const driver = connection?.driver;
  const configured = connection?.database?.trim() ?? "";

  if (driver === "sqlite") {
    const mainDb = databases.find((db) => db.name === "main");
    if (mainDb) return mainDb.name;
    const primary = databases.find((db) => !db.temporary);
    return primary?.name ?? null;
  }

  if (driver === "postgresql") {
    const current = databases.find((db) => db.isCurrent);
    if (current) return current.name;
    if (configured) {
      const matched = databases.find((db) => db.name === configured);
      if (matched) return matched.name;
    }
    return null;
  }

  if (configured) {
    const matched = databases.find((db) => db.name === configured);
    if (matched) return matched.name;
  }
  const current = databases.find((db) => db.isCurrent);
  return current?.name ?? null;
}

/**
 * PostgreSQL 选中数据库后挑选自动展开并加载表列表的默认 Schema。
 *
 * 优先级：`isDefault` → `"public"` → 首项 `schemas[0]`。
 */
export function pickInitialSchema(
  schemas: readonly SchemaMeta[] | null | undefined,
): string | null {
  if (!Array.isArray(schemas) || schemas.length === 0) return null;
  const defaultSchema = schemas.find((schema) => schema.isDefault);
  if (defaultSchema) return defaultSchema.name;
  const publicSchema = schemas.find((schema) => schema.name === "public");
  if (publicSchema) return publicSchema.name;
  return schemas[0]?.name ?? null;
}

/**
 * 欢迎台快捷直连 MRU 排序：
 * - 含有效 `lastUsedAt` 的连接按最近使用时间倒序排在最前；
 * - 无 `lastUsedAt`（或时间不可解析）的连接保持原始相对顺序排在其后；
 * - 默认截取前 4 条。
 */
export function sortQuickConnections(
  connections: readonly StoredConnection[],
  limit = 4,
): StoredConnection[] {
  if (connections.length === 0 || limit <= 0) return [];
  const indexed = connections.map((conn, index) => {
    const ts = conn.lastUsedAt ? Date.parse(conn.lastUsedAt) : Number.NaN;
    return {
      conn,
      index,
      hasTs: Number.isFinite(ts),
      ts,
    };
  });
  indexed.sort((a, b) => {
    if (a.hasTs && b.hasTs) {
      if (b.ts !== a.ts) return b.ts - a.ts;
      return a.index - b.index;
    }
    if (a.hasTs) return -1;
    if (b.hasTs) return 1;
    return a.index - b.index;
  });
  return indexed.slice(0, limit).map((item) => item.conn);
}

/** 按方言安全转义单个标识符（MySQL 反引号，PostgreSQL / SQLite 双引号）。 */
export function quoteSqlIdentifier(name: string, driver: DriverKind): string {
  return driver === "mysql"
    ? "`" + name.replace(/`/g, "``") + "`"
    : '"' + name.replace(/"/g, '""') + '"';
}

/** 为对象树右键菜单生成只读 `SELECT` 预览查询语句。 */
export function buildSelectPreviewSql(
  driver: DriverKind,
  target: { database: string; schema: string | null; table: string },
  limit = 100,
): string {
  const q = (ident: string) => quoteSqlIdentifier(ident, driver);
  const qualified =
    driver === "postgresql"
      ? target.schema
        ? `${q(target.schema)}.${q(target.table)}`
        : q(target.table)
      : target.database
        ? `${q(target.database)}.${q(target.table)}`
        : q(target.table);
  return `SELECT * FROM ${qualified} LIMIT ${limit};`;
}

/** 格式化查询耗时，配合等宽数字（tabular-nums）展示。 */
export function formatQueryDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 ms";
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  if (ms >= 10) {
    return `${Math.round(ms)} ms`;
  }
  return `${Math.round(ms * 10) / 10} ms`;
}

/** 计算标签栏「关闭其他」或「关闭右侧」受影响的待关闭标签列表。 */
export function computeTabCloseBatch(
  tabs: readonly QueryTab[],
  mode: "others" | "right",
  anchorTabId: string,
): QueryTab[] {
  const anchorIndex = tabs.findIndex((tab) => tab.id === anchorTabId);
  if (anchorIndex === -1) return [];
  if (mode === "others") {
    return tabs.filter((tab) => tab.id !== anchorTabId);
  }
  return tabs.slice(anchorIndex + 1);
}
