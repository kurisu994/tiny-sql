// 统一操作目标标识（P0-01）
//
// 用于把表格浏览 Tab、标题栏连接身份胶囊、对比台与高危确认弹窗强绑定到
// 明确的连接 / 数据库 / Schema / 表上下文，防止切换侧栏对象后发生错库读写。

import { connectionEnv, envLabel, isReadOnly } from "@/lib/connection-meta";
import type { ConnectionEnv, DriverKind, StoredConnection } from "@/lib/tauri-api";

/** 操作目标的完整身份描述 */
export interface OperationTarget {
  /** 连接配置 ID（可选，展示型场景允许省略） */
  connectionId?: string | null;
  /** 运行时会话代号（可选，重连后用于识别过期上下文） */
  runtimeSessionId?: string | null;
  /** 连接显示名 */
  connectionName: string;
  /** 数据库方言 */
  driver?: DriverKind;
  /** 环境标签（prod / staging / dev / none） */
  env?: ConnectionEnv;
  /** 目标数据库名 */
  database?: string | null;
  /** 目标 Schema（PostgreSQL 非空，MySQL / SQLite 为 null） */
  schema?: string | null;
  /** 目标表名或视图名 */
  table?: string | null;
  /** 是否处于应用只读保护 */
  readonly?: boolean;
}

/** 从已保存连接与可选作用域构造 OperationTarget。 */
export function createOperationTarget(
  connection: StoredConnection | null | undefined,
  scope?: {
    runtimeSessionId?: string | null;
    database?: string | null;
    schema?: string | null;
    table?: string | null;
  },
): OperationTarget {
  const driver = connection?.driver;
  const schema =
    driver === "postgresql" ? (scope?.schema ?? null) : null;
  return {
    connectionId: connection?.id ?? null,
    runtimeSessionId: scope?.runtimeSessionId ?? null,
    connectionName: connection?.name ?? "未命名连接",
    driver,
    env: connectionEnv(connection),
    database: scope?.database ?? connection?.database ?? null,
    schema,
    table: scope?.table ?? null,
    readonly: isReadOnly(connection),
  };
}

/** 格式化对象路径：database[.schema][.table]（省略空段）。 */
export function formatOperationPath(
  target: Pick<OperationTarget, "database" | "schema" | "table"> | null | undefined,
): string {
  if (!target) return "";
  return [target.database, target.schema, target.table]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(".");
}

/** 格式化人类可读的完整目标摘要（供弹窗标题副文与 Tooltip 使用）。 */
export function formatOperationTarget(
  target: OperationTarget | null | undefined,
): string {
  if (!target) return "";
  const envText = envLabel(target.env);
  const path = formatOperationPath(target);
  const parts = [
    envText ? `[${envText}] ${target.connectionName}` : target.connectionName,
    target.readonly ? "应用只读" : "",
    path,
  ].filter(Boolean);
  return parts.join(" · ");
}

function normalizeScopePart(value: string | null | undefined): string {
  return value ?? "";
}

/** 生成用于去重与缓存边界校验的稳定键（包含 connection / database / schema / table）。 */
export function operationTargetKey(
  target: Pick<OperationTarget, "connectionId" | "database" | "schema" | "table">,
): string {
  return JSON.stringify([
    normalizeScopePart(target.connectionId),
    normalizeScopePart(target.database),
    normalizeScopePart(target.schema),
    normalizeScopePart(target.table),
  ]);
}

/** 判断两个操作目标是否指向同一连接下的同一对象。 */
export function isSameOperationTarget(
  a: Pick<OperationTarget, "connectionId" | "database" | "schema" | "table"> | null | undefined,
  b: Pick<OperationTarget, "connectionId" | "database" | "schema" | "table"> | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    normalizeScopePart(a.connectionId) === normalizeScopePart(b.connectionId) &&
    normalizeScopePart(a.database) === normalizeScopePart(b.database) &&
    normalizeScopePart(a.schema) === normalizeScopePart(b.schema) &&
    normalizeScopePart(a.table) === normalizeScopePart(b.table)
  );
}

/** 判断两个表级目标是否指向同一库/Schema 下的同一张表（用于同会话内 Tab 去重）。 */
export function isSameTableTarget(
  a: Pick<OperationTarget, "database" | "schema" | "table"> | null | undefined,
  b: Pick<OperationTarget, "database" | "schema" | "table"> | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    normalizeScopePart(a.database) === normalizeScopePart(b.database) &&
    normalizeScopePart(a.schema) === normalizeScopePart(b.schema) &&
    normalizeScopePart(a.table) === normalizeScopePart(b.table)
  );
}
