//! PostgreSQL 表编辑参数化 SQL 构造（列类型感知绑定与白名单 CAST）。
//!
//! 从 `postgres.rs` 拆分以控制单文件体量：对 `text`/`varchar`/`char` 等文本列
//! 保持纯文本绑定（保留 `"007"` 前导零与列长校验），对 `bool`/`uuid`/`date`/
//! `timestamp`/`timestamptz`/`numeric`/`int*`/`float*`/`json`/`jsonb` 等类型使用
//! 静态白名单 `CAST($n AS <type>)`。

use std::collections::HashMap;

use crate::{parse_filter_value, quote_pg_ident, FilterValue, TableEdit};

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum PgEditBind {
    Text(String),
    Fallback(FilterValue),
}

/// 根据 PostgreSQL `format_type` 返回需要显式 `CAST($n AS <type>)` 的白名单静态类型名。
/// 文本类（`text`/`varchar`/`char`/`bpchar`/`name`/`citext`）返回 `None`，直接按文本绑定，
/// 既保留 `"007"` 前导零又保留列长校验（`CAST(... AS varchar(n))` 会静默截断）。
pub(crate) fn pg_cast_type(data_type: &str) -> Option<&'static str> {
    let lower = data_type.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if matches!(lower.as_str(), "text" | "name" | "citext")
        || lower == "character varying"
        || lower.starts_with("character varying(")
        || lower == "varchar"
        || lower.starts_with("varchar(")
        || lower == "character"
        || lower.starts_with("character(")
        || lower == "char"
        || lower.starts_with("char(")
        || lower == "bpchar"
        || lower.starts_with("bpchar(")
    {
        return None;
    }
    match lower.as_str() {
        "boolean" | "bool" => Some("boolean"),
        "smallint" | "int2" => Some("smallint"),
        "integer" | "int" | "int4" => Some("integer"),
        "bigint" | "int8" => Some("bigint"),
        "real" | "float4" => Some("real"),
        "double precision" | "float8" => Some("double precision"),
        "uuid" => Some("uuid"),
        "date" => Some("date"),
        "json" => Some("json"),
        "jsonb" => Some("jsonb"),
        "inet" => Some("inet"),
        "cidr" => Some("cidr"),
        "macaddr" => Some("macaddr"),
        "macaddr8" => Some("macaddr8"),
        "xml" => Some("xml"),
        "bytea" => Some("bytea"),
        "oid" => Some("oid"),
        "money" => Some("money"),
        "timestamptz" => Some("timestamptz"),
        "timetz" => Some("timetz"),
        _ if lower == "numeric"
            || lower.starts_with("numeric(")
            || lower == "decimal"
            || lower.starts_with("decimal(") =>
        {
            Some("numeric")
        }
        _ if lower == "interval"
            || lower.starts_with("interval ")
            || lower.starts_with("interval(") =>
        {
            Some("interval")
        }
        _ if lower == "timestamp" || lower.starts_with("timestamp") => {
            if lower.contains("with time zone") {
                Some("timestamptz")
            } else {
                Some("timestamp")
            }
        }
        _ if lower == "time" || lower.starts_with("time") => {
            if lower.contains("with time zone") {
                Some("timetz")
            } else {
                Some("time")
            }
        }
        _ => None,
    }
}

fn pg_edit_placeholder_and_bind(
    column: &str,
    raw: &str,
    column_types: &HashMap<&str, &str>,
    binds: &mut Vec<PgEditBind>,
) -> String {
    match column_types.get(column).copied() {
        Some(data_type) => {
            binds.push(PgEditBind::Text(raw.to_string()));
            let idx = binds.len();
            match pg_cast_type(data_type) {
                Some(cast) => format!("CAST(${idx} AS {cast})"),
                None => format!("${idx}"),
            }
        }
        None => {
            binds.push(PgEditBind::Fallback(parse_filter_value(raw)));
            format!("${}", binds.len())
        }
    }
}

/// 根据目标表列类型生成 PostgreSQL 参数化 DML 与绑定值。
pub(crate) fn build_pg_edit_sql(
    edit: &TableEdit,
    table_sql: &str,
    column_types: &HashMap<&str, &str>,
) -> Option<(String, Vec<PgEditBind>)> {
    let mut binds: Vec<PgEditBind> = Vec::new();
    match edit {
        TableEdit::Insert { values } => {
            if values.is_empty() {
                return None;
            }
            let columns = values
                .iter()
                .map(|cell| quote_pg_ident(&cell.column))
                .collect::<Vec<_>>()
                .join(", ");
            let placeholders = values
                .iter()
                .map(|cell| match &cell.value {
                    None => "NULL".to_string(),
                    Some(raw) => {
                        pg_edit_placeholder_and_bind(&cell.column, raw, column_types, &mut binds)
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            Some((
                format!("INSERT INTO {table_sql} ({columns}) VALUES ({placeholders})"),
                binds,
            ))
        }
        TableEdit::Update { pk, changes } => {
            if pk.is_empty() || changes.is_empty() {
                return None;
            }
            let set_clause = changes
                .iter()
                .map(|cell| {
                    let col = quote_pg_ident(&cell.column);
                    match &cell.value {
                        None => format!("{col} = NULL"),
                        Some(raw) => {
                            let ph = pg_edit_placeholder_and_bind(
                                &cell.column,
                                raw,
                                column_types,
                                &mut binds,
                            );
                            format!("{col} = {ph}")
                        }
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            let where_clause = pk
                .iter()
                .map(|cell| {
                    let col = quote_pg_ident(&cell.column);
                    match &cell.value {
                        None => format!("{col} IS NULL"),
                        Some(raw) => {
                            let ph = pg_edit_placeholder_and_bind(
                                &cell.column,
                                raw,
                                column_types,
                                &mut binds,
                            );
                            format!("{col} = {ph}")
                        }
                    }
                })
                .collect::<Vec<_>>()
                .join(" AND ");
            Some((
                format!("UPDATE {table_sql} SET {set_clause} WHERE {where_clause}"),
                binds,
            ))
        }
        TableEdit::Delete { pk } => {
            if pk.is_empty() {
                return None;
            }
            let where_clause = pk
                .iter()
                .map(|cell| {
                    let col = quote_pg_ident(&cell.column);
                    match &cell.value {
                        None => format!("{col} IS NULL"),
                        Some(raw) => {
                            let ph = pg_edit_placeholder_and_bind(
                                &cell.column,
                                raw,
                                column_types,
                                &mut binds,
                            );
                            format!("{col} = {ph}")
                        }
                    }
                })
                .collect::<Vec<_>>()
                .join(" AND ");
            Some((
                format!("DELETE FROM {table_sql} WHERE {where_clause}"),
                binds,
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EditCell;

    #[test]
    fn pg_cast_type_preserves_text_and_maps_typed_columns() {
        assert_eq!(pg_cast_type("text"), None);
        assert_eq!(pg_cast_type("character varying(50)"), None);
        assert_eq!(pg_cast_type("character(5)"), None);
        assert_eq!(pg_cast_type("boolean"), Some("boolean"));
        assert_eq!(pg_cast_type("smallint"), Some("smallint"));
        assert_eq!(pg_cast_type("integer"), Some("integer"));
        assert_eq!(pg_cast_type("bigint"), Some("bigint"));
        assert_eq!(pg_cast_type("real"), Some("real"));
        assert_eq!(pg_cast_type("double precision"), Some("double precision"));
        assert_eq!(pg_cast_type("numeric(10,2)"), Some("numeric"));
        assert_eq!(pg_cast_type("uuid"), Some("uuid"));
        assert_eq!(pg_cast_type("date"), Some("date"));
        assert_eq!(
            pg_cast_type("timestamp(6) without time zone"),
            Some("timestamp")
        );
        assert_eq!(
            pg_cast_type("timestamp with time zone"),
            Some("timestamptz")
        );
        assert_eq!(pg_cast_type("json"), Some("json"));
        assert_eq!(pg_cast_type("jsonb"), Some("jsonb"));
    }

    #[test]
    fn build_pg_edit_sql_preserves_leading_zeros_and_casts_typed_columns() {
        let mut types = HashMap::new();
        types.insert("id", "uuid");
        types.insert("code", "character varying(10)");
        types.insert("active", "boolean");
        types.insert("amount", "numeric(10,2)");

        let edit = TableEdit::Insert {
            values: vec![
                EditCell {
                    column: "id".to_string(),
                    value: Some("550e8400-e29b-41d4-a716-446655440000".to_string()),
                },
                EditCell {
                    column: "code".to_string(),
                    value: Some("007".to_string()),
                },
                EditCell {
                    column: "active".to_string(),
                    value: Some("true".to_string()),
                },
                EditCell {
                    column: "amount".to_string(),
                    value: Some("12.30".to_string()),
                },
            ],
        };
        let (sql, binds) = build_pg_edit_sql(&edit, "\"public\".\"items\"", &types).unwrap();
        assert_eq!(
            sql,
            "INSERT INTO \"public\".\"items\" (\"id\", \"code\", \"active\", \"amount\") \
             VALUES (CAST($1 AS uuid), $2, CAST($3 AS boolean), CAST($4 AS numeric))"
        );
        assert_eq!(
            binds,
            vec![
                PgEditBind::Text("550e8400-e29b-41d4-a716-446655440000".to_string()),
                PgEditBind::Text("007".to_string()),
                PgEditBind::Text("true".to_string()),
                PgEditBind::Text("12.30".to_string()),
            ]
        );
    }
}
