//! SQL dump 导出 / 导入命令（FR-252，v0.4 Week 7）
//!
//! 设计要点：
//! - 导出：表级（或当前 scope 全表）DDL + 分批 INSERT，后端流式写文件，
//!   不经过前端序列化；MySQL DDL 用 `SHOW CREATE TABLE` 原文，PostgreSQL
//!   由元数据完整重建（列 / NOT NULL / 默认值 / PK / UNIQUE / CHECK / FK /
//!   独立 CREATE INDEX，全库导出时将外键延后为尾部 ALTER TABLE 语句），SQLite
//!   取 `sqlite_master.sql` 原文；
//! - 数据按 `browse_table` 分页循环（每页 10000），多行 VALUES 批量 INSERT
//!   （每语句 ≤ 500 行）；字符串单引号双写转义，NULL 写无引号 NULL；
//! - 导入：大文件流式读取 + 方言分号状态机增量分句（复用 FR-243 状态机），
//!   逐条执行，禁止整文件载入内存；失败定位语句序号；
//! - dump 文件本质是写操作集合：导入一次性确认整个文件，不逐条确认。

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufWriter, Read, Write};

use db_driver::{
    ColumnMeta, ConstraintMeta, Driver, DriverError, DriverKind, IndexMeta, MetadataScope,
    TableBrowseQuery,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::commands::query::{driver_of, QueryCommandError};
use crate::state::{ActiveQuery, AppState};

/// dump 导出每页拉取行数（browse_table 上限）。
const DUMP_PAGE_SIZE: usize = 10_000;
/// 单条 INSERT 语句包含的最大行数。
const DUMP_INSERT_BATCH: usize = 500;
/// dump 导入流式读取的块大小（64 KiB）。
const IMPORT_CHUNK_SIZE: usize = 64 * 1024;
/// dump 导入每隔多少条语句主动上报一次进度。
const IMPORT_PROGRESS_STMT_INTERVAL: usize = 25;
/// dump 导入进度事件名。
pub const DUMP_IMPORT_PROGRESS_EVENT: &str = "dump:import-progress";

/// dump 导入进度事件载荷（`dump:import-progress`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpImportProgressPayload {
    /// 导入任务对应的查询 ID，供前端按任务过滤与复用 `db_query_cancel` 取消。
    pub query_id: String,
    /// 已成功执行的 SQL 语句条数。
    pub executed: usize,
    /// 已从文件流式读取的字节数。
    pub bytes_read: u64,
    /// 文件总字节数；读取元信息失败时为 0。
    pub total_bytes: u64,
}

/// dump 导出输入（FR-252）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDumpInput {
    pub database: String,
    pub schema: Option<String>,
    /// 指定表名；None 导出当前 scope 全部 BASE TABLE（视图不导数据）
    pub table: Option<String>,
    pub path: String,
}

/// dump 导出结果（FR-252）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDumpResult {
    /// 导出的表数量
    pub tables: usize,
    /// 导出的数据总行数
    pub rows: usize,
}

/// dump 导入结果（FR-252）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDumpResult {
    /// 成功执行的语句数
    pub executed: usize,
    /// 失败语句序号（1 起；None = 全部成功）
    pub failed_at: Option<usize>,
    /// 失败语句的截断预览（仅展示用，不含参数值）
    pub failed_preview: Option<String>,
}

/// SQL 字符串字面量转义（按方言）：单引号各方言都双写；
/// 反斜杠仅 MySQL 转义（PG / SQLite 里反斜杠是普通字符）。
fn quote_literal(kind: DriverKind, value: &str) -> String {
    match kind {
        DriverKind::MySql => format!("'{}'", value.replace('\\', "\\\\").replace('\'', "''")),
        DriverKind::PostgreSql | DriverKind::Sqlite => format!("'{}'", value.replace('\'', "''")),
    }
}

fn quote_ident(kind: DriverKind, name: &str) -> String {
    match kind {
        DriverKind::MySql => format!("`{}`", name.replace('`', "``")),
        DriverKind::PostgreSql | DriverKind::Sqlite => {
            format!("\"{}\"", name.replace('"', "\"\""))
        }
    }
}

fn ensure_trailing_semicolon(ddl: &str) -> String {
    let trimmed = ddl.trim_end();
    if trimmed.ends_with(';') {
        trimmed.to_string()
    } else {
        format!("{trimmed};")
    }
}

fn qualified_table_ident(kind: DriverKind, scope: &MetadataScope, table: &str) -> String {
    match kind {
        DriverKind::PostgreSql => format!(
            "{}.{}",
            quote_ident(kind, scope.schema.as_deref().unwrap_or("public")),
            quote_ident(kind, table)
        ),
        DriverKind::MySql | DriverKind::Sqlite => quote_ident(kind, table),
    }
}

fn build_drop_table_stmt(kind: DriverKind, scope: &MetadataScope, table: &str) -> String {
    match kind {
        DriverKind::PostgreSql => format!(
            "DROP TABLE IF EXISTS {} CASCADE;",
            qualified_table_ident(kind, scope, table)
        ),
        DriverKind::MySql | DriverKind::Sqlite => {
            format!("DROP TABLE IF EXISTS {};", quote_ident(kind, table))
        }
    }
}

struct PgFullDdl {
    ddl: String,
    deferred_fk_alters: Vec<String>,
}

/// PostgreSQL 完整建表 DDL（列 / NOT NULL / 默认值 / PK / UNIQUE / CHECK / FK / 独立索引）。
///
/// - `defer_foreign_keys = true` 时把 `FOREIGN KEY` 拆成 `deferred_fk_alters`，供多表 dump
///   在所有表创建与数据导入完成后统一追加，规避表字母序导致的建表/插数顺序失败。
/// - 自动跳过与 `PRIMARY KEY` / `UNIQUE` 约束同名的底层索引以及空列索引。
fn build_pg_full_ddl_parts(
    schema: &str,
    table: &str,
    columns: &[ColumnMeta],
    constraints: &[ConstraintMeta],
    indexes: &[IndexMeta],
    defer_foreign_keys: bool,
) -> PgFullDdl {
    let qualified = format!(
        "{}.{}",
        quote_ident(DriverKind::PostgreSql, schema),
        quote_ident(DriverKind::PostgreSql, table)
    );

    let mut lines: Vec<String> = columns
        .iter()
        .map(|column| {
            let mut line = format!(
                "  {} {}",
                quote_ident(DriverKind::PostgreSql, &column.name),
                column.data_type
            );
            if let Some(default) = &column.default_value {
                line += &format!(" DEFAULT {default}");
            }
            if !column.nullable {
                line += " NOT NULL";
            }
            line
        })
        .collect();

    if let Some(pk) = constraints
        .iter()
        .find(|c| c.constraint_type == "PRIMARY KEY" && !c.columns.is_empty())
    {
        let pk_list = pk
            .columns
            .iter()
            .map(|c| quote_ident(DriverKind::PostgreSql, c))
            .collect::<Vec<_>>()
            .join(", ");
        if pk.name.trim().is_empty() {
            lines.push(format!("  PRIMARY KEY ({pk_list})"));
        } else {
            lines.push(format!(
                "  CONSTRAINT {} PRIMARY KEY ({pk_list})",
                quote_ident(DriverKind::PostgreSql, &pk.name)
            ));
        }
    }

    let mut deferred_fk_alters = Vec::new();
    for constraint in constraints {
        match constraint.constraint_type.as_str() {
            "UNIQUE" if !constraint.columns.is_empty() => {
                let cols = constraint
                    .columns
                    .iter()
                    .map(|c| quote_ident(DriverKind::PostgreSql, c))
                    .collect::<Vec<_>>()
                    .join(", ");
                if constraint.name.trim().is_empty() {
                    lines.push(format!("  UNIQUE ({cols})"));
                } else {
                    lines.push(format!(
                        "  CONSTRAINT {} UNIQUE ({cols})",
                        quote_ident(DriverKind::PostgreSql, &constraint.name)
                    ));
                }
            }
            "CHECK" => {
                if let Some(reference) = &constraint.reference {
                    if constraint.name.trim().is_empty() {
                        lines.push(format!("  {reference}"));
                    } else {
                        lines.push(format!(
                            "  CONSTRAINT {} {reference}",
                            quote_ident(DriverKind::PostgreSql, &constraint.name)
                        ));
                    }
                }
            }
            "FOREIGN KEY" => {
                if let Some(reference) = &constraint.reference {
                    if defer_foreign_keys {
                        let alter = if constraint.name.trim().is_empty() {
                            format!("ALTER TABLE {qualified} ADD {reference};")
                        } else {
                            format!(
                                "ALTER TABLE {qualified} ADD CONSTRAINT {} {reference};",
                                quote_ident(DriverKind::PostgreSql, &constraint.name)
                            )
                        };
                        deferred_fk_alters.push(alter);
                    } else if constraint.name.trim().is_empty() {
                        lines.push(format!("  {reference}"));
                    } else {
                        lines.push(format!(
                            "  CONSTRAINT {} {reference}",
                            quote_ident(DriverKind::PostgreSql, &constraint.name)
                        ));
                    }
                }
            }
            _ => {}
        }
    }

    let mut statements = vec![format!(
        "CREATE TABLE {qualified} (\n{}\n);",
        lines.join(",\n")
    )];

    let constraint_backed_names: HashSet<&str> = constraints
        .iter()
        .filter(|c| c.constraint_type == "PRIMARY KEY" || c.constraint_type == "UNIQUE")
        .map(|c| c.name.as_str())
        .collect();

    for index in indexes {
        if index.index_type == "PRIMARY" {
            continue;
        }
        if constraint_backed_names.contains(index.name.as_str()) {
            continue;
        }
        if index.columns.is_empty() {
            continue;
        }
        let unique = if index.unique { "UNIQUE " } else { "" };
        let cols = index
            .columns
            .iter()
            .map(|c| quote_ident(DriverKind::PostgreSql, c))
            .collect::<Vec<_>>()
            .join(", ");
        statements.push(format!(
            "CREATE {unique}INDEX {} ON {qualified} ({cols});",
            quote_ident(DriverKind::PostgreSql, &index.name)
        ));
    }

    PgFullDdl {
        ddl: statements.join("\n\n"),
        deferred_fk_alters,
    }
}

/// PostgreSQL 单表完整建表 DDL（含内联约束与独立 CREATE INDEX，测试辅助）。
#[cfg(test)]
fn build_pg_full_ddl(
    schema: &str,
    table: &str,
    columns: &[ColumnMeta],
    constraints: &[ConstraintMeta],
    indexes: &[IndexMeta],
) -> String {
    build_pg_full_ddl_parts(schema, table, columns, constraints, indexes, false).ddl
}

/// 导出 SQL dump（FR-252）：DDL + 分批 INSERT 流式写文件。
#[tauri::command]
pub async fn db_export_dump(
    state: State<'_, AppState>,
    id: String,
    input: ExportDumpInput,
) -> Result<ExportDumpResult, QueryCommandError> {
    let ExportDumpInput {
        database,
        schema,
        table,
        path,
    } = input;
    let query_id = Uuid::new_v4().to_string();
    let (driver, token) = {
        let lifecycle = state.connection_lifecycle(&id);
        let _lifecycle = lifecycle.lock().await;
        let driver = driver_of(&state, &id)
            .await
            .map_err(QueryCommandError::from_key)?;
        let token = CancellationToken::new();
        state.queries.lock().await.insert(
            query_id.clone(),
            ActiveQuery {
                connection_id: id.clone(),
                cancel_token: token.clone(),
            },
        );
        (driver, token)
    };
    let kind = Driver::kind(&driver);
    let scope_result = match kind {
        DriverKind::MySql => Ok(MetadataScope::mysql(&database)),
        DriverKind::PostgreSql => schema
            .filter(|value| !value.trim().is_empty())
            .map(|schema| MetadataScope::postgresql(&database, schema))
            .ok_or_else(|| QueryCommandError::from(DriverError::SchemaRequired)),
        DriverKind::Sqlite => Ok(MetadataScope::sqlite(&database)),
    };
    let result = match scope_result {
        Ok(scope) => run_export(&driver, kind, &scope, table.as_deref(), &path, token).await,
        Err(err) => Err(err),
    };
    state.queries.lock().await.remove(&query_id);
    result
}

async fn run_export(
    driver: &crate::state::ActiveDriver,
    kind: DriverKind,
    scope: &MetadataScope,
    table: Option<&str>,
    path: &str,
    token: CancellationToken,
) -> Result<ExportDumpResult, QueryCommandError> {
    // 表清单：指定表或 scope 下全部 BASE TABLE（视图无稳定主键顺序，不导数据）
    let tables: Vec<String> = match table {
        Some(name) => vec![name.to_string()],
        None => Driver::list_tables(driver, scope)
            .await
            .map_err(QueryCommandError::from)?
            .into_iter()
            .filter(|meta| meta.table_type == "BASE TABLE")
            .map(|meta| meta.name)
            .collect(),
    };
    if tables.is_empty() {
        return Err(QueryCommandError::from_key("error.dump.no_tables"));
    }

    let file = File::create(path).map_err(|_| QueryCommandError::from_key("error.export.io"))?;
    let mut out = BufWriter::new(file);
    let write_line = |out: &mut BufWriter<File>, line: &str| -> Result<(), QueryCommandError> {
        out.write_all(line.as_bytes())
            .and_then(|_| out.write_all(b"\n"))
            .map_err(|_| QueryCommandError::from_key("error.export.io"))
    };

    write_line(&mut out, "-- tiny-sql SQL dump")?;
    write_line(
        &mut out,
        &format!("-- source: {} ({})\n", scope.database, kind.as_str()),
    )?;

    let mut total_rows = 0usize;
    let mut deferred_fk_alters: Vec<String> = Vec::new();
    for (table_index, table_name) in tables.iter().enumerate() {
        if token.is_cancelled() {
            return Err(QueryCommandError::from(DriverError::QueryCancelled));
        }
        let columns = Driver::list_columns(driver, scope, table_name)
            .await
            .map_err(QueryCommandError::from)?;
        let column_names: Vec<String> = columns.iter().map(|c| c.name.clone()).collect();

        // DDL：MySQL 用 SHOW CREATE TABLE 原文；PG 元数据完整重建；SQLite 取 sqlite_master 原文
        let ddl = match kind {
            DriverKind::MySql => {
                let qualified = format!(
                    "`{}`.`{}`",
                    scope.database.replace('`', "``"),
                    table_name.replace('`', "``")
                );
                let row_set = Driver::query(
                    driver,
                    &format!("SHOW CREATE TABLE {qualified}"),
                    db_driver::QueryOptions {
                        row_limit: 10,
                        allow_write: false,
                        ..Default::default()
                    },
                    token.clone(),
                )
                .await
                .map_err(QueryCommandError::from)?;
                row_set
                    .rows
                    .first()
                    .and_then(|row| row.get(1).cloned().flatten())
                    .ok_or_else(|| QueryCommandError::from_key("error.export.io"))?
            }
            DriverKind::PostgreSql => {
                let constraints = Driver::list_constraints(driver, scope, table_name)
                    .await
                    .map_err(QueryCommandError::from)?;
                let indexes = Driver::list_indexes(driver, scope, table_name)
                    .await
                    .map_err(QueryCommandError::from)?;
                let mut parts = build_pg_full_ddl_parts(
                    scope.schema.as_deref().unwrap_or("public"),
                    table_name,
                    &columns,
                    &constraints,
                    &indexes,
                    table.is_none(),
                );
                deferred_fk_alters.append(&mut parts.deferred_fk_alters);
                parts.ddl
            }
            // SQLite 在 sqlite_master 里存了建表语句原文，直接取回最忠实
            DriverKind::Sqlite => {
                let row_set = Driver::query(
                    driver,
                    &format!(
                        // 视图也要能导出 DDL：list_tables 会把视图一并返回
                        "SELECT sql FROM {}.sqlite_master \
                         WHERE type IN ('table', 'view') AND name = {}",
                        quote_ident(kind, &scope.database),
                        quote_literal(kind, table_name)
                    ),
                    db_driver::QueryOptions {
                        row_limit: 1,
                        allow_write: false,
                        ..Default::default()
                    },
                    token.clone(),
                )
                .await
                .map_err(QueryCommandError::from)?;
                row_set
                    .rows
                    .first()
                    .and_then(|row| row.first().cloned().flatten())
                    .ok_or_else(|| QueryCommandError::from_key("error.export.io"))?
            }
        };

        write_line(
            &mut out,
            &format!("\n-- 表 {}：{}", table_index + 1, table_name),
        )?;
        write_line(&mut out, &build_drop_table_stmt(kind, scope, table_name))?;
        write_line(&mut out, &ensure_trailing_semicolon(&ddl))?;

        // 数据：分页拉取 + 多行 VALUES 批量 INSERT
        let insert_table = qualified_table_ident(kind, scope, table_name);
        let column_list = column_names
            .iter()
            .map(|c| quote_ident(kind, c))
            .collect::<Vec<_>>()
            .join(", ");
        let mut offset = 0usize;
        loop {
            let page = Driver::browse_table(
                driver,
                scope,
                table_name,
                &TableBrowseQuery {
                    filters: vec![],
                    order: None,
                    limit: DUMP_PAGE_SIZE,
                    offset,
                    ..Default::default()
                },
                token.clone(),
            )
            .await
            .map_err(QueryCommandError::from)?;
            for chunk in page.row_set.rows.chunks(DUMP_INSERT_BATCH) {
                let values = chunk
                    .iter()
                    .map(|row| {
                        let cells = row
                            .iter()
                            .map(|cell| match cell {
                                None => "NULL".to_string(),
                                Some(value) => quote_literal(kind, value),
                            })
                            .collect::<Vec<_>>()
                            .join(", ");
                        format!("({cells})")
                    })
                    .collect::<Vec<_>>()
                    .join(",\n  ");
                write_line(
                    &mut out,
                    &format!("INSERT INTO {insert_table} ({column_list}) VALUES\n  {values};"),
                )?;
                total_rows += chunk.len();
            }
            if !page.has_next_page {
                break;
            }
            offset += DUMP_PAGE_SIZE;
        }
    }
    if !deferred_fk_alters.is_empty() {
        write_line(&mut out, "\n-- 外键约束")?;
        for alter in &deferred_fk_alters {
            write_line(&mut out, alter)?;
        }
    }
    out.flush()
        .map_err(|_| QueryCommandError::from_key("error.export.io"))?;
    Ok(ExportDumpResult {
        tables: tables.len(),
        rows: total_rows,
    })
}

/// dump 导入输入（FR-252）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDumpInput {
    pub database: String,
    pub schema: Option<String>,
    pub path: String,
    /// 可选导入任务 ID；缺省由后端自动生成 UUID，前端可据此取消与匹配进度事件。
    #[serde(default)]
    pub query_id: Option<String>,
}

/// 导入 SQL dump（FR-252）：流式读取 + 增量分句 + 逐条执行。
/// 写确认一次性覆盖整个文件；支持 `dump:import-progress` 进度上报与 `db_query_cancel` 取消；
/// 语句失败后中止并返回失败语句序号与预览。
#[tauri::command]
pub async fn db_import_dump(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    input: ImportDumpInput,
) -> Result<ImportDumpResult, QueryCommandError> {
    crate::commands::query::reject_if_read_only(&state, &id)?;
    let ImportDumpInput {
        database,
        schema,
        path,
        query_id,
    } = input;
    let query_id = query_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let (driver, token) = {
        let lifecycle = state.connection_lifecycle(&id);
        let _lifecycle = lifecycle.lock().await;
        let driver = driver_of(&state, &id)
            .await
            .map_err(QueryCommandError::from_key)?;
        let token = CancellationToken::new();
        state.queries.lock().await.insert(
            query_id.clone(),
            ActiveQuery {
                connection_id: id.clone(),
                cancel_token: token.clone(),
            },
        );
        (driver, token)
    };
    let progress_app = app.clone();
    let mut emit_progress = move |payload: DumpImportProgressPayload| {
        let _ = progress_app.emit(DUMP_IMPORT_PROGRESS_EVENT, payload);
    };
    let result = run_import_dump(
        &driver,
        &database,
        schema,
        &path,
        &query_id,
        token,
        Some(&mut emit_progress),
    )
    .await;
    state.queries.lock().await.remove(&query_id);
    result
}

fn sql_dialect_for_driver(kind: DriverKind) -> db_driver::SqlDialect {
    match kind {
        DriverKind::MySql => db_driver::SqlDialect::MySql,
        DriverKind::PostgreSql => db_driver::SqlDialect::PostgreSql,
        DriverKind::Sqlite => db_driver::SqlDialect::Sqlite,
    }
}

/// 执行流式 SQL dump 导入：按块读取、增量分句、逐条执行，并按语句间隔/块边界/完成上报进度。
async fn run_import_dump(
    driver: &crate::state::ActiveDriver,
    database: &str,
    schema: Option<String>,
    path: &str,
    query_id: &str,
    token: CancellationToken,
    mut on_progress: Option<&mut (dyn FnMut(DumpImportProgressPayload) + Send)>,
) -> Result<ImportDumpResult, QueryCommandError> {
    if token.is_cancelled() {
        return Err(QueryCommandError::from(DriverError::QueryCancelled));
    }

    // PG：dump 语句不带 schema 限定时在当前 search_path 执行；这里显式校验
    // 目标 database 是当前连接库，schema 存在性交给语句自身（SET search_path 由文件内容决定）。
    if Driver::kind(driver) == DriverKind::PostgreSql {
        let scope = MetadataScope::postgresql(
            database,
            schema.clone().unwrap_or_else(|| "public".to_string()),
        );
        // ensure_current_database 语义校验（复用 browse 路径的守卫）
        Driver::list_tables(driver, &scope)
            .await
            .map_err(QueryCommandError::from)?;
    }

    let import_db = (Driver::kind(driver) == DriverKind::MySql && !database.trim().is_empty())
        .then(|| database.trim().to_string());

    let file =
        File::open(path).map_err(|_| QueryCommandError::from_key("error.sqlfile.read_failed"))?;
    let total_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut reader = std::io::BufReader::new(file);
    let dialect = sql_dialect_for_driver(Driver::kind(driver));
    let mut splitter = db_driver::StatementSplitter::new(dialect);
    let mut executed = 0usize;
    let mut bytes_read = 0u64;
    let mut buffer = [0u8; IMPORT_CHUNK_SIZE];
    let mut last_reported: Option<(usize, u64)> = None;

    let mut report_progress = |executed: usize, bytes_read: u64| {
        // 避免 chunk 边界与 25 条边界或最终完成态重复发送完全相同的进度点
        if last_reported == Some((executed, bytes_read)) {
            return;
        }
        last_reported = Some((executed, bytes_read));
        if let Some(callback) = on_progress.as_deref_mut() {
            callback(DumpImportProgressPayload {
                query_id: query_id.to_string(),
                executed,
                bytes_read,
                total_bytes,
            });
        }
    };

    loop {
        if token.is_cancelled() {
            return Err(QueryCommandError::from(DriverError::QueryCancelled));
        }
        let read = reader
            .read(&mut buffer)
            .map_err(|_| QueryCommandError::from_key("error.sqlfile.read_failed"))?;
        let eof = read == 0;
        bytes_read = bytes_read.saturating_add(read as u64);
        let chunk = String::from_utf8_lossy(&buffer[..read]);
        let statements = splitter
            .feed(&chunk, eof)
            .map_err(QueryCommandError::from)?;
        for sql in statements {
            if token.is_cancelled() {
                return Err(QueryCommandError::from(DriverError::QueryCancelled));
            }
            let stmt_index = executed + 1;
            let result = Driver::query(
                driver,
                &sql,
                db_driver::QueryOptions {
                    row_limit: 1,
                    allow_write: true,
                    database: import_db.clone(),
                    ..Default::default()
                },
                token.clone(),
            )
            .await;
            match result {
                Ok(_) => {
                    executed = stmt_index;
                    if executed % IMPORT_PROGRESS_STMT_INTERVAL == 0 {
                        report_progress(executed, bytes_read);
                    }
                }
                Err(DriverError::QueryCancelled) => {
                    return Err(QueryCommandError::from(DriverError::QueryCancelled));
                }
                Err(_) if token.is_cancelled() => {
                    return Err(QueryCommandError::from(DriverError::QueryCancelled));
                }
                Err(_) => {
                    // 语句失败属正常返回：语句序号 + 截断预览；原始错误不外泄（同查询错误模型）
                    return Ok(ImportDumpResult {
                        executed,
                        failed_at: Some(stmt_index),
                        failed_preview: Some(sql.chars().take(200).collect::<String>()),
                    });
                }
            }
        }
        if eof {
            break;
        }
        // 每读完一个 chunk 上报一次进度，覆盖大语句跨多块的场景
        report_progress(executed, bytes_read);
    }

    // 完成时补报最终状态（含空文件或 EOF 刷出尾句的场景）
    report_progress(executed, bytes_read);
    Ok(ImportDumpResult {
        executed,
        failed_at: None,
        failed_preview: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_literal_escapes_quotes_and_backslash() {
        assert_eq!(quote_literal(DriverKind::MySql, "plain"), "'plain'");
        assert_eq!(quote_literal(DriverKind::MySql, "it's"), "'it''s'");
        assert_eq!(
            quote_literal(DriverKind::MySql, "含\\反斜杠"),
            "'含\\\\反斜杠'"
        );
        assert_eq!(quote_literal(DriverKind::MySql, ""), "''");
        // PG：standard_conforming_strings=on 反斜杠不转义，只双写单引号
        assert_eq!(
            quote_literal(DriverKind::PostgreSql, "含\\反斜杠"),
            "'含\\反斜杠'"
        );
        assert_eq!(quote_literal(DriverKind::PostgreSql, "it's"), "'it''s'");
    }

    #[test]
    fn pg_full_ddl_rebuilds_constraints_and_skips_backing_and_empty_indexes() {
        let columns = vec![
            ColumnMeta {
                name: "id".to_string(),
                data_type: "integer".to_string(),
                nullable: false,
                column_key: "PRI".to_string(),
                default_value: Some("nextval('t_id_seq'::regclass)".to_string()),
                comment: None,
                enum_values: None,
            },
            ColumnMeta {
                name: "email".to_string(),
                data_type: "text".to_string(),
                nullable: false,
                column_key: "UNI".to_string(),
                default_value: None,
                comment: None,
                enum_values: None,
            },
            ColumnMeta {
                name: "parent_id".to_string(),
                data_type: "integer".to_string(),
                nullable: true,
                column_key: "MUL".to_string(),
                default_value: None,
                comment: None,
                enum_values: None,
            },
        ];
        let constraints = vec![
            ConstraintMeta {
                name: "t_pkey".to_string(),
                constraint_type: "PRIMARY KEY".to_string(),
                columns: vec!["id".to_string()],
                reference: None,
            },
            ConstraintMeta {
                name: "t_email_key".to_string(),
                constraint_type: "UNIQUE".to_string(),
                columns: vec!["email".to_string()],
                reference: None,
            },
            ConstraintMeta {
                name: "t_id_check".to_string(),
                constraint_type: "CHECK".to_string(),
                columns: vec![],
                reference: Some("CHECK ((id > 0))".to_string()),
            },
            ConstraintMeta {
                name: "t_parent_fkey".to_string(),
                constraint_type: "FOREIGN KEY".to_string(),
                columns: vec!["parent_id".to_string()],
                reference: Some("FOREIGN KEY (parent_id) REFERENCES parents(id)".to_string()),
            },
        ];
        let indexes = vec![
            IndexMeta {
                name: "t_pkey".to_string(),
                columns: vec!["id".to_string()],
                unique: true,
                index_type: "PRIMARY".to_string(),
            },
            IndexMeta {
                name: "t_email_key".to_string(),
                columns: vec!["email".to_string()],
                unique: true,
                index_type: "UNIQUE".to_string(),
            },
            IndexMeta {
                name: "idx_empty_expr".to_string(),
                columns: vec![],
                unique: false,
                index_type: "INDEX".to_string(),
            },
            IndexMeta {
                name: "idx_t_parent".to_string(),
                columns: vec!["parent_id".to_string()],
                unique: false,
                index_type: "INDEX".to_string(),
            },
        ];

        let ddl = build_pg_full_ddl("app", "t", &columns, &constraints, &indexes);
        assert!(ddl.contains("CREATE TABLE \"app\".\"t\""));
        assert!(ddl.contains("\"id\" integer DEFAULT nextval('t_id_seq'::regclass) NOT NULL"));
        assert!(ddl.contains("CONSTRAINT \"t_pkey\" PRIMARY KEY (\"id\")"));
        assert!(ddl.contains("CONSTRAINT \"t_email_key\" UNIQUE (\"email\")"));
        assert!(ddl.contains("CONSTRAINT \"t_id_check\" CHECK ((id > 0))"));
        assert!(ddl.contains(
            "CONSTRAINT \"t_parent_fkey\" FOREIGN KEY (parent_id) REFERENCES parents(id)"
        ));
        assert!(ddl.contains("CREATE INDEX \"idx_t_parent\" ON \"app\".\"t\" (\"parent_id\");"));
        assert!(!ddl.contains("CREATE UNIQUE INDEX \"t_pkey\""));
        assert!(!ddl.contains("CREATE UNIQUE INDEX \"t_email_key\""));
        assert!(!ddl.contains("idx_empty_expr"));

        // 多表模式：外键延后为 ALTER TABLE 语句
        let deferred = build_pg_full_ddl_parts("app", "t", &columns, &constraints, &indexes, true);
        assert!(!deferred.ddl.contains("FOREIGN KEY"));
        assert_eq!(
            deferred.deferred_fk_alters,
            vec![
                "ALTER TABLE \"app\".\"t\" ADD CONSTRAINT \"t_parent_fkey\" FOREIGN KEY (parent_id) REFERENCES parents(id);".to_string()
            ]
        );
    }

    #[test]
    fn pg_drop_and_insert_use_schema_qualified_idents() {
        let scope = MetadataScope::postgresql("db1", "app");
        assert_eq!(
            build_drop_table_stmt(DriverKind::PostgreSql, &scope, "orders"),
            "DROP TABLE IF EXISTS \"app\".\"orders\" CASCADE;"
        );
        assert_eq!(
            qualified_table_ident(DriverKind::PostgreSql, &scope, "orders"),
            "\"app\".\"orders\""
        );
        let mysql_scope = MetadataScope::mysql("db1");
        assert_eq!(
            build_drop_table_stmt(DriverKind::MySql, &mysql_scope, "orders"),
            "DROP TABLE IF EXISTS `orders`;"
        );
    }

    #[tokio::test]
    #[ignore = "需要本地 PostgreSQL：设置 TINY_SQL_TEST_POSTGRES_URL 后运行"]
    async fn pg_multi_table_dump_export_import_handles_reverse_fk_order() {
        let url =
            std::env::var("TINY_SQL_TEST_POSTGRES_URL").expect("未设置 TINY_SQL_TEST_POSTGRES_URL");
        let driver = db_driver::PostgresDriver::connect_url(&url)
            .await
            .expect("PostgreSQL 连接失败");
        let active = crate::state::ActiveDriver::PostgreSql(driver.clone());
        let current_db: String = Driver::query(
            &active,
            "SELECT current_database()",
            db_driver::QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .unwrap()
        .rows[0][0]
            .clone()
            .unwrap();
        let schema = format!("dump_fk_{}", Uuid::new_v4().simple());
        for sql in [
            format!("CREATE SCHEMA \"{schema}\""),
            format!(
                "CREATE TABLE \"{schema}\".\"z_parent\" (\
                    id INT PRIMARY KEY, \
                    code VARCHAR(32) NOT NULL UNIQUE\
                )"
            ),
            format!(
                "CREATE TABLE \"{schema}\".\"a_child\" (\
                    id INT PRIMARY KEY, \
                    parent_id INT NOT NULL REFERENCES \"{schema}\".\"z_parent\" (id), \
                    amount INT CHECK (amount > 0), \
                    note TEXT\
                )"
            ),
            format!("CREATE INDEX \"idx_a_child_note\" ON \"{schema}\".\"a_child\" (note)"),
            format!("INSERT INTO \"{schema}\".\"z_parent\" VALUES (1, 'P1')"),
            format!("INSERT INTO \"{schema}\".\"a_child\" VALUES (10, 1, 5, 'C:\\dir\\')"),
        ] {
            Driver::query(
                &active,
                &sql,
                db_driver::QueryOptions {
                    row_limit: 10,
                    allow_write: true,
                    ..Default::default()
                },
                CancellationToken::new(),
            )
            .await
            .unwrap_or_else(|e| panic!("准备测试表失败 {sql}: {e:?}"));
        }

        let dump_path =
            std::env::temp_dir().join(format!("tiny-sql-pg-dump-{}.sql", Uuid::new_v4()));
        let dump_path_str = dump_path.to_string_lossy().to_string();
        let scope = MetadataScope::postgresql(&current_db, &schema);

        let exported = run_export(
            &active,
            DriverKind::PostgreSql,
            &scope,
            None,
            &dump_path_str,
            CancellationToken::new(),
        )
        .await
        .expect("多表 dump 导出失败");
        assert_eq!(exported.tables, 2);
        assert_eq!(exported.rows, 2);

        let sql_text = std::fs::read_to_string(&dump_path).expect("读取 dump 文件失败");
        assert!(sql_text.contains(&format!(
            "DROP TABLE IF EXISTS \"{schema}\".\"a_child\" CASCADE;"
        )));
        assert!(sql_text.contains(&format!("INSERT INTO \"{schema}\".\"a_child\"")));
        assert!(sql_text.contains("CHECK ((amount > 0))"));
        assert!(sql_text.contains(&format!(
            "CREATE INDEX \"idx_a_child_note\" ON \"{schema}\".\"a_child\""
        )));
        assert!(sql_text.contains(&format!(
            "ALTER TABLE \"{schema}\".\"a_child\" ADD CONSTRAINT"
        )));

        // 清理后导入验证：a_child 在 z_parent 之前被重建，依赖尾部 ALTER TABLE 才能成功
        for sql in [
            format!("DROP TABLE \"{schema}\".\"a_child\" CASCADE"),
            format!("DROP TABLE \"{schema}\".\"z_parent\" CASCADE"),
        ] {
            Driver::query(
                &active,
                &sql,
                db_driver::QueryOptions {
                    row_limit: 10,
                    allow_write: true,
                    ..Default::default()
                },
                CancellationToken::new(),
            )
            .await
            .unwrap();
        }

        let imported = run_import_dump(
            &active,
            &current_db,
            Some(schema.clone()),
            &dump_path_str,
            "pg-dump-test",
            CancellationToken::new(),
            None,
        )
        .await
        .expect("多表 dump 导入失败");
        assert_eq!(imported.failed_at, None, "导入不应有失败语句: {imported:?}");

        let child_constraints = Driver::list_constraints(&active, &scope, "a_child")
            .await
            .unwrap();
        assert!(
            child_constraints
                .iter()
                .any(|c| c.constraint_type == "FOREIGN KEY"),
            "导入后应恢复 FOREIGN KEY"
        );
        assert!(
            child_constraints
                .iter()
                .any(|c| c.constraint_type == "CHECK"),
            "导入后应恢复 CHECK"
        );
        let child_indexes = Driver::list_indexes(&active, &scope, "a_child")
            .await
            .unwrap();
        assert!(
            child_indexes.iter().any(|i| i.name == "idx_a_child_note"),
            "导入后应恢复独立索引"
        );
        let child_rows = Driver::query(
            &active,
            &format!("SELECT id, parent_id, amount, note FROM \"{schema}\".\"a_child\""),
            db_driver::QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(child_rows.rows.len(), 1);
        assert_eq!(child_rows.rows[0][2].as_deref(), Some("5"));
        assert_eq!(child_rows.rows[0][3].as_deref(), Some("C:\\dir\\"));

        // 清理 schema 与临时文件
        Driver::query(
            &active,
            &format!("DROP SCHEMA \"{schema}\" CASCADE"),
            db_driver::QueryOptions {
                row_limit: 10,
                allow_write: true,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .unwrap();
        std::fs::remove_file(&dump_path).ok();
        Driver::close(&active).await;
    }

    #[test]
    fn quote_ident_escapes_by_dialect() {
        assert_eq!(quote_ident(DriverKind::MySql, "a`b"), "`a``b`");
        assert_eq!(quote_ident(DriverKind::PostgreSql, "a\"b"), "\"a\"\"b\"");
    }

    #[test]
    fn quote_literal_and_splitter_preserve_trailing_backslash_for_pg_and_sqlite() {
        for kind in [DriverKind::PostgreSql, DriverKind::Sqlite] {
            let lit = quote_literal(kind, r"C:\dir\");
            assert_eq!(lit, r"'C:\dir\'");
            let sql = format!("INSERT INTO \"t\" (\"p\") VALUES ({lit});\nSELECT 1;");
            let mut splitter = db_driver::StatementSplitter::new(sql_dialect_for_driver(kind));
            let stmts = splitter.feed(&sql, true).expect("尾部反斜杠不应破坏切句");
            assert_eq!(stmts.len(), 2);
            assert!(stmts[0].contains(r"'C:\dir\'"));
            assert_eq!(stmts[1], "SELECT 1");
        }

        // MySQL 仍转义反斜杠
        let mysql_lit = quote_literal(DriverKind::MySql, r"C:\dir\");
        assert_eq!(mysql_lit, r"'C:\\dir\\'");
        let mysql_sql = format!("INSERT INTO `t` (`p`) VALUES ({mysql_lit}); SELECT 1;");
        let mut splitter =
            db_driver::StatementSplitter::new(sql_dialect_for_driver(DriverKind::MySql));
        let stmts = splitter
            .feed(&mysql_sql, true)
            .expect("MySQL 反斜杠转义应正常切句");
        assert_eq!(stmts.len(), 2);
    }

    #[tokio::test]
    async fn sqlite_dump_export_import_preserves_trailing_backslash() {
        let dir = std::env::temp_dir().join(format!("tiny-sql-dump-bs-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("test.db");
        let dump_path = dir.join("dump.sql");

        let driver = db_driver::SqliteDriver::connect_with_settings(
            db_path.to_str().unwrap(),
            db_driver::SqliteConnectSettings {
                create_if_missing: true,
                ..Default::default()
            },
        )
        .await
        .expect("SQLite 建库失败");
        let active = crate::state::ActiveDriver::Sqlite(driver);
        for sql in [
            "CREATE TABLE paths (id INTEGER PRIMARY KEY, path TEXT NOT NULL)",
            r"INSERT INTO paths (id, path) VALUES (1, 'C:\dir\'), (2, 'it''s\ok\')",
        ] {
            Driver::query(
                &active,
                sql,
                db_driver::QueryOptions {
                    row_limit: 10,
                    allow_write: true,
                    ..Default::default()
                },
                CancellationToken::new(),
            )
            .await
            .unwrap();
        }

        let scope = MetadataScope::sqlite("main");
        let exported = run_export(
            &active,
            DriverKind::Sqlite,
            &scope,
            None,
            dump_path.to_str().unwrap(),
            CancellationToken::new(),
        )
        .await
        .expect("SQLite dump 导出失败");
        assert_eq!(exported.tables, 1);
        assert_eq!(exported.rows, 2);

        Driver::query(
            &active,
            "DROP TABLE paths",
            db_driver::QueryOptions {
                row_limit: 10,
                allow_write: true,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .unwrap();

        let imported = run_import_dump(
            &active,
            "main",
            None,
            dump_path.to_str().unwrap(),
            "sqlite-dump-test",
            CancellationToken::new(),
            None,
        )
        .await
        .expect("SQLite dump 导入失败");
        assert_eq!(imported.failed_at, None, "导入不应失败: {imported:?}");

        let rows = Driver::query(
            &active,
            "SELECT id, path FROM paths ORDER BY id",
            db_driver::QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(rows.rows.len(), 2);
        assert_eq!(rows.rows[0][1].as_deref(), Some(r"C:\dir\"));
        assert_eq!(rows.rows[1][1].as_deref(), Some(r"it's\ok\"));

        Driver::close(&active).await;
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_trailing_semicolon_appends_missing_semicolon_for_mysql_and_sqlite_ddl() {
        let mysql_ddl = "CREATE TABLE `t` (\n  `id` int NOT NULL\n) ENGINE=InnoDB\n  ";
        assert_eq!(
            ensure_trailing_semicolon(mysql_ddl),
            "CREATE TABLE `t` (\n  `id` int NOT NULL\n) ENGINE=InnoDB;"
        );

        let sqlite_ddl = "CREATE TABLE paths (id INTEGER PRIMARY KEY)";
        assert_eq!(
            ensure_trailing_semicolon(sqlite_ddl),
            "CREATE TABLE paths (id INTEGER PRIMARY KEY);"
        );

        let pg_ddl = "CREATE TABLE \"public\".\"t\" (\n  \"id\" integer NOT NULL\n);";
        assert_eq!(ensure_trailing_semicolon(pg_ddl), pg_ddl);
    }

    #[test]
    fn import_dump_input_and_progress_payload_serialize_in_camel_case() {
        let without_qid: ImportDumpInput = serde_json::from_value(serde_json::json!({
            "database": "main",
            "schema": null,
            "path": "/tmp/a.sql"
        }))
        .expect("缺省 queryId 应反序列化成功");
        assert_eq!(without_qid.query_id, None);

        let with_qid: ImportDumpInput = serde_json::from_value(serde_json::json!({
            "database": "main",
            "schema": null,
            "path": "/tmp/a.sql",
            "queryId": "dump-job-1"
        }))
        .expect("带 queryId 应反序列化成功");
        assert_eq!(with_qid.query_id.as_deref(), Some("dump-job-1"));

        let payload = DumpImportProgressPayload {
            query_id: "dump-job-1".to_string(),
            executed: 25,
            bytes_read: 1024,
            total_bytes: 4096,
        };
        let value = serde_json::to_value(&payload).expect("进度载荷序列化失败");
        assert_eq!(value["queryId"], "dump-job-1");
        assert_eq!(value["executed"], 25);
        assert_eq!(value["bytesRead"], 1024);
        assert_eq!(value["totalBytes"], 4096);
    }

    #[tokio::test]
    async fn sqlite_import_dump_emits_progress_and_supports_midway_cancel() {
        let dir = std::env::temp_dir().join(format!("tiny-sql-dump-progress-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("progress.db");
        let dump_path = dir.join("batch.sql");

        // 构造 60 条语句（1 条建表 + 59 条 INSERT），覆盖每 25 条与完成时的进度上报
        let mut sql_content =
            String::from("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);\n");
        for i in 1..=59 {
            sql_content.push_str(&format!(
                "INSERT INTO items (id, label) VALUES ({i}, 'row-{i}');\n"
            ));
        }
        std::fs::write(&dump_path, &sql_content).unwrap();
        let expected_bytes = sql_content.len() as u64;

        let driver = db_driver::SqliteDriver::connect_with_settings(
            db_path.to_str().unwrap(),
            db_driver::SqliteConnectSettings {
                create_if_missing: true,
                ..Default::default()
            },
        )
        .await
        .expect("SQLite 建库失败");
        let active = crate::state::ActiveDriver::Sqlite(driver);

        // 1. 完整导入：进度事件包含 25、50 与最终 60，且字节数与 query_id 对齐
        let mut events: Vec<DumpImportProgressPayload> = Vec::new();
        let mut collect = |payload: DumpImportProgressPayload| {
            events.push(payload);
        };
        let imported = run_import_dump(
            &active,
            "main",
            None,
            dump_path.to_str().unwrap(),
            "import-full",
            CancellationToken::new(),
            Some(&mut collect),
        )
        .await
        .expect("完整导入不应失败");
        assert_eq!(imported.executed, 60);
        assert_eq!(imported.failed_at, None);
        assert!(
            events.len() >= 3,
            "60 条语句至少应上报 25/50/60 三次进度，实际: {events:?}"
        );
        assert!(events.iter().all(|e| e.query_id == "import-full"));
        assert!(events.iter().all(|e| e.total_bytes == expected_bytes));
        let executed_steps: Vec<usize> = events.iter().map(|e| e.executed).collect();
        assert!(
            executed_steps.contains(&25),
            "应包含第 25 条进度点: {executed_steps:?}"
        );
        assert!(
            executed_steps.contains(&50),
            "应包含第 50 条进度点: {executed_steps:?}"
        );
        assert_eq!(events.last().map(|e| e.executed), Some(60));
        assert_eq!(events.last().map(|e| e.bytes_read), Some(expected_bytes));

        // 2. 中途取消：在第 25 条进度回调触发 cancel，立即返回 error.driver.query_cancelled 且停止后续写入
        Driver::query(
            &active,
            "DROP TABLE items",
            db_driver::QueryOptions {
                row_limit: 10,
                allow_write: true,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .unwrap();

        let cancel_token = CancellationToken::new();
        let trigger_token = cancel_token.clone();
        let mut cancelled_events: Vec<DumpImportProgressPayload> = Vec::new();
        let mut cancel_on_25 = |payload: DumpImportProgressPayload| {
            if payload.executed >= 25 {
                trigger_token.cancel();
            }
            cancelled_events.push(payload);
        };
        let err = run_import_dump(
            &active,
            "main",
            None,
            dump_path.to_str().unwrap(),
            "import-cancel",
            cancel_token,
            Some(&mut cancel_on_25),
        )
        .await
        .expect_err("中途取消必须返回错误");
        let err_json = serde_json::to_value(&err).unwrap();
        assert_eq!(err_json["key"], "error.driver.query_cancelled");
        assert!(
            !cancelled_events.is_empty(),
            "取消前应已收到第 25 条的进度回调"
        );

        let count_row = Driver::query(
            &active,
            "SELECT COUNT(*) FROM items",
            db_driver::QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        // 1 条 CREATE TABLE + 24 条 INSERT = 共 25 条语句后立即中断
        assert_eq!(count_row.rows[0][0].as_deref(), Some("24"));

        // 3. 预取消 token 应立刻返回 QueryCancelled，不执行任何语句
        let pre_cancelled = CancellationToken::new();
        pre_cancelled.cancel();
        let pre_err = run_import_dump(
            &active,
            "main",
            None,
            dump_path.to_str().unwrap(),
            "import-pre-cancel",
            pre_cancelled,
            None,
        )
        .await
        .expect_err("预取消 token 必须立即返回错误");
        assert_eq!(
            serde_json::to_value(&pre_err).unwrap()["key"],
            "error.driver.query_cancelled"
        );

        Driver::close(&active).await;
        std::fs::remove_dir_all(&dir).ok();
    }
}
