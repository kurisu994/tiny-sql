import type { DriverKind } from "@/lib/tauri-api";

/** MySQL 常用数据类型候选（下拉预选，同时允许自由输入并由白名单兜底） */
export const MYSQL_TYPES = [
  "int",
  "bigint",
  "varchar(255)",
  "text",
  "decimal(10, 2)",
  "datetime",
  "timestamp",
  "date",
  "json",
  "tinyint(1)",
] as const;

/** PostgreSQL 常用数据类型候选 */
export const PG_TYPES = [
  "integer",
  "bigint",
  "character varying(255)",
  "text",
  "numeric(10, 2)",
  "timestamp without time zone",
  "timestamp with time zone",
  "date",
  "boolean",
  "jsonb",
] as const;

/** SQLite 常用声明类型候选（亲和性由声明名推导） */
export const SQLITE_TYPES = [
  "INTEGER",
  "TEXT",
  "REAL",
  "NUMERIC",
  "BLOB",
  "BOOLEAN",
  "DATETIME",
  "DATE",
] as const;

/** 返回指定方言的常用数据类型清单 */
export function typeOptionsForDriver(driver: DriverKind): readonly string[] {
  if (driver === "mysql") return MYSQL_TYPES;
  if (driver === "sqlite") return SQLITE_TYPES;
  return PG_TYPES;
}

/** 返回指定方言默认主键列类型（SQLite AUTOINCREMENT 严格要求 INTEGER） */
export function defaultIdType(driver: DriverKind): string {
  if (driver === "mysql") return "int";
  if (driver === "sqlite") return "INTEGER";
  return "integer";
}
