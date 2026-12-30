use std::collections::HashMap;
use std::time::Duration;

use futures_util::TryStreamExt;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgRow};
use sqlx::{Column, ConnectOptions, Executor, PgPool, Row, TypeInfo, ValueRef};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::browse_filter::build_pg_browse_where;

/// PostgreSQL 连接参数，集中管理 SSL 模式、证书路径与建连超时。
#[derive(Debug, Clone, Default)]
pub struct PostgresConnectSettings {
    /// SSL/TLS 连接模式，默认 Disable。
    pub ssl_mode: PostgresTlsMode,
    /// CA 根证书路径（VerifyCa / VerifyFull 时校验服务端证书链）。
    pub ssl_root_cert_path: Option<String>,
    /// 客户端证书路径（双向 TLS mTLS 认证）。
    pub ssl_client_cert_path: Option<String>,
    /// 客户端私钥路径（双向 TLS mTLS 认证）。
    pub ssl_client_key_path: Option<String>,
    /// 建立连接池的整体超时；`None` 表示只使用 sqlx acquire timeout。
    pub connect_timeout: Option<Duration>,
}

/// `fetch_rows` 的返回：结果集外加连接污染标记。
struct FetchOutcome {
    row_set: RowSet,
    /// 是否发生过客户端截断（连接上可能有未消费的行流残留）。
    conn_dirty: bool,
}

/// 连接被污染（取消 / 客户端截断留下未消费行流）时的处置策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirtyConnPolicy {
    /// pool 路径：直接销毁连接，避免协议残留回池。
    Discard,
    /// session 路径：保留连接（事务绑死在这条连接上），由 session 验证后决定。
    Keep,
}

/// 行流抓取策略（PG 专用）：上限、服务端封顶标记与污染连接处置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FetchPolicy {
    limit: usize,
    server_capped: bool,
    dirty: DirtyConnPolicy,
}

/// PostgreSQL driver。
///
/// 主连接池负责业务查询；独立 control pool 通过 `pg_cancel_backend` 取消服务端
/// backend，避免主池满载时取消也阻塞。SSH 仍由上层把目标映射为本地 TCP 端口。
#[derive(Clone)]
pub struct PostgresDriver {
    pool: PgPool,
    control_pool: PgPool,
}

impl PostgresDriver {
    /// 建立 PostgreSQL 连接池。`database` 为空时沿用服务端/账号默认数据库。
    pub async fn connect(
        host: &str,
        port: u16,
        username: &str,
        password: &str,
        database: &str,
    ) -> Result<Self, DriverError> {
        Self::connect_with_settings(
            host,
            port,
            username,
            password,
            database,
            PostgresConnectSettings::default(),
        )
        .await
    }

    /// 按指定连接参数建立 PostgreSQL 连接池。
    pub async fn connect_with_settings(
        host: &str,
        port: u16,
        username: &str,
        password: &str,
        database: &str,
        settings: PostgresConnectSettings,
    ) -> Result<Self, DriverError> {
        // 显式连接配置不读取用户 ~/.pgpass，避免空密码时静默使用额外凭据。
        let mut opts = PgConnectOptions::new_without_pgpass()
            .host(host)
            .port(port)
            .username(username)
            .password(password)
            .application_name("tiny-sql")
            .log_statements(log::LevelFilter::Off);
        if !database.is_empty() {
            opts = opts.database(database);
        }
        opts = postgres_ssl::apply_postgres_tls_options(opts, &settings);

        let pool = connect_postgres_pool(opts.clone(), 5, settings.connect_timeout)
            .await
            .map_err(|e| postgres_ssl::reclassify_postgres_tls(e, settings.ssl_mode))?;
        let control_pool = connect_postgres_pool(opts, 1, settings.connect_timeout)
            .await
            .map_err(|e| postgres_ssl::reclassify_postgres_tls(e, settings.ssl_mode))?;
        Ok(Self { pool, control_pool })
    }

    /// 用完整 PostgreSQL URL 建立连接池，供本地 integration 测试使用。
    pub async fn connect_url(url: &str) -> Result<Self, DriverError> {
        let opts: PgConnectOptions = url
            .parse()
            .map_err(|e: sqlx::Error| DriverError::ConnectFailed(e.to_string()))?;
        let opts = opts.log_statements(log::LevelFilter::Off);
        let pool = connect_postgres_pool(opts.clone(), 5, None).await?;
        let control_pool = connect_postgres_pool(opts, 1, None).await?;
        Ok(Self { pool, control_pool })
    }

    /// 跑一条 `SELECT 1`，用于 PostgreSQL vertical slice 与连接测试。
    pub async fn ping(&self) -> Result<i64, DriverError> {
        let row: (i64,) = sqlx::query_as("SELECT 1::BIGINT")
            .fetch_one(&self.pool)
            .await
            .map_err(|e| DriverError::QueryFailed(e.to_string()))?;
        Ok(row.0)
    }

    /// 列出当前账号可连接的 database，并标记当前连接所在 database。
    pub async fn list_databases(&self) -> Result<Vec<DatabaseMeta>, DriverError> {
        let rows = sqlx::query_as::<_, (String, bool)>(
            "SELECT datname, datname = current_database() \
             FROM pg_database \
             WHERE datallowconn AND NOT datistemplate \
               AND has_database_privilege(datname, 'CONNECT') \
             ORDER BY datname",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(|(name, is_current)| DatabaseMeta {
                name,
                is_current,
                temporary: false,
            })
            .collect())
    }

    /// 列出当前 PostgreSQL database 下可使用的 schema。
    ///
    /// PostgreSQL 不能在同一连接上切换 database；请求非当前 database 时返回稳定错误，
    /// 由 Week 3 应用层重建对应 database 的连接，而不是悄悄查询错误作用域。
    pub async fn list_schemas(&self, database: &str) -> Result<Vec<SchemaMeta>, DriverError> {
        self.ensure_current_database(database).await?;
        let rows = sqlx::query_as::<_, (String, bool)>(
            "SELECT n.nspname, n.nspname = current_schema() \
             FROM pg_namespace AS n \
             WHERE n.nspname NOT LIKE 'pg_toast%' \
               AND n.nspname NOT LIKE 'pg_temp_%' \
               AND has_schema_privilege(n.oid, 'USAGE') \
             ORDER BY n.nspname",
        )
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(|(name, is_default)| SchemaMeta { name, is_default })
            .collect())
    }

    /// 列出 PostgreSQL database/schema 下的表、视图和物化视图。
    pub async fn list_tables(&self, scope: &MetadataScope) -> Result<Vec<TableMeta>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let rows = sqlx::query_as::<_, (String, String, Option<i64>, Option<String>)>(
            "SELECT c.relname, \
                    CASE c.relkind \
                        WHEN 'r' THEN 'BASE TABLE' \
                        WHEN 'p' THEN 'PARTITIONED TABLE' \
                        WHEN 'v' THEN 'VIEW' \
                        WHEN 'm' THEN 'MATERIALIZED VIEW' \
                        WHEN 'f' THEN 'FOREIGN TABLE' \
                    END, \
                    CASE WHEN c.relkind IN ('r', 'p', 'm') \
                         THEN GREATEST(c.reltuples, 0)::BIGINT \
                         ELSE NULL END, \
                    obj_description(c.oid, 'pg_class') \
             FROM pg_class AS c \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 \
               AND c.relkind IN ('r', 'p', 'v', 'm', 'f') \
             ORDER BY c.relname",
        )
        .bind(schema)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(|(name, table_type, rows, comment)| TableMeta {
                name,
                table_type,
                rows,
                comment,
            })
            .collect())
    }

    /// 列出 PostgreSQL database/schema/table 下的列。
    pub async fn list_columns(
        &self,
        scope: &MetadataScope,
        table: &str,
    ) -> Result<Vec<ColumnMeta>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let rows = sqlx::query_as::<
            _,
            (
                String,
                String,
                bool,
                String,
                Option<String>,
                Option<String>,
                Option<Vec<String>>,
            ),
        >(
            "SELECT a.attname, \
                    format_type(a.atttypid, a.atttypmod), \
                    NOT a.attnotnull, \
                    CASE \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND i.indisprimary \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'PRI' \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND i.indisunique \
                              AND i.indnkeyatts = 1 \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'UNI' \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'MUL' \
                        ELSE '' \
                    END, \
                    pg_get_expr(ad.adbin, ad.adrelid), \
                    col_description(a.attrelid, a.attnum), \
                    (SELECT array_agg(e.enumlabel::TEXT ORDER BY e.enumsortorder) \
                     FROM pg_enum AS e \
                     WHERE e.enumtypid = a.atttypid) \
             FROM pg_attribute AS a \
             JOIN pg_class AS c ON c.oid = a.attrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             LEFT JOIN pg_attrdef AS ad \
                    ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum \
             WHERE n.nspname = $1 \
               AND c.relname = $2 \
               AND c.relkind IN ('r', 'p', 'v', 'm', 'f') \
               AND a.attnum > 0 \
               AND NOT a.attisdropped \
             ORDER BY a.attnum",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(
                |(name, data_type, nullable, column_key, default_value, comment, enum_values)| {
                    ColumnMeta {
                        name,
                        data_type,
                        nullable,
                        column_key,
                        default_value,
                        comment,
                        enum_values: enum_values.filter(|vals| !vals.is_empty()),
                    }
                },
            )
            .collect())
    }

    /// 一次性拉取当前 schema 下所有表的列与约束（FR-263 ER 图用）。
    ///
    /// 三条 pg_catalog 全 schema 查询后按表归并，替代逐表 3N 次往返；只取普通表和
    /// 分区表，视图不进 ER 图。
    pub async fn schema_overview(
        &self,
        scope: &MetadataScope,
    ) -> Result<Vec<TableOverview>, DriverError> {
        use std::collections::BTreeMap;

        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;

        let tables = sqlx::query_as::<_, (String, Option<String>)>(
            "SELECT c.relname, obj_description(c.oid, 'pg_class') \
             FROM pg_class AS c \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') \
             ORDER BY c.relname",
        )
        .bind(schema)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;

        let columns = sqlx::query_as::<
            _,
            (
                String,
                String,
                String,
                bool,
                String,
                Option<String>,
                Option<String>,
            ),
        >(
            "SELECT c.relname, \
                    a.attname, \
                    format_type(a.atttypid, a.atttypmod), \
                    NOT a.attnotnull, \
                    CASE \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND i.indisprimary \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'PRI' \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND i.indisunique \
                              AND i.indnkeyatts = 1 \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'UNI' \
                        WHEN EXISTS ( \
                            SELECT 1 FROM pg_index AS i \
                            WHERE i.indrelid = a.attrelid \
                              AND a.attnum = ANY(i.indkey) \
                        ) THEN 'MUL' \
                        ELSE '' \
                    END, \
                    pg_get_expr(ad.adbin, ad.adrelid), \
                    col_description(a.attrelid, a.attnum) \
             FROM pg_attribute AS a \
             JOIN pg_class AS c ON c.oid = a.attrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             LEFT JOIN pg_attrdef AS ad \
                    ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum \
             WHERE n.nspname = $1 \
               AND c.relkind IN ('r', 'p') \
               AND a.attnum > 0 \
               AND NOT a.attisdropped \
             ORDER BY c.relname, a.attnum",
        )
        .bind(schema)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;

        let constraints =
            sqlx::query_as::<_, (String, String, String, Option<Vec<String>>, Option<String>)>(
                "SELECT c.relname, \
                    con.conname, \
                    CASE con.contype \
                        WHEN 'p' THEN 'PRIMARY KEY' \
                        WHEN 'f' THEN 'FOREIGN KEY' \
                        WHEN 'u' THEN 'UNIQUE' \
                        ELSE 'CHECK' \
                    END, \
                    (SELECT array_agg(a.attname ORDER BY k.n) \
                     FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, n) \
                     JOIN pg_attribute AS a \
                       ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns, \
                    pg_get_constraintdef(con.oid) AS definition \
             FROM pg_constraint AS con \
             JOIN pg_class AS c ON c.oid = con.conrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') \
             ORDER BY c.relname, con.conname",
            )
            .bind(schema)
            .fetch_all(&self.pool)
            .await
            .map_err(query_failed)?;

        let mut overviews: BTreeMap<String, TableOverview> = tables
            .into_iter()
            .map(|(name, comment)| {
                (
                    name.clone(),
                    TableOverview {
                        name,
                        comment,
                        columns: Vec::new(),
                        constraints: Vec::new(),
                    },
                )
            })
            .collect();

        for (table, name, data_type, nullable, column_key, default_value, comment) in columns {
            let Some(overview) = overviews.get_mut(&table) else {
                continue;
            };
            overview.columns.push(ColumnMeta {
                name,
                data_type,
                nullable,
                column_key,
                default_value,
                comment,
                enum_values: None,
            });
        }
        for (table, name, constraint_type, columns, definition) in constraints {
            let Some(overview) = overviews.get_mut(&table) else {
                continue;
            };
            overview.constraints.push(ConstraintMeta {
                name,
                constraint_type,
                columns: columns.unwrap_or_default(),
                reference: definition,
            });
        }

        Ok(overviews.into_values().collect())
    }

    /// 列出 PostgreSQL 表的索引（FR-241）：pg_index 按索引名归组，列保持索引内顺序。
    /// 表达式索引（indkey 含 0）只保留列成员。
    pub async fn list_indexes(
        &self,
        scope: &MetadataScope,
        table: &str,
    ) -> Result<Vec<IndexMeta>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let rows = sqlx::query_as::<_, (String, bool, bool, Vec<String>)>(
            "SELECT c2.relname, i.indisunique, i.indisprimary, \
                    array_agg(a.attname ORDER BY k.n) AS columns \
             FROM pg_index AS i \
             JOIN pg_class AS c ON c.oid = i.indrelid \
             JOIN pg_class AS c2 ON c2.oid = i.indexrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, n) \
             JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum = k.attnum \
             WHERE n.nspname = $1 AND c.relname = $2 \
             GROUP BY c2.relname, i.indisunique, i.indisprimary \
             ORDER BY c2.relname",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(|(name, unique, primary, columns)| IndexMeta {
                index_type: if primary {
                    "PRIMARY"
                } else if unique {
                    "UNIQUE"
                } else {
                    "INDEX"
                }
                .to_string(),
                name,
                columns,
                unique,
            })
            .collect())
    }

    /// 列出 PostgreSQL 表的约束（FR-241）：pg_constraint 归组，
    /// reference 为 `pg_get_constraintdef` 完整定义文本（含外键引用与 CHECK 表达式）。
    pub async fn list_constraints(
        &self,
        scope: &MetadataScope,
        table: &str,
    ) -> Result<Vec<ConstraintMeta>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let rows = sqlx::query_as::<_, (String, String, Option<Vec<String>>, Option<String>)>(
            "SELECT con.conname, \
                    CASE con.contype \
                        WHEN 'p' THEN 'PRIMARY KEY' \
                        WHEN 'f' THEN 'FOREIGN KEY' \
                        WHEN 'u' THEN 'UNIQUE' \
                        ELSE 'CHECK' \
                    END, \
                    (SELECT array_agg(a.attname ORDER BY k.n) \
                     FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, n) \
                     JOIN pg_attribute AS a \
                       ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns, \
                    pg_get_constraintdef(con.oid) AS definition \
             FROM pg_constraint AS con \
             JOIN pg_class AS c ON c.oid = con.conrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 \
             ORDER BY con.conname",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(
                |(name, constraint_type, columns, definition)| ConstraintMeta {
                    name,
                    constraint_type,
                    columns: columns.unwrap_or_default(),
                    reference: definition,
                },
            )
            .collect())
    }

    /// 获取视图或物化视图定义 DDL（R5）。不存在或非视图时返回 `None`。
    pub async fn get_view_definition(
        &self,
        scope: &MetadataScope,
        view: &str,
    ) -> Result<Option<String>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let row = sqlx::query_as::<_, (String, Option<String>)>(
            "SELECT c.relkind::text, pg_get_viewdef(c.oid, true) \
             FROM pg_class AS c \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('v', 'm')",
        )
        .bind(schema)
        .bind(view)
        .fetch_optional(&self.pool)
        .await
        .map_err(query_failed)?;
        let Some((relkind, Some(def))) = row else {
            return Ok(None);
        };
        let body = def.trim().trim_end_matches(';').trim();
        if body.is_empty() {
            return Ok(None);
        }
        let target = format!("{}.{}", quote_pg_ident(schema), quote_pg_ident(view));
        let ddl = if relkind == "m" {
            format!("CREATE MATERIALIZED VIEW {target} AS\n{body};")
        } else {
            format!("CREATE OR REPLACE VIEW {target} AS\n{body};")
        };
        Ok(Some(ddl))
    }

    /// 列出表的非内部触发器（R5），从 `pg_trigger` 解码触发时机、事件集合与定义 DDL。
    pub async fn list_triggers(
        &self,
        scope: &MetadataScope,
        table: &str,
    ) -> Result<Vec<TriggerMeta>, DriverError> {
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let rows = sqlx::query_as::<_, (String, i32, String)>(
            "SELECT t.tgname, t.tgtype::INT4, pg_get_triggerdef(t.oid, true) \
             FROM pg_trigger AS t \
             JOIN pg_class AS c ON c.oid = t.tgrelid \
             JOIN pg_namespace AS n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 \
               AND c.relname = $2 \
               AND NOT t.tgisinternal \
             ORDER BY t.tgname",
        )
        .bind(schema)
        .bind(table)
        .fetch_all(&self.pool)
        .await
        .map_err(query_failed)?;
        Ok(rows
            .into_iter()
            .map(|(name, tgtype, statement)| {
                let (timing, event) = decode_pg_trigger_type(tgtype);
                TriggerMeta {
                    name,
                    event,
                    timing,
                    statement,
                }
            })
            .collect())
    }

    /// 执行 PostgreSQL SQL，默认使用编辑器 10 万行硬上限。
    pub async fn query(&self, sql: &str) -> Result<RowSet, DriverError> {
        self.query_with_options(sql, QueryOptions::default(), CancellationToken::new())
            .await
    }

    /// 执行 PostgreSQL SQL，支持方言感知的行数上限、写确认与服务端原生取消。
    pub async fn query_with_options(
        &self,
        sql: &str,
        options: QueryOptions,
        cancel_token: CancellationToken,
    ) -> Result<RowSet, DriverError> {
        if cancel_token.is_cancelled() {
            return Err(DriverError::QueryCancelled);
        }
        let prepared = prepare_query_sql_for_dialect(sql, &options, SqlDialect::PostgreSql)?;
        // 同 MySQL：事务控制语句必须走独占 session，禁止泄漏到 pool 连接（FR-244）
        if matches!(prepared.kind, PreparedSqlKind::TxControl(_)) {
            return Err(DriverError::TxRequiresSession);
        }
        self.execute_prepared(&prepared, options.read_timeout, cancel_token)
            .await
    }

    /// 按已分类语句在 pool 新连接上执行（`query` / `query_many` 共用）。
    /// 仅对 `PreparedSqlKind::Read` 启用 `read_timeout`；写语句不启用。
    async fn execute_prepared(
        &self,
        prepared: &PreparedSql,
        read_timeout: Option<Duration>,
        cancel_token: CancellationToken,
    ) -> Result<RowSet, DriverError> {
        match prepared.kind {
            PreparedSqlKind::Read {
                limit,
                server_capped,
            } => run_with_read_timeout(read_timeout, &cancel_token, |exec_token| async move {
                let mut conn = tokio::select! {
                    biased;
                    _ = exec_token.cancelled() => return Err(DriverError::QueryCancelled),
                    res = self.pool.acquire() => res.map_err(query_failed)?,
                };
                let backend_pid: i32 = tokio::select! {
                    biased;
                    _ = exec_token.cancelled() => {
                        conn.close_on_drop();
                        return Err(DriverError::QueryCancelled);
                    }
                    res = sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut *conn) => {
                        res.map_err(query_failed)?
                    }
                };
                let columns = tokio::select! {
                    biased;
                    _ = exec_token.cancelled() => {
                        self.cancel_backend(backend_pid).await;
                        conn.close_on_drop();
                        return Err(DriverError::QueryCancelled);
                    }
                    res = describe_columns(&mut conn, &prepared.sql) => res?,
                };
                self.fetch_rows(
                    &prepared.sql,
                    columns,
                    FetchPolicy {
                        limit,
                        server_capped,
                        dirty: DirtyConnPolicy::Discard,
                    },
                    &mut conn,
                    backend_pid,
                    exec_token,
                )
                .await
                .map(|outcome| outcome.row_set)
            })
            .await,
            PreparedSqlKind::Write => {
                let mut conn = tokio::select! {
                    biased;
                    _ = cancel_token.cancelled() => return Err(DriverError::QueryCancelled),
                    res = self.pool.acquire() => res.map_err(query_failed)?,
                };
                let backend_pid: i32 = tokio::select! {
                    biased;
                    _ = cancel_token.cancelled() => {
                        conn.close_on_drop();
                        return Err(DriverError::QueryCancelled);
                    }
                    res = sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut *conn) => {
                        res.map_err(query_failed)?
                    }
                };
                let columns = tokio::select! {
                    biased;
                    _ = cancel_token.cancelled() => {
                        self.cancel_backend(backend_pid).await;
                        conn.close_on_drop();
                        return Err(DriverError::QueryCancelled);
                    }
                    res = describe_columns(&mut conn, &prepared.sql) => res?,
                };
                if columns.is_empty() {
                    self.execute_write(
                        &prepared.sql,
                        &mut conn,
                        backend_pid,
                        cancel_token,
                        DirtyConnPolicy::Discard,
                    )
                    .await
                } else {
                    // PostgreSQL DML ... RETURNING 既需要写确认，也应把结果行返回给用户。
                    self.fetch_rows(
                        &prepared.sql,
                        columns,
                        FetchPolicy {
                            limit: prepared.row_limit,
                            server_capped: false,
                            dirty: DirtyConnPolicy::Discard,
                        },
                        &mut conn,
                        backend_pid,
                        cancel_token,
                    )
                    .await
                    .map(|outcome| outcome.row_set)
                }
            }
            PreparedSqlKind::TxControl(_) => unreachable!("TxControl 已在 prepare 后拒绝"),
        }
    }

    /// 执行多语句脚本（FR-243）：拆分 → 预检 → 顺序执行，首错 / 取消中止。
    pub async fn query_many(
        &self,
        sql: &str,
        options: QueryOptions,
        cancel_token: CancellationToken,
    ) -> Result<MultiQueryResult, DriverError> {
        if cancel_token.is_cancelled() {
            return Err(DriverError::QueryCancelled);
        }
        let (statements, prepared_list) =
            prepare_statements(sql, &options, SqlDialect::PostgreSql)?;
        let driver = self.clone();
        let read_timeout = options.read_timeout;
        query_many_with(
            statements,
            prepared_list,
            move |prepared, token| {
                let driver = driver.clone();
                Box::pin(
                    async move { driver.execute_prepared(prepared, read_timeout, token).await },
                )
            },
            cancel_token,
        )
        .await
    }

    /// 浏览表数据（FR-242 / R3 / R4）：服务端筛选 / 排序 / 分页，COUNT 超时降级 None。
    /// PostgreSQL 只能浏览当前 database，scope 校验沿用 metadata 语义。
    pub async fn browse_table(
        &self,
        scope: &MetadataScope,
        table: &str,
        query: &TableBrowseQuery,
        cancel_token: CancellationToken,
    ) -> Result<TableBrowseResult, DriverError> {
        if cancel_token.is_cancelled() {
            return Err(DriverError::QueryCancelled);
        }
        // 尽早校验原生 WHERE，避免无效表达式占用连接或元数据查询
        validate_raw_where(query.raw_where.as_deref(), SqlDialect::PostgreSql)?;
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let from = format!("{}.{}", quote_pg_ident(schema), quote_pg_ident(table));

        // 存在结构化筛选条件时解析列类型，避免 `varchar_col IN (123)` 触发 PG 参数类型推断报错
        let prefetched_columns = if query.filters.is_empty() {
            None
        } else {
            Some(self.list_columns(scope, table).await?)
        };
        let column_types: HashMap<String, String> = prefetched_columns
            .as_ref()
            .map(|cols| {
                cols.iter()
                    .map(|col| (col.name.clone(), col.data_type.clone()))
                    .collect()
            })
            .unwrap_or_default();
        let (where_sql, binds) =
            build_pg_browse_where(&query.filters, query.raw_where.as_deref(), &column_types)?;

        let order_sql = query.order.as_ref().map_or(String::new(), |order| {
            format!(
                " ORDER BY {} {}",
                quote_pg_ident(&order.column),
                if order.descending { "DESC" } else { "ASC" }
            )
        });
        let limit = query.effective_limit();
        // 多取一行探测「是否有下一页」（COUNT 失败降级时仍保证分页行为正确）
        let data_sql = format!(
            "SELECT * FROM {from}{where_sql}{order_sql}\nLIMIT {} OFFSET {}",
            limit + 1,
            query.offset
        );
        let count_sql = format!("SELECT COUNT(*) FROM {from}{where_sql}");

        let binds = &binds;
        let data_sql = &data_sql;
        let count_sql = &count_sql;
        let (columns, mut data, total) =
            run_with_read_timeout(query.read_timeout, &cancel_token, |exec_token| async move {
                let mut conn = tokio::select! {
                    biased;
                    _ = exec_token.cancelled() => return Err(DriverError::QueryCancelled),
                    res = self.pool.acquire() => res.map_err(query_failed)?,
                };
                let backend_pid: i32 = tokio::select! {
                    biased;
                    _ = exec_token.cancelled() => {
                        conn.close_on_drop();
                        return Err(DriverError::QueryCancelled);
                    }
                    res = sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut *conn) => {
                        res.map_err(query_failed)?
                    }
                };

                let data_future = async {
                    let mut q = sqlx::query(data_sql);
                    for value in binds {
                        q = match value {
                            FilterValue::Int(v) => q.bind(*v),
                            FilterValue::Float(v) => q.bind(*v),
                            FilterValue::Text(v) => q.bind(v.clone()),
                        };
                    }
                    let mut rows = q.fetch(&mut *conn);
                    let mut columns: Vec<String> = Vec::new();
                    let mut data: Vec<Vec<Option<String>>> = Vec::new();
                    loop {
                        tokio::select! {
                            biased;
                            _ = exec_token.cancelled() => {
                                drop(rows);
                                self.cancel_backend(backend_pid).await;
                                conn.close_on_drop();
                                return Err(DriverError::QueryCancelled);
                            }
                            row = rows.try_next() => {
                                let row = match row {
                                    Ok(row) => row,
                                    Err(_) if exec_token.is_cancelled() => {
                                        drop(rows);
                                        conn.close_on_drop();
                                        return Err(DriverError::QueryCancelled);
                                    }
                                    Err(error) => return Err(query_failed(error)),
                                };
                                let Some(row) = row else { break; };
                                if columns.is_empty() {
                                    columns = row.columns().iter().map(|column| column.name().to_string()).collect();
                                }
                                data.push((0..row.columns().len()).map(|index| postgres_cell_to_string(&row, index)).collect());
                            }
                        }
                    }
                    Ok((columns, data))
                };
                let count_future = self.count_rows(count_sql, binds, &exec_token);
                let (data_result, total) = tokio::join!(data_future, count_future);
                let (columns, data) = data_result?;
                Ok((columns, data, total))
            })
            .await?;

        // 列头补空：0 行结果集也展示表头。从 metadata 取（PG describe 带 $N 参数
        // 的语句可能推断不出参数类型；list_columns 顺序与 SELECT * 一致）
        let columns = if columns.is_empty() {
            match prefetched_columns {
                Some(cols) => cols.into_iter().map(|column| column.name).collect(),
                None => self
                    .list_columns(scope, table)
                    .await?
                    .into_iter()
                    .map(|column| column.name)
                    .collect(),
            }
        } else {
            columns
        };

        let has_next_page = match total {
            Some(total) => query.offset + limit < total as usize,
            None => data.len() > limit,
        };
        data.truncate(limit);
        Ok(TableBrowseResult {
            row_set: RowSet {
                columns,
                rows: data,
                truncated: false,
            },
            total,
            has_next_page,
        })
    }

    /// COUNT 查询：独立连接 + 5s 超时 + 可取消；超时/取消时主动 cancel_backend 并销毁连接，降级 None。
    async fn count_rows(
        &self,
        sql: &str,
        binds: &[FilterValue],
        cancel_token: &CancellationToken,
    ) -> Option<u64> {
        let mut conn = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => return None,
            res = self.pool.acquire() => res.ok()?,
        };
        let count_pid: i32 = tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                conn.close_on_drop();
                return None;
            }
            res = sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut *conn) => res.ok()?,
        };
        let mut discard_conn = false;
        let count_opt = {
            let mut q = sqlx::query_scalar::<_, i64>(sql);
            for value in binds {
                q = match value {
                    FilterValue::Int(v) => q.bind(*v),
                    FilterValue::Float(v) => q.bind(*v),
                    FilterValue::Text(v) => q.bind(v.clone()),
                };
            }
            let query_fut = q.fetch_one(&mut *conn);
            tokio::pin!(query_fut);
            let sleep = tokio::time::sleep(Duration::from_secs(5));
            tokio::pin!(sleep);
            tokio::select! {
                biased;
                _ = cancel_token.cancelled() => {
                    discard_conn = true;
                    None
                }
                _ = &mut sleep => {
                    discard_conn = true;
                    None
                }
                res = &mut query_fut => res.ok(),
            }
        };
        if discard_conn {
            self.cancel_backend(count_pid).await;
            conn.close_on_drop();
            return None;
        }
        count_opt.map(|count| count.max(0) as u64)
    }

    async fn fetch_rows(
        &self,
        sql: &str,
        mut columns: Vec<String>,
        policy: FetchPolicy,
        conn: &mut sqlx::pool::PoolConnection<sqlx::Postgres>,
        backend_pid: i32,
        cancel_token: CancellationToken,
    ) -> Result<FetchOutcome, DriverError> {
        let mut rows = sqlx::query(sql).fetch(&mut **conn);
        let mut data: Vec<Vec<Option<String>>> = Vec::new();
        let mut truncated = false;

        loop {
            tokio::select! {
                biased;
                _ = cancel_token.cancelled() => {
                    drop(rows);
                    self.cancel_backend(backend_pid).await;
                    if policy.dirty == DirtyConnPolicy::Discard {
                        conn.close_on_drop();
                    }
                    return Err(DriverError::QueryCancelled);
                }
                row = rows.try_next() => {
                    let row = match row {
                        Ok(row) => row,
                        Err(_) if cancel_token.is_cancelled() => {
                            drop(rows);
                            if policy.dirty == DirtyConnPolicy::Discard {
                                conn.close_on_drop();
                            }
                            return Err(DriverError::QueryCancelled);
                        }
                        Err(error) => return Err(query_failed(error)),
                    };
                    let Some(row) = row else { break; };
                    if columns.is_empty() {
                        columns = row.columns().iter().map(|column| column.name().to_string()).collect();
                    }
                    if data.len() >= policy.limit {
                        truncated = true;
                        break;
                    }
                    data.push((0..row.columns().len()).map(|index| postgres_cell_to_string(&row, index)).collect());
                }
            }
        }

        let mut conn_dirty = false;
        if truncated && !policy.server_capped {
            drop(rows);
            self.cancel_backend(backend_pid).await;
            conn_dirty = true;
            if policy.dirty == DirtyConnPolicy::Discard {
                conn.close_on_drop();
            }
        }

        Ok(FetchOutcome {
            row_set: RowSet {
                columns,
                rows: data,
                truncated,
            },
            conn_dirty,
        })
    }

    async fn execute_write(
        &self,
        sql: &str,
        conn: &mut sqlx::pool::PoolConnection<sqlx::Postgres>,
        backend_pid: i32,
        cancel_token: CancellationToken,
        dirty_policy: DirtyConnPolicy,
    ) -> Result<RowSet, DriverError> {
        tokio::select! {
            biased;
            _ = cancel_token.cancelled() => {
                self.cancel_backend(backend_pid).await;
                if dirty_policy == DirtyConnPolicy::Discard {
                    conn.close_on_drop();
                }
                Err(DriverError::QueryCancelled)
            }
            result = sqlx::query(sql).execute(&mut **conn) => {
                let result = result.map_err(query_failed)?;
                Ok(RowSet {
                    columns: vec!["affected_rows".to_string()],
                    rows: vec![vec![Some(result.rows_affected().to_string())]],
                    truncated: false,
                })
            }
        }
    }

    /// 批量应用表编辑（FR-250）：短事务独占一条连接，逐条参数化 DML，
    /// 全部成功才 COMMIT；任一失败 / 取消 / 影响行数异常整体回滚。
    pub async fn apply_table_edits(
        &self,
        scope: &MetadataScope,
        table: &str,
        pk_columns: &[String],
        edits: &[TableEdit],
        cancel_token: CancellationToken,
    ) -> Result<ApplyEditsResult, DriverError> {
        if cancel_token.is_cancelled() {
            return Err(DriverError::QueryCancelled);
        }
        if edits.is_empty() {
            return Ok(ApplyEditsResult { applied: 0 });
        }
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        // 主键权威校验：传入列集合必须与表真实主键一致（顺序无关），杜绝前端过期元数据
        let constraints = self.list_constraints(scope, table).await?;
        let actual: Option<std::collections::BTreeSet<&str>> = constraints
            .iter()
            .find(|c| c.constraint_type == "PRIMARY KEY")
            .map(|c| c.columns.iter().map(String::as_str).collect());
        let expected: std::collections::BTreeSet<&str> =
            pk_columns.iter().map(String::as_str).collect();
        match actual {
            Some(actual) if !actual.is_empty() && actual == expected => {}
            _ => return Err(DriverError::NoPrimaryKey),
        }

        // 读取目标表列元信息，按列真实类型生成参数绑定与安全 CAST（保留 text/varchar 前导零，
        // 并兼容 bool/uuid/date/timestamp/timestamptz/numeric/int*/float*/json/jsonb 等类型）。
        let columns = self.list_columns(scope, table).await?;
        let column_types: std::collections::HashMap<&str, &str> = columns
            .iter()
            .map(|col| (col.name.as_str(), col.data_type.as_str()))
            .collect();

        let table_sql = format!("{}.{}", quote_pg_ident(schema), quote_pg_ident(table));
        let mut conn = self.pool.acquire().await.map_err(query_failed)?;
        let backend_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *conn)
            .await
            .map_err(query_failed)?;
        conn.execute(sqlx::raw_sql("BEGIN"))
            .await
            .map_err(query_failed)?;

        let mut applied = 0usize;
        for (index, edit) in edits.iter().enumerate() {
            let Some((sql, binds)) =
                postgres_edits::build_pg_edit_sql(edit, &table_sql, &column_types)
            else {
                continue;
            };
            let mut q = sqlx::query(&sql);
            for value in &binds {
                q = match value {
                    postgres_edits::PgEditBind::Text(v) => q.bind(v.clone()),
                    postgres_edits::PgEditBind::Fallback(FilterValue::Int(v)) => q.bind(*v),
                    postgres_edits::PgEditBind::Fallback(FilterValue::Float(v)) => q.bind(*v),
                    postgres_edits::PgEditBind::Fallback(FilterValue::Text(v)) => q.bind(v.clone()),
                };
            }
            let outcome = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => {
                    // PG 取消后连接协议状态不可信（session 教训），直接销毁由服务端兜底回滚
                    self.cancel_backend(backend_pid).await;
                    conn.close_on_drop();
                    return Err(DriverError::QueryCancelled);
                }
                result = q.execute(&mut *conn) => result,
            };
            let done = match outcome {
                Ok(done) => done,
                Err(error) => {
                    Self::rollback_or_close(&mut conn).await;
                    return Err(DriverError::EditApplyFailed {
                        index,
                        detail: error.to_string(),
                    });
                }
            };
            // UPDATE / DELETE 期望恰好命中 1 行：0 行即他端并发改动，>1 行说明
            // 定位条件不唯一，两者都整体回滚报冲突
            if !matches!(edit, TableEdit::Insert { .. }) && done.rows_affected() != 1 {
                Self::rollback_or_close(&mut conn).await;
                return Err(DriverError::EditConflict { index });
            }
            applied += 1;
        }

        if let Err(error) = conn.execute(sqlx::raw_sql("COMMIT")).await {
            // COMMIT 失败销毁连接由服务端兜底回滚，杜绝「以为已提交」的中间态
            conn.close_on_drop();
            return Err(query_failed(error));
        }
        Ok(ApplyEditsResult { applied })
    }

    /// 批量插入行（FR-252）：参数化逐行 INSERT；transactional 时批内单事务，
    /// 失败整体回滚并定位批内行号；非事务模式逐行 autocommit 收集失败行。
    pub async fn bulk_insert_rows(
        &self,
        scope: &MetadataScope,
        table: &str,
        columns: &[String],
        rows: &[Vec<Option<String>>],
        transactional: bool,
        cancel_token: CancellationToken,
    ) -> Result<BulkInsertResult, DriverError> {
        if cancel_token.is_cancelled() {
            return Err(DriverError::QueryCancelled);
        }
        if rows.is_empty() {
            return Ok(BulkInsertResult {
                inserted: 0,
                failed_rows: vec![],
            });
        }
        if columns.is_empty() {
            return Err(DriverError::InvalidSql);
        }
        self.ensure_current_database(&scope.database).await?;
        let schema = scope
            .schema
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or(DriverError::SchemaRequired)?;
        let table_sql = format!("{}.{}", quote_pg_ident(schema), quote_pg_ident(table));
        let mut conn = self.pool.acquire().await.map_err(query_failed)?;
        let backend_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *conn)
            .await
            .map_err(query_failed)?;
        if transactional {
            conn.execute(sqlx::raw_sql("BEGIN"))
                .await
                .map_err(query_failed)?;
        }

        let mut inserted = 0usize;
        let mut failed_rows: Vec<usize> = Vec::new();
        for (index, row) in rows.iter().enumerate() {
            let (sql, binds) = build_insert_row(&table_sql, columns, row, quote_pg_ident, |n| {
                format!("${n}")
            });
            let mut q = sqlx::query(&sql);
            for value in &binds {
                q = match value {
                    FilterValue::Int(v) => q.bind(*v),
                    FilterValue::Float(v) => q.bind(*v),
                    FilterValue::Text(v) => q.bind(v.clone()),
                };
            }
            let outcome = tokio::select! {
                biased;
                _ = cancel_token.cancelled() => {
                    // PG 取消后连接协议状态不可信，直接销毁由服务端兜底回滚
                    self.cancel_backend(backend_pid).await;
                    conn.close_on_drop();
                    return Err(DriverError::QueryCancelled);
                }
                result = q.execute(&mut *conn) => result,
            };
            match outcome {
                Ok(_) => inserted += 1,
                Err(error) if transactional => {
                    Self::rollback_or_close(&mut conn).await;
                    return Err(DriverError::EditApplyFailed {
                        index,
                        detail: error.to_string(),
                    });
                }
                Err(_) => failed_rows.push(index),
            }
        }

        if transactional {
            if let Err(error) = conn.execute(sqlx::raw_sql("COMMIT")).await {
                conn.close_on_drop();
                return Err(query_failed(error));
            }
        }
        Ok(BulkInsertResult {
            inserted,
            failed_rows,
        })
    }

    /// 编辑事务失败路径：尽力 ROLLBACK；失败销毁连接（服务端在连接关闭时兜底回滚）。
    async fn rollback_or_close(conn: &mut sqlx::pool::PoolConnection<sqlx::Postgres>) {
        if conn.execute(sqlx::raw_sql("ROLLBACK")).await.is_err() {
            conn.close_on_drop();
        }
    }

    async fn ensure_current_database(&self, database: &str) -> Result<(), DriverError> {
        let current: String = sqlx::query_scalar("SELECT current_database()")
            .fetch_one(&self.pool)
            .await
            .map_err(query_failed)?;
        if current == database {
            Ok(())
        } else {
            Err(DriverError::DatabaseSwitchRequired)
        }
    }

    /// 从独立 control pool 调用 PostgreSQL 原生 `pg_cancel_backend`。
    async fn cancel_backend(&self, backend_pid: i32) {
        let _ = tokio::time::timeout(
            CONTROL_QUERY_TIMEOUT,
            sqlx::query_scalar::<_, bool>("SELECT pg_cancel_backend($1)")
                .bind(backend_pid)
                .fetch_one(&self.control_pool),
        )
        .await;
    }

    /// 幂等关闭 PostgreSQL 连接池。
    pub async fn close(&self) {
        self.pool.close().await;
        self.control_pool.close().await;
    }
}

impl Driver for PostgresDriver {
    fn kind(&self) -> DriverKind {
        DriverKind::PostgreSql
    }

    fn ping(&self) -> DriverFuture<'_, i64> {
        Box::pin(PostgresDriver::ping(self))
    }

    fn list_databases(&self) -> DriverFuture<'_, Vec<DatabaseMeta>> {
        Box::pin(PostgresDriver::list_databases(self))
    }

    fn list_schemas<'a>(&'a self, database: &'a str) -> DriverFuture<'a, Vec<SchemaMeta>> {
        Box::pin(PostgresDriver::list_schemas(self, database))
    }

    fn list_tables<'a>(&'a self, scope: &'a MetadataScope) -> DriverFuture<'a, Vec<TableMeta>> {
        Box::pin(PostgresDriver::list_tables(self, scope))
    }

    fn list_columns<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
    ) -> DriverFuture<'a, Vec<ColumnMeta>> {
        Box::pin(PostgresDriver::list_columns(self, scope, table))
    }

    fn list_indexes<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
    ) -> DriverFuture<'a, Vec<IndexMeta>> {
        Box::pin(PostgresDriver::list_indexes(self, scope, table))
    }

    fn list_constraints<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
    ) -> DriverFuture<'a, Vec<ConstraintMeta>> {
        Box::pin(PostgresDriver::list_constraints(self, scope, table))
    }

    fn get_view_definition<'a>(
        &'a self,
        scope: &'a MetadataScope,
        view: &'a str,
    ) -> DriverFuture<'a, Option<String>> {
        Box::pin(PostgresDriver::get_view_definition(self, scope, view))
    }

    fn list_triggers<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
    ) -> DriverFuture<'a, Vec<TriggerMeta>> {
        Box::pin(PostgresDriver::list_triggers(self, scope, table))
    }

    fn schema_overview<'a>(
        &'a self,
        scope: &'a MetadataScope,
    ) -> DriverFuture<'a, Vec<TableOverview>> {
        Box::pin(PostgresDriver::schema_overview(self, scope))
    }

    fn query<'a>(
        &'a self,
        sql: &'a str,
        options: QueryOptions,
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, RowSet> {
        Box::pin(PostgresDriver::query_with_options(
            self,
            sql,
            options,
            cancel_token,
        ))
    }

    fn begin_session(&self) -> DriverFuture<'_, Box<dyn DriverSession>> {
        Box::pin(async move {
            Ok(Box::new(PostgresSession::begin(self.clone()).await?) as Box<dyn DriverSession>)
        })
    }

    fn browse_table<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
        query: &'a TableBrowseQuery,
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, TableBrowseResult> {
        Box::pin(PostgresDriver::browse_table(
            self,
            scope,
            table,
            query,
            cancel_token,
        ))
    }

    fn query_many<'a>(
        &'a self,
        sql: &'a str,
        options: QueryOptions,
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, MultiQueryResult> {
        Box::pin(PostgresDriver::query_many(self, sql, options, cancel_token))
    }

    fn apply_table_edits<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
        pk_columns: &'a [String],
        edits: &'a [TableEdit],
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, ApplyEditsResult> {
        Box::pin(PostgresDriver::apply_table_edits(
            self,
            scope,
            table,
            pk_columns,
            edits,
            cancel_token,
        ))
    }

    fn bulk_insert_rows<'a>(
        &'a self,
        scope: &'a MetadataScope,
        table: &'a str,
        columns: &'a [String],
        rows: &'a [Vec<Option<String>>],
        transactional: bool,
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, BulkInsertResult> {
        Box::pin(PostgresDriver::bulk_insert_rows(
            self,
            scope,
            table,
            columns,
            rows,
            transactional,
            cancel_token,
        ))
    }

    fn close(&self) -> DriverCloseFuture<'_> {
        Box::pin(PostgresDriver::close(self))
    }
}

/// PostgreSQL 独占 session：BEGIN 后所有语句固定同一物理连接（FR-244）。
///
/// 与 MySQL 的差异：
/// - 取消用 `pg_cancel_backend`；取消 / 客户端截断后连接上可能有未消费的
///   行流残留，session 会发 `SELECT 1` 验证协议干净再继续使用，验证失败则
///   销毁连接并返回 SessionBroken（事务由服务端兜底回滚）。
/// - 出错（含取消）后事务进入 aborted 状态：`in_transaction` 保持 true，
///   需要用户显式 ROLLBACK 恢复，与 PG 语义一致。
/// - session 结束时先 `ROLLBACK`（若在事务中）再 `RESET ALL; CLOSE ALL; DISCARD TEMP`
///   清理会话状态归还 pool（不用 DISCARD ALL：它会清空 sqlx 的 prepared statement
///   cache，复用时报 "prepared statement does not exist"）；失败则销毁连接。
pub struct PostgresSession {
    driver: PostgresDriver,
    conn: Option<sqlx::pool::PoolConnection<sqlx::Postgres>>,
    backend_pid: i32,
    in_transaction: bool,
}

impl PostgresSession {
    /// 从主 pool 取一条连接并开启事务。
    async fn begin(driver: PostgresDriver) -> Result<Self, DriverError> {
        let mut conn = driver.pool.acquire().await.map_err(query_failed)?;
        let backend_pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *conn)
            .await
            .map_err(query_failed)?;
        conn.execute(sqlx::raw_sql("BEGIN"))
            .await
            .map_err(query_failed)?;
        Ok(Self {
            driver,
            conn: Some(conn),
            backend_pid,
            in_transaction: true,
        })
    }

    /// 归还 pool 前尽力清理会话状态；失败销毁连接（服务端兜底回滚）。
    async fn cleanup(mut conn: sqlx::pool::PoolConnection<sqlx::Postgres>, in_transaction: bool) {
        let steps = async {
            if in_transaction {
                conn.execute(sqlx::raw_sql("ROLLBACK")).await?;
            }
            // 清理会话状态但保留 prepared statement cache：DISCARD ALL 会 DEALLOCATE
            // 全部预备语句，sqlx 缓存的 sqlx_s_N 复用时报 "prepared statement does not exist"
            conn.execute(sqlx::raw_sql("RESET ALL; CLOSE ALL; DISCARD TEMP"))
                .await
        };
        let done = timeout(CONTROL_QUERY_TIMEOUT * 2, steps).await;
        if !matches!(done, Ok(Ok(_))) {
            conn.close_on_drop();
        }
    }

    /// 取消 / 客户端截断后验证连接协议干净；验证失败销毁连接并标记 session 失效。
    async fn verify_conn(&mut self) -> Result<(), DriverError> {
        let Some(conn) = self.conn.as_mut() else {
            return Err(DriverError::SessionBroken);
        };
        let check = timeout(
            CONTROL_QUERY_TIMEOUT,
            sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&mut **conn),
        )
        .await;
        if matches!(check, Ok(Ok(_))) {
            return Ok(());
        }
        // 协议已脏或连接已断：事务无法挽救，销毁连接由服务端兜底回滚
        self.in_transaction = false;
        if let Some(mut conn) = self.conn.take() {
            conn.close_on_drop();
        }
        Err(DriverError::SessionBroken)
    }

    /// commit / rollback 的公共路径；失败时销毁连接，杜绝事务状态中间态。
    async fn finish_tx(&mut self, stmt: &'static str) -> Result<(), DriverError> {
        if !self.in_transaction {
            return Err(DriverError::SessionNotInTransaction);
        }
        let Some(conn) = self.conn.as_mut() else {
            return Err(DriverError::SessionBroken);
        };
        match conn.execute(sqlx::raw_sql(stmt)).await {
            Ok(_) => {
                self.in_transaction = false;
                Ok(())
            }
            Err(error) => {
                self.in_transaction = false;
                if let Some(mut conn) = self.conn.take() {
                    conn.close_on_drop();
                }
                Err(query_failed(error))
            }
        }
    }
}

impl DriverSession for PostgresSession {
    fn query<'a>(
        &'a mut self,
        sql: &'a str,
        options: QueryOptions,
        cancel_token: CancellationToken,
    ) -> DriverFuture<'a, RowSet> {
        Box::pin(async move {
            if cancel_token.is_cancelled() {
                return Err(DriverError::QueryCancelled);
            }
            let prepared = prepare_query_sql_for_dialect(sql, &options, SqlDialect::PostgreSql)?;
            let Some(conn) = self.conn.as_mut() else {
                return Err(DriverError::SessionBroken);
            };
            let result = match prepared.kind {
                PreparedSqlKind::Read {
                    limit,
                    server_capped,
                } => {
                    run_with_read_timeout(options.read_timeout, &cancel_token, |exec_token| async {
                        let columns = tokio::select! {
                            biased;
                            _ = exec_token.cancelled() => return Err(DriverError::QueryCancelled),
                            res = describe_columns(conn, &prepared.sql) => res?,
                        };
                        self.driver
                            .fetch_rows(
                                &prepared.sql,
                                columns,
                                FetchPolicy {
                                    limit,
                                    server_capped,
                                    dirty: DirtyConnPolicy::Keep,
                                },
                                conn,
                                self.backend_pid,
                                exec_token,
                            )
                            .await
                            .map(|outcome| (outcome.row_set, outcome.conn_dirty))
                    })
                    .await
                }
                PreparedSqlKind::Write => {
                    let columns = describe_columns(conn, &prepared.sql).await?;
                    if columns.is_empty() {
                        self.driver
                            .execute_write(
                                &prepared.sql,
                                conn,
                                self.backend_pid,
                                cancel_token,
                                DirtyConnPolicy::Keep,
                            )
                            .await
                            .map(|row_set| (row_set, false))
                    } else {
                        // DML ... RETURNING：返回结果行
                        self.driver
                            .fetch_rows(
                                &prepared.sql,
                                columns,
                                FetchPolicy {
                                    limit: options.effective_limit(),
                                    server_capped: false,
                                    dirty: DirtyConnPolicy::Keep,
                                },
                                conn,
                                self.backend_pid,
                                cancel_token,
                            )
                            .await
                            .map(|outcome| (outcome.row_set, outcome.conn_dirty))
                    }
                }
                PreparedSqlKind::TxControl(tx) => {
                    // 事务控制语句走 simple protocol，执行很快，取消窗口可忽略
                    let result = conn
                        .execute(sqlx::raw_sql(&prepared.sql))
                        .await
                        .map_err(query_failed)?;
                    match tx {
                        TxControl::Begin => self.in_transaction = true,
                        TxControl::Commit | TxControl::Rollback => self.in_transaction = false,
                        TxControl::Neutral => {}
                    }
                    Ok((
                        RowSet {
                            columns: vec!["affected_rows".to_string()],
                            rows: vec![vec![Some(result.rows_affected().to_string())]],
                            truncated: false,
                        },
                        false,
                    ))
                }
            };
            // 取消（Err(QueryCancelled) / Err(QueryTimeout)）或客户端截断（conn_dirty）后验证协议干净
            let dirty = match &result {
                Ok((_, dirty)) => *dirty,
                Err(DriverError::QueryCancelled | DriverError::QueryTimeout) => true,
                Err(_) => false,
            };
            if dirty {
                self.verify_conn().await?;
            }
            result.map(|(row_set, _)| row_set)
        })
    }

    fn commit(&mut self) -> DriverFuture<'_, ()> {
        Box::pin(self.finish_tx("COMMIT"))
    }

    fn rollback(&mut self) -> DriverFuture<'_, ()> {
        Box::pin(self.finish_tx("ROLLBACK"))
    }

    fn close(&mut self) -> DriverCloseFuture<'_> {
        Box::pin(async move {
            let in_transaction = self.in_transaction;
            self.in_transaction = false;
            if let Some(conn) = self.conn.take() {
                Self::cleanup(conn, in_transaction).await;
            }
        })
    }

    fn in_transaction(&self) -> bool {
        self.in_transaction
    }
}

impl Drop for PostgresSession {
    fn drop(&mut self) {
        let Some(conn) = self.conn.take() else {
            return;
        };
        // 未经 close 的 session：后台尽力清理后归还，无 runtime 直接销毁连接
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(Self::cleanup(conn, self.in_transaction));
        } else {
            let mut conn = conn;
            conn.close_on_drop();
        }
    }
}

async fn connect_postgres_pool(
    opts: PgConnectOptions,
    max_connections: u32,
    connect_timeout: Option<Duration>,
) -> Result<PgPool, DriverError> {
    let future = PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(opts);
    match connect_timeout {
        Some(duration) => timeout(duration, future)
            .await
            .map_err(|_| DriverError::ConnectFailed("connection timeout".to_string()))?
            .map_err(|error| DriverError::ConnectFailed(error.to_string())),
        None => future
            .await
            .map_err(|error| DriverError::ConnectFailed(error.to_string())),
    }
}

async fn describe_columns(
    conn: &mut sqlx::pool::PoolConnection<sqlx::Postgres>,
    sql: &str,
) -> Result<Vec<String>, DriverError> {
    Ok((&mut **conn)
        .describe(sql)
        .await
        .map_err(query_failed)?
        .columns()
        .iter()
        .map(|column| column.name().to_string())
        .collect())
}

/// 把 PostgreSQL 动态结果集的单元格转成字符串；NULL 返回 None。
fn postgres_cell_to_string(row: &PgRow, index: usize) -> Option<String> {
    if let Ok(raw) = row.try_get_raw(index) {
        if raw.is_null() {
            return None;
        }
    }
    let type_name = row.column(index).type_info().name().to_uppercase();
    let decoded = match type_name.as_str() {
        "BOOL" => try_decode_postgres::<bool>(row, index),
        "INT2" => try_decode_postgres::<i16>(row, index),
        "INT4" => try_decode_postgres::<i32>(row, index),
        "INT8" => try_decode_postgres::<i64>(row, index),
        "FLOAT4" => try_decode_postgres::<f32>(row, index),
        "FLOAT8" => try_decode_postgres::<f64>(row, index),
        "NUMERIC" => try_decode_postgres::<bigdecimal::BigDecimal>(row, index),
        "DATE" => try_decode_postgres::<chrono::NaiveDate>(row, index),
        "TIME" => try_decode_postgres::<chrono::NaiveTime>(row, index),
        "TIMESTAMP" => try_decode_postgres::<chrono::NaiveDateTime>(row, index),
        "TIMESTAMPTZ" => try_decode_postgres::<chrono::DateTime<chrono::Utc>>(row, index),
        "JSON" | "JSONB" => try_decode_postgres::<sqlx::types::JsonValue>(row, index),
        "UUID" => decode_postgres_uuid(row, index),
        "BYTEA" => decode_postgres_bytes(row, index),
        "TEXT" | "VARCHAR" | "BPCHAR" | "NAME" | "UNKNOWN" => {
            try_decode_postgres::<String>(row, index)
        }
        _ => try_decode_postgres::<String>(row, index)
            .or_else(|| try_decode_postgres::<i64>(row, index))
            .or_else(|| try_decode_postgres::<f64>(row, index)),
    };
    Some(decoded.unwrap_or_else(|| "<unsupported>".to_string()))
}

fn try_decode_postgres<'row, T>(row: &'row PgRow, index: usize) -> Option<String>
where
    T: sqlx::Decode<'row, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + std::string::ToString,
{
    row.try_get::<T, _>(index)
        .ok()
        .map(|value| value.to_string())
}

fn decode_postgres_uuid(row: &PgRow, index: usize) -> Option<String> {
    let raw = row.try_get_raw(index).ok()?;
    let bytes = raw.as_bytes().ok()?;
    match raw.format() {
        sqlx::postgres::PgValueFormat::Text => std::str::from_utf8(bytes).ok().map(str::to_string),
        sqlx::postgres::PgValueFormat::Binary => {
            if bytes.len() != 16 {
                return None;
            }
            Some(format!(
                "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
                bytes[0],
                bytes[1],
                bytes[2],
                bytes[3],
                bytes[4],
                bytes[5],
                bytes[6],
                bytes[7],
                bytes[8],
                bytes[9],
                bytes[10],
                bytes[11],
                bytes[12],
                bytes[13],
                bytes[14],
                bytes[15]
            ))
        }
    }
}

fn decode_pg_trigger_type(tgtype: i32) -> (String, String) {
    let timing = if (tgtype & 64) != 0 {
        "INSTEAD OF"
    } else if (tgtype & 2) != 0 {
        "BEFORE"
    } else {
        "AFTER"
    }
    .to_string();

    let mut events = Vec::new();
    if (tgtype & 4) != 0 {
        events.push("INSERT");
    }
    if (tgtype & 16) != 0 {
        events.push("UPDATE");
    }
    if (tgtype & 8) != 0 {
        events.push("DELETE");
    }
    if (tgtype & 32) != 0 {
        events.push("TRUNCATE");
    }
    (timing, events.join(" / "))
}

fn decode_postgres_bytes(row: &PgRow, index: usize) -> Option<String> {
    row.try_get::<Vec<u8>, _>(index)
        .ok()
        .map(|bytes| match std::str::from_utf8(&bytes) {
            Ok(value) => value.to_string(),
            Err(_) => format!("<{} bytes>", bytes.len()),
        })
}
