//! 连真实 PostgreSQL 的 integration 测试。
//!
//! 测试默认忽略；配置 `TINY_SQL_TEST_POSTGRES_URL` 后用
//! `just test-postgres-integration` 执行。项目不为 integration 测试启动 Docker。

use std::str::FromStr;
use std::time::Duration;

use bigdecimal::BigDecimal;
use db_driver::{
    Driver, DriverError, MetadataScope, PostgresDriver, QueryOptions, QUERY_RESULT_LIMIT,
};
use tokio_util::sync::CancellationToken;

fn postgres_url() -> String {
    std::env::var("TINY_SQL_TEST_POSTGRES_URL")
        .ok()
        .filter(|value| !value.is_empty())
        .expect("未设置 TINY_SQL_TEST_POSTGRES_URL，不能把 PostgreSQL integration 记为通过")
}

async fn connect() -> PostgresDriver {
    PostgresDriver::connect_url(&postgres_url())
        .await
        .expect("PostgreSQL 连接失败")
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL：设置 TINY_SQL_TEST_POSTGRES_URL 后运行 just test-postgres-integration"]
async fn postgres_ping_returns_one() {
    let driver = connect().await;
    assert_eq!(driver.ping().await.expect("PostgreSQL ping 失败"), 1);
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_metadata_keeps_database_and_schema_layers() {
    let driver = connect().await;
    let databases = driver
        .list_databases()
        .await
        .expect("database metadata 失败");
    let current = databases
        .iter()
        .find(|database| database.is_current)
        .expect("应标记当前 database")
        .name
        .clone();

    let schemas = driver
        .list_schemas(&current)
        .await
        .expect("schema metadata 失败");
    assert!(schemas.iter().any(|schema| schema.name == "pg_catalog"));

    let scope = MetadataScope::postgresql(&current, "pg_catalog");
    let tables = driver
        .list_tables(&scope)
        .await
        .expect("table metadata 失败");
    assert!(tables.iter().any(|table| table.name == "pg_type"));

    let columns = driver
        .list_columns(&scope, "pg_type")
        .await
        .expect("column metadata 失败");
    assert!(columns.iter().any(|column| column.name == "typname"));

    let error = driver
        .list_schemas("tiny_sql_non_current_database")
        .await
        .expect_err("不能在同一 PostgreSQL 连接上静默切换 database");
    assert!(matches!(error, DriverError::DatabaseSwitchRequired));
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_query_decodes_values_and_enforces_guards() {
    let driver = connect().await;
    let result = driver
        .query(
            "SELECT NULL::TEXT AS null_value, \
                    DATE '2026-08-18' AS date_value, \
                    42::BIGINT AS integer_value, \
                    12.34::NUMERIC AS numeric_value, \
                    '{\"ok\":true}'::JSONB AS json_value",
        )
        .await
        .expect("PostgreSQL 基本类型解码失败");
    assert_eq!(
        result.columns,
        [
            "null_value",
            "date_value",
            "integer_value",
            "numeric_value",
            "json_value",
        ]
    );
    assert_eq!(result.rows.len(), 1);
    assert_eq!(result.rows[0][0], None);
    assert_eq!(result.rows[0][1].as_deref(), Some("2026-08-18"));
    assert_eq!(result.rows[0][2].as_deref(), Some("42"));
    assert_eq!(
        result.rows[0][3]
            .as_deref()
            .and_then(|value| BigDecimal::from_str(value).ok()),
        Some(BigDecimal::from_str("12.34").expect("测试数值应合法")),
    );
    assert_eq!(result.rows[0][4].as_deref(), Some("{\"ok\":true}"));

    let limited = driver
        .query_with_options(
            "SELECT generate_series(1, 3) AS value",
            QueryOptions {
                row_limit: 2,
                allow_write: false,
                read_timeout: None,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("PostgreSQL 行数上限查询失败");
    assert_eq!(limited.rows.len(), 2);
    assert!(limited.truncated);

    let error = driver
        .query_with_options(
            "SET application_name = 'tiny-sql-integration'",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect_err("未确认写操作必须拒绝");
    assert!(matches!(error, DriverError::WriteRequiresConfirmation));

    let write_result = driver
        .query_with_options(
            "SET application_name = 'tiny-sql-integration'",
            QueryOptions {
                row_limit: QUERY_RESULT_LIMIT,
                allow_write: true,
                read_timeout: None,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("确认后的 PostgreSQL 写操作应执行");
    assert_eq!(write_result.columns, ["affected_rows"]);
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_cancel_long_query_returns_query_cancelled() {
    let driver = connect().await;
    let query_driver = driver.clone();
    let cancel_token = CancellationToken::new();
    let query_token = cancel_token.clone();
    let task = tokio::spawn(async move {
        query_driver
            .query_with_options("SELECT pg_sleep(10)", QueryOptions::default(), query_token)
            .await
    });

    tokio::time::sleep(Duration::from_millis(150)).await;
    cancel_token.cancel();
    let result = tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("取消后 5 秒内应结束")
        .expect("query task 不应 panic");
    assert!(matches!(result, Err(DriverError::QueryCancelled)));
    assert_eq!(driver.ping().await.expect("取消后连接池应继续可用"), 1);
    driver.close().await;
}

// === FR-244 独占 session 与可靠事务 ===

fn write_opts() -> QueryOptions {
    QueryOptions {
        row_limit: 100,
        allow_write: true,
        read_timeout: None,
        ..Default::default()
    }
}

fn read_opts() -> QueryOptions {
    QueryOptions {
        row_limit: 100,
        allow_write: false,
        read_timeout: None,
        ..Default::default()
    }
}

async fn count_probe(driver: &PostgresDriver) -> String {
    driver
        .query("SELECT COUNT(*) FROM tx_session_probe")
        .await
        .expect("COUNT 查询失败")
        .rows[0][0]
        .clone()
        .expect("COUNT 不应为 NULL")
}

/// pool 路径必须拒绝事务控制语句，防事务状态泄漏给下一个借用者。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_pool_rejects_tx_control_statements() {
    let driver = connect().await;
    for sql in ["BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT sp1"] {
        let error = driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .expect_err("pool 路径必须拒绝事务控制语句");
        assert!(
            matches!(error, DriverError::TxRequiresSession),
            "{sql} 应返回 TxRequiresSession，实际: {error:?}"
        );
    }
    driver.close().await;
}

/// session 全流程：同连接证明、回滚、未提交 close 自动回滚、提交生效、aborted 恢复。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_session_pins_connection_and_handles_aborted() {
    let driver = connect().await;
    driver
        .query_with_options(
            "DROP TABLE IF EXISTS tx_session_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理旧表失败");
    driver
        .query_with_options(
            "CREATE TABLE tx_session_probe (id INT PRIMARY KEY)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("建表失败");

    // 同一连接证明：session 内两次 pg_backend_pid() 必须一致
    let mut session = driver.begin_session().await.expect("begin_session 失败");
    assert!(session.in_transaction());
    let first = session
        .query(
            "SELECT pg_backend_pid()",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("session 查询失败");
    let second = session
        .query(
            "SELECT pg_backend_pid()",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("session 查询失败");
    assert_eq!(
        first.rows[0][0], second.rows[0][0],
        "session 内所有语句必须落同一物理连接"
    );

    // 事务内写入 → ROLLBACK → 表仍为空
    session
        .query(
            "INSERT INTO tx_session_probe VALUES (1)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("事务内写入失败");
    session.rollback().await.expect("回滚失败");
    assert!(!session.in_transaction());
    assert_eq!(count_probe(&driver).await, "0", "回滚后表必须为空");

    // PG 特有：事务内出错进入 aborted，后续语句报错；ROLLBACK 后恢复可用
    session
        .query("BEGIN", read_opts(), CancellationToken::new())
        .await
        .expect("手写 BEGIN 应允许且免写确认");
    assert!(session.in_transaction());
    let aborted = session
        .query(
            "SELECT * FROM table_not_exists_12345",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect_err("不存在的表必须报错");
    assert!(matches!(aborted, DriverError::QueryFailed(_)));
    assert!(
        session.in_transaction(),
        "aborted 事务仍应标记为进行中（待 ROLLBACK 恢复）"
    );
    let still_aborted = session
        .query("SELECT 1", read_opts(), CancellationToken::new())
        .await
        .expect_err("aborted 事务内任何语句都应报 QueryFailed");
    assert!(matches!(still_aborted, DriverError::QueryFailed(_)));
    session
        .rollback()
        .await
        .expect("ROLLBACK 应能恢复 aborted 事务");
    assert!(!session.in_transaction());
    session.close().await;

    // 事务内写入 → close（未提交）→ 自动回滚
    let mut session = driver.begin_session().await.expect("begin_session 失败");
    session
        .query(
            "INSERT INTO tx_session_probe VALUES (2)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("事务内写入失败");
    session.close().await;
    assert_eq!(count_probe(&driver).await, "0", "close 未提交必须回滚");

    // 事务内写入 → COMMIT → 生效
    let mut session = driver.begin_session().await.expect("begin_session 失败");
    session
        .query(
            "INSERT INTO tx_session_probe VALUES (3)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("事务内写入失败");
    session.commit().await.expect("提交失败");
    assert_eq!(count_probe(&driver).await, "1", "提交后必须可见");
    session.close().await;

    driver
        .query_with_options(
            "DROP TABLE tx_session_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver.close().await;
}

// === FR-242 表数据服务端筛选 / 排序 / 分页 ===

/// 浏览查询：筛选、排序、分页与总行数（PG 方言：$N 占位符、双引号引用、严格类型绑定）。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_browse_table_filters_sorts_and_paginates() {
    use db_driver::{FilterOp, TableBrowseQuery, TableFilter, TableOrder};
    let driver = connect().await;
    driver
        .query_with_options(
            "DROP TABLE IF EXISTS tx_browse_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理旧表失败");
    driver
        .query_with_options(
            "CREATE TABLE tx_browse_probe (id INT PRIMARY KEY, name VARCHAR(50), note VARCHAR(50) NULL)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("建表失败");
    let mut values = Vec::new();
    for i in 1..=15 {
        let note = if i % 5 == 0 {
            "NULL".to_string()
        } else {
            format!("'n{i}'")
        };
        values.push(format!("({i}, 'name{i}', {note})"));
    }
    driver
        .query_with_options(
            &format!("INSERT INTO tx_browse_probe VALUES {}", values.join(",")),
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("写入测试数据失败");

    // 当前 database / public schema
    let current_db = driver
        .query("SELECT current_database()")
        .await
        .expect("查询当前库失败");
    let db_name = current_db.rows[0][0].clone().expect("库名不为空");
    let scope = MetadataScope::postgresql(db_name, "public");

    // 筛选 id > 10（数值绑定）+ 降序：5 行
    let filtered = driver
        .browse_table(
            &scope,
            "tx_browse_probe",
            &TableBrowseQuery {
                filters: vec![TableFilter {
                    column: "id".to_string(),
                    op: FilterOp::Gt,
                    value: "10".to_string(),
                }],
                order: Some(TableOrder {
                    column: "id".to_string(),
                    descending: true,
                }),
                limit: 10,
                offset: 0,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("浏览失败");
    assert_eq!(filtered.total, Some(5));
    assert!(!filtered.has_next_page);
    assert_eq!(filtered.row_set.rows.len(), 5);
    assert_eq!(filtered.row_set.rows[0][0].as_deref(), Some("15"));

    // 文本筛选（LIKE）+ 分页
    let page = driver
        .browse_table(
            &scope,
            "tx_browse_probe",
            &TableBrowseQuery {
                filters: vec![TableFilter {
                    column: "name".to_string(),
                    op: FilterOp::Like,
                    value: "name1%".to_string(),
                }],
                order: Some(TableOrder {
                    column: "id".to_string(),
                    descending: false,
                }),
                limit: 5,
                offset: 0,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("浏览失败");
    // name1, name10..name15 共 7 行
    assert_eq!(page.total, Some(7));
    assert!(page.has_next_page);
    assert_eq!(page.row_set.rows.len(), 5);

    // 空结果集仍返回列头（list_columns 兜底）
    let empty = driver
        .browse_table(
            &scope,
            "tx_browse_probe",
            &TableBrowseQuery {
                filters: vec![TableFilter {
                    column: "id".to_string(),
                    op: FilterOp::Gt,
                    value: "99999".to_string(),
                }],
                order: None,
                limit: 10,
                offset: 0,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("浏览失败");
    assert_eq!(empty.total, Some(0));
    assert_eq!(empty.row_set.columns, vec!["id", "name", "note"]);
    assert!(empty.row_set.rows.is_empty());

    driver
        .query_with_options(
            "DROP TABLE tx_browse_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver.close().await;
}

// === FR-241 索引与约束 metadata ===

/// schema_overview：一次查回当前 schema 的表 / 列 / 约束，结果与逐表查一致（FR-263）。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_schema_overview_matches_per_table_metadata() {
    let driver = connect().await;
    for sql in [
        "DROP TABLE IF EXISTS tx_ov_child",
        "DROP TABLE IF EXISTS tx_ov_parent",
        "CREATE TABLE tx_ov_parent (id INT PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE)",
        "CREATE TABLE tx_ov_child (\
            id INT PRIMARY KEY, \
            parent_id INT NOT NULL REFERENCES tx_ov_parent (id), \
            note VARCHAR(50) \
        )",
        "COMMENT ON TABLE tx_ov_parent IS '父表'",
        "COMMENT ON COLUMN tx_ov_parent.code IS '编码'",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .expect("准备测试表失败");
    }
    let scope = pg_current_scope(&driver).await;

    let overview = driver
        .schema_overview(&scope)
        .await
        .expect("schema_overview 失败");
    let parent = overview
        .iter()
        .find(|table| table.name == "tx_ov_parent")
        .expect("应包含 tx_ov_parent");
    assert_eq!(parent.comment.as_deref(), Some("父表"));
    let code = parent
        .columns
        .iter()
        .find(|column| column.name == "code")
        .expect("缺少 code 列");
    assert_eq!(code.comment.as_deref(), Some("编码"));
    assert!(!code.nullable);
    assert_eq!(code.column_key, "UNI");

    let child = overview
        .iter()
        .find(|table| table.name == "tx_ov_child")
        .expect("应包含 tx_ov_child");
    assert_eq!(
        child
            .columns
            .iter()
            .map(|column| column.name.as_str())
            .collect::<Vec<_>>(),
        vec!["id", "parent_id", "note"]
    );

    let per_table = driver
        .list_constraints(&scope, "tx_ov_child")
        .await
        .expect("list_constraints 失败");
    let batched_fk = child
        .constraints
        .iter()
        .find(|c| c.constraint_type == "FOREIGN KEY")
        .expect("批量结果缺少外键");
    let single_fk = per_table
        .iter()
        .find(|c| c.constraint_type == "FOREIGN KEY")
        .expect("逐表结果缺少外键");
    assert_eq!(batched_fk.name, single_fk.name);
    assert_eq!(batched_fk.columns, single_fk.columns);
    assert_eq!(batched_fk.reference, single_fk.reference);

    for sql in [
        "DROP TABLE IF EXISTS tx_ov_child",
        "DROP TABLE IF EXISTS tx_ov_parent",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .expect("清理失败");
    }
    driver.close().await;
}

/// list_indexes / list_constraints：主键、唯一索引、外键引用与 CHECK 正确归组（PG 方言）。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_list_indexes_and_constraints() {
    let driver = connect().await;
    driver
        .query_with_options(
            "DROP TABLE IF EXISTS tx_meta_child",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver
        .query_with_options(
            "DROP TABLE IF EXISTS tx_meta_parent",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver
        .query_with_options(
            "CREATE TABLE tx_meta_parent (id INT PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("建父表失败");
    driver
        .query_with_options(
            "CREATE TABLE tx_meta_child (\
                id INT PRIMARY KEY, \
                parent_id INT NOT NULL REFERENCES tx_meta_parent (id), \
                name VARCHAR(50) CHECK (name <> ''), \
                note VARCHAR(50) \
            )",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("建子表失败");
    driver
        .query_with_options(
            "CREATE INDEX idx_child_name ON tx_meta_child (name)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("建索引失败");

    let current_db = driver
        .query("SELECT current_database()")
        .await
        .expect("查询当前库失败");
    let db_name = current_db.rows[0][0].clone().expect("库名不为空");
    let scope = MetadataScope::postgresql(db_name, "public");

    let indexes = driver
        .list_indexes(&scope, "tx_meta_child")
        .await
        .expect("list_indexes 失败");
    let primary = indexes
        .iter()
        .find(|i| i.index_type == "PRIMARY")
        .expect("应有主键索引");
    assert_eq!(primary.columns, vec!["id"]);
    let idx_name = indexes
        .iter()
        .find(|i| i.name == "idx_child_name")
        .expect("应有 idx_child_name");
    assert_eq!(idx_name.index_type, "INDEX");
    assert!(!idx_name.unique);
    assert_eq!(idx_name.columns, vec!["name"]);

    let constraints = driver
        .list_constraints(&scope, "tx_meta_child")
        .await
        .expect("list_constraints 失败");
    let pk = constraints
        .iter()
        .find(|c| c.constraint_type == "PRIMARY KEY")
        .expect("应有 PRIMARY KEY 约束");
    assert_eq!(pk.columns, vec!["id"]);
    let fk = constraints
        .iter()
        .find(|c| c.constraint_type == "FOREIGN KEY")
        .expect("应有 FOREIGN KEY 约束");
    assert_eq!(fk.columns, vec!["parent_id"]);
    assert!(
        fk.reference
            .as_deref()
            .is_some_and(|r| r.contains("tx_meta_parent")),
        "外键定义应含引用目标: {:?}",
        fk.reference
    );
    let has_name_check = constraints.iter().any(|c| {
        c.constraint_type == "CHECK" && c.reference.as_deref().is_some_and(|r| r.contains("name"))
    });
    assert!(
        has_name_check,
        "应存在含 name 表达式的 CHECK 约束: {constraints:?}"
    );

    driver
        .query_with_options(
            "DROP TABLE tx_meta_child",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver
        .query_with_options(
            "DROP TABLE tx_meta_parent",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver.close().await;
}

// === FR-243 多语句执行 ===

/// 多语句脚本：逐条执行、dollar-quoted 函数体不切分、首错中止（PG 方言）。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_query_many_handles_dollar_quotes_and_errors() {
    let driver = connect().await;

    // dollar-quoted body 内的分号不切
    let result = driver
        .query_many(
            "SELECT $$a;b$$ AS s; SELECT 2 AS n",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect("多语句执行失败");
    assert_eq!(result.statements.len(), 2);
    assert!(matches!(
        &result.statements[0].outcome,
        db_driver::StatementOutcome::Ok { row_set } if row_set.rows[0][0].as_deref() == Some("a;b")
    ));

    // 首错中止
    let result = driver
        .query_many(
            "SELECT 1; SELECT * FROM table_not_exists_999; SELECT 3",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect("多语句应返回部分结果");
    assert!(matches!(
        result.statements[0].outcome,
        db_driver::StatementOutcome::Ok { .. }
    ));
    assert!(matches!(
        result.statements[1].outcome,
        db_driver::StatementOutcome::Error { .. }
    ));
    assert!(matches!(
        result.statements[2].outcome,
        db_driver::StatementOutcome::Skipped
    ));

    driver.close().await;
}

// === FR-250 编辑内核：apply_table_edits ===

use db_driver::{EditCell, TableEdit};

fn pg_cell(column: &str, value: Option<&str>) -> EditCell {
    EditCell {
        column: column.to_string(),
        value: value.map(str::to_string),
    }
}

async fn pg_current_scope(driver: &PostgresDriver) -> MetadataScope {
    let current: String = driver
        .query("SELECT current_database()")
        .await
        .expect("取当前库失败")
        .rows[0][0]
        .clone()
        .expect("current_database 不为 NULL");
    MetadataScope::postgresql(current, "public".to_string())
}

/// 建一张编辑测试表（表名全局唯一，并发测试互不干扰）。
async fn pg_setup_edit_table(driver: &PostgresDriver, table: &str, ddl: &str) {
    for sql in [format!("DROP TABLE IF EXISTS {table}"), ddl.to_string()] {
        driver
            .query_with_options(&sql, write_opts(), CancellationToken::new())
            .await
            .unwrap_or_else(|e| panic!("建表语句失败 {sql}: {e:?}"));
    }
}

/// 编辑批全流程：混合 Insert/Update/Delete 提交生效；NULL 与空串区分。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_apply_table_edits_commits_mixed_batch() {
    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "edit_batch",
        "CREATE TABLE edit_batch (id INT PRIMARY KEY, name VARCHAR(50), note VARCHAR(50) NULL)",
    )
    .await;
    let scope = pg_current_scope(&driver).await;
    let pk = vec!["id".to_string()];

    let edits = vec![
        TableEdit::Insert {
            values: vec![
                pg_cell("id", Some("1")),
                pg_cell("name", Some("alpha")),
                pg_cell("note", None),
            ],
        },
        TableEdit::Insert {
            values: vec![
                pg_cell("id", Some("2")),
                pg_cell("name", Some("")),
                pg_cell("note", Some("n2")),
            ],
        },
        TableEdit::Update {
            pk: vec![pg_cell("id", Some("1"))],
            changes: vec![
                pg_cell("name", Some("beta")),
                pg_cell("note", Some("含;分号")),
            ],
        },
        TableEdit::Insert {
            values: vec![
                pg_cell("id", Some("3")),
                pg_cell("name", Some("gamma")),
                pg_cell("note", None),
            ],
        },
        TableEdit::Delete {
            pk: vec![pg_cell("id", Some("3"))],
        },
    ];
    let result = driver
        .apply_table_edits(&scope, "edit_batch", &pk, &edits, CancellationToken::new())
        .await
        .expect("编辑批应成功");
    assert_eq!(result.applied, 5);

    let rows = driver
        .query_with_options(
            "SELECT id, name, note FROM edit_batch ORDER BY id",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("读取失败");
    assert_eq!(rows.rows.len(), 2, "Delete 应移除 id=3");
    assert_eq!(
        rows.rows[0][1].as_deref(),
        Some("beta"),
        "id=1 Update 应生效"
    );
    assert_eq!(rows.rows[0][2].as_deref(), Some("含;分号"));
    assert_eq!(rows.rows[1][1].as_deref(), Some(""), "空串不能变成 NULL");
    assert_eq!(rows.rows[1][2].as_deref(), Some("n2"), "note 值应保留");

    driver.close().await;
}

/// 中途失败整体回滚；无主键与主键不符拒绝；复合主键 Update。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_apply_table_edits_rolls_back_and_rejects_bad_pk() {
    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "edit_rollback",
        "CREATE TABLE edit_rollback (id INT PRIMARY KEY, name VARCHAR(50), note VARCHAR(50) NULL)",
    )
    .await;
    pg_setup_edit_table(
        &driver,
        "edit_nopk",
        "CREATE TABLE edit_nopk (id INT, name VARCHAR(50))",
    )
    .await;
    pg_setup_edit_table(
        &driver,
        "edit_composite",
        "CREATE TABLE edit_composite (a INT, b INT, val VARCHAR(50), PRIMARY KEY (a, b))",
    )
    .await;
    let scope = pg_current_scope(&driver).await;
    let pk = vec!["id".to_string()];

    driver
        .apply_table_edits(
            &scope,
            "edit_rollback",
            &pk,
            &[TableEdit::Insert {
                values: vec![
                    pg_cell("id", Some("9")),
                    pg_cell("name", Some("seed")),
                    pg_cell("note", None),
                ],
            }],
            CancellationToken::new(),
        )
        .await
        .expect("种子行应成功");

    let edits = vec![
        TableEdit::Insert {
            values: vec![
                pg_cell("id", Some("10")),
                pg_cell("name", Some("x")),
                pg_cell("note", None),
            ],
        },
        TableEdit::Insert {
            values: vec![
                pg_cell("id", Some("9")),
                pg_cell("name", Some("dup")),
                pg_cell("note", None),
            ],
        },
    ];
    let error = driver
        .apply_table_edits(
            &scope,
            "edit_rollback",
            &pk,
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect_err("主键重复必须失败");
    match error {
        DriverError::EditApplyFailed { index, .. } => assert_eq!(index, 1, "失败序号应为第 2 条"),
        other => panic!("应为 EditApplyFailed，实际 {other:?}"),
    }

    let rows = driver
        .query_with_options(
            "SELECT COUNT(*) FROM edit_rollback",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("读取失败");
    assert_eq!(rows.rows[0][0].as_deref(), Some("1"), "回滚后只剩种子行");

    // UPDATE 0 影响行 → EditConflict
    let error = driver
        .apply_table_edits(
            &scope,
            "edit_rollback",
            &pk,
            &[TableEdit::Update {
                pk: vec![pg_cell("id", Some("999"))],
                changes: vec![pg_cell("name", Some("ghost"))],
            }],
            CancellationToken::new(),
        )
        .await
        .expect_err("0 影响行必须报冲突");
    assert!(matches!(error, DriverError::EditConflict { index: 0 }));

    // 无主键表拒绝
    let error = driver
        .apply_table_edits(
            &scope,
            "edit_nopk",
            &["id".to_string()],
            &[TableEdit::Delete {
                pk: vec![pg_cell("id", Some("1"))],
            }],
            CancellationToken::new(),
        )
        .await
        .expect_err("无主键表必须拒绝");
    assert!(matches!(error, DriverError::NoPrimaryKey));

    // 主键列不符拒绝
    let error = driver
        .apply_table_edits(
            &scope,
            "edit_rollback",
            &["name".to_string()],
            &[TableEdit::Delete {
                pk: vec![pg_cell("id", Some("1"))],
            }],
            CancellationToken::new(),
        )
        .await
        .expect_err("主键列不符必须拒绝");
    assert!(matches!(error, DriverError::NoPrimaryKey));

    // 复合主键 Update
    let edits = vec![
        TableEdit::Insert {
            values: vec![
                pg_cell("a", Some("1")),
                pg_cell("b", Some("2")),
                pg_cell("val", Some("y")),
            ],
        },
        TableEdit::Update {
            pk: vec![pg_cell("a", Some("1")), pg_cell("b", Some("2"))],
            changes: vec![pg_cell("val", Some("y2"))],
        },
    ];
    let result = driver
        .apply_table_edits(
            &scope,
            "edit_composite",
            &["a".to_string(), "b".to_string()],
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect("复合主键编辑批应成功");
    assert_eq!(result.applied, 2);

    driver.close().await;
}

// === FR-252 批量插入：bulk_insert_rows ===

/// 批量插入（PG）：中止模式回滚、跳过模式收集失败行、空值语义。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_bulk_insert_rows_modes() {
    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "bulk_probe",
        "CREATE TABLE bulk_probe (id INT PRIMARY KEY, name VARCHAR(50), note VARCHAR(50) NULL)",
    )
    .await;
    let scope = pg_current_scope(&driver).await;
    let columns = vec!["id".to_string(), "name".to_string(), "note".to_string()];

    // 中止模式：主键重复整批回滚
    let rows = vec![
        vec![Some("1".into()), Some("a".into()), None],
        vec![Some("1".into()), Some("dup".into()), None],
    ];
    let error = driver
        .bulk_insert_rows(
            &scope,
            "bulk_probe",
            &columns,
            &rows,
            true,
            CancellationToken::new(),
        )
        .await
        .expect_err("中止模式主键重复必须失败");
    match error {
        DriverError::EditApplyFailed { index, .. } => assert_eq!(index, 1),
        other => panic!("应为 EditApplyFailed，实际 {other:?}"),
    }

    // 跳过模式
    let rows = vec![
        vec![Some("1".into()), Some("a".into()), None],
        vec![Some("2".into()), Some("".into()), Some("n2".into())],
        vec![Some("1".into()), Some("dup".into()), None],
    ];
    let result = driver
        .bulk_insert_rows(
            &scope,
            "bulk_probe",
            &columns,
            &rows,
            false,
            CancellationToken::new(),
        )
        .await
        .expect("跳过模式应返回报告");
    assert_eq!(result.inserted, 2);
    assert_eq!(result.failed_rows, vec![2]);

    let read = driver
        .query_with_options(
            "SELECT id, name, note FROM bulk_probe ORDER BY id",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("读取失败");
    assert_eq!(read.rows.len(), 2);
    assert_eq!(read.rows[0][2], None, "NULL 保持 NULL");
    assert_eq!(read.rows[1][1].as_deref(), Some(""), "空串保持空串");

    driver.close().await;
}

/// dump 导出风格的多行 VALUES INSERT：PG 方言拆分执行后数据一致（含转义往返）。
#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_dump_style_sql_roundtrip() {
    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "dump_roundtrip",
        "CREATE TABLE dump_roundtrip (id INT PRIMARY KEY, val VARCHAR(100) NULL)",
    )
    .await;

    let dump = "DROP TABLE IF EXISTS \"dump_roundtrip\";\n\
                CREATE TABLE \"dump_roundtrip\" (\"id\" integer NOT NULL, \"val\" varchar(100), PRIMARY KEY (\"id\"));\n\
                INSERT INTO \"dump_roundtrip\" (\"id\", \"val\") VALUES\n  \
                  (1, 'it''s'),\n  \
                  (2, '含\\反斜杠'),\n  \
                  (3, '两行\n数据'),\n  \
                  (4, NULL),\n  \
                  (5, '');";
    let result = driver
        .query_many(dump, write_opts(), CancellationToken::new())
        .await
        .expect("dump 风格脚本应执行成功");
    assert_eq!(result.statements.len(), 3);

    let rows = driver
        .query_with_options(
            "SELECT id, val FROM dump_roundtrip ORDER BY id",
            read_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("读取失败");
    assert_eq!(rows.rows.len(), 5);
    assert_eq!(rows.rows[0][1].as_deref(), Some("it's"), "单引号双写往返");
    // PG 标准字符串（standard_conforming_strings=on）：反斜杠是普通字符，导出原样写入
    assert_eq!(
        rows.rows[1][1].as_deref(),
        Some("含\\反斜杠"),
        "反斜杠转义往返"
    );
    assert_eq!(rows.rows[2][1].as_deref(), Some("两行\n数据"), "换行往返");
    assert_eq!(rows.rows[3][1], None, "NULL 往返");
    assert_eq!(rows.rows[4][1].as_deref(), Some(""), "空串往返");

    driver.close().await;
}

// === M4：PostgreSQL SSL 接线与完整 DDL 元数据（索引 / UNIQUE / CHECK / FK） ===

fn parse_pg_url_parts(url: &str) -> (String, u16, String, String, String) {
    let without_scheme = url
        .strip_prefix("postgres://")
        .or_else(|| url.strip_prefix("postgresql://"))
        .expect("TINY_SQL_TEST_POSTGRES_URL 应以 postgres:// 或 postgresql:// 开头");
    let before_query = without_scheme.split('?').next().unwrap_or(without_scheme);
    let (auth, host_db) = before_query.rsplit_once('@').expect("URL 应包含 user@host");
    let (user, password) = auth.split_once(':').unwrap_or((auth, ""));
    let (host_port, database) = host_db.split_once('/').unwrap_or((host_db, ""));
    let (host, port) = host_port
        .rsplit_once(':')
        .map(|(h, p)| (h, p.parse::<u16>().expect("端口应为合法 u16")))
        .unwrap_or((host_port, 5432));
    (
        host.to_string(),
        port,
        user.to_string(),
        password.to_string(),
        database.to_string(),
    )
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_connect_with_settings_wires_ssl_mode_and_classifies_errors() {
    use db_driver::{PostgresConnectSettings, PostgresTlsMode};

    let url = postgres_url();
    let (host, port, user, password, database) = parse_pg_url_parts(&url);

    // 显式 Disable 应正常建连（除非目标实例强制 hostssl，此时也应归入 ConnectFailed/Tls*）
    let driver = PostgresDriver::connect_with_settings(
        &host,
        port,
        &user,
        &password,
        &database,
        PostgresConnectSettings {
            ssl_mode: PostgresTlsMode::Disable,
            connect_timeout: Some(Duration::from_secs(5)),
            ..Default::default()
        },
    )
    .await
    .expect("Disable 模式连接本地测试库失败");
    assert_eq!(driver.ping().await.expect("ping 失败"), 1);
    driver.close().await;

    // Require/VerifyFull 连非 TLS 本地库或未配受信任 CA 时，不得误放行，应归类为 TLS 错误
    let tls_err = PostgresDriver::connect_with_settings(
        &host,
        port,
        &user,
        &password,
        &database,
        PostgresConnectSettings {
            ssl_mode: PostgresTlsMode::VerifyFull,
            connect_timeout: Some(Duration::from_secs(5)),
            ..Default::default()
        },
    )
    .await;
    if let Err(err) = tls_err {
        assert!(
            matches!(
                err,
                DriverError::TlsHandshakeFailed(_) | DriverError::TlsVerifyFailed(_)
            ),
            "VerifyFull 失败应分类为 TLS 错误，实际: {err:?}"
        );
    }

    // 不可达端口即使开 Require 也保持 ConnectFailed，不误报为 TLS 错误
    let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("分配临时端口失败");
    let closed_port = probe.local_addr().expect("读取临时端口失败").port();
    drop(probe);
    let conn_err = PostgresDriver::connect_with_settings(
        "127.0.0.1",
        closed_port,
        &user,
        &password,
        &database,
        PostgresConnectSettings {
            ssl_mode: PostgresTlsMode::Require,
            connect_timeout: Some(Duration::from_secs(3)),
            ..Default::default()
        },
    )
    .await
    .err()
    .expect("关闭端口必须连接失败");
    assert!(
        matches!(conn_err, DriverError::ConnectFailed(_)),
        "端口拒绝连接应为 ConnectFailed，实际: {conn_err:?}"
    );
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_ddl_metadata_captures_unique_check_fk_and_indexes() {
    let driver = connect().await;
    for sql in [
        "DROP TABLE IF EXISTS a_ddl_child",
        "DROP TABLE IF EXISTS z_ddl_parent",
        "CREATE TABLE z_ddl_parent (\
            id INT PRIMARY KEY, \
            code VARCHAR(32) NOT NULL, \
            CONSTRAINT uq_parent_code UNIQUE (code)\
        )",
        "CREATE TABLE a_ddl_child (\
            id INT PRIMARY KEY, \
            parent_id INT NOT NULL, \
            email VARCHAR(100) NOT NULL, \
            score INT NOT NULL, \
            CONSTRAINT uq_child_email UNIQUE (email), \
            CONSTRAINT chk_child_score CHECK (score >= 0), \
            CONSTRAINT fk_child_parent FOREIGN KEY (parent_id) REFERENCES z_ddl_parent (id)\
        )",
        "CREATE INDEX idx_child_parent ON a_ddl_child (parent_id)",
        "CREATE UNIQUE INDEX idx_child_lower_email ON a_ddl_child (lower(email))",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .unwrap_or_else(|e| panic!("准备 DDL 测试表失败 {sql}: {e:?}"));
    }

    let scope = pg_current_scope(&driver).await;
    let columns = driver
        .list_columns(&scope, "a_ddl_child")
        .await
        .expect("list_columns 失败");
    assert_eq!(columns.len(), 4);

    let constraints = driver
        .list_constraints(&scope, "a_ddl_child")
        .await
        .expect("list_constraints 失败");
    assert!(constraints
        .iter()
        .any(|c| c.constraint_type == "PRIMARY KEY" && c.columns == vec!["id"]));
    assert!(constraints
        .iter()
        .any(|c| c.name == "uq_child_email" && c.constraint_type == "UNIQUE"));
    assert!(constraints.iter().any(|c| {
        c.name == "chk_child_score"
            && c.constraint_type == "CHECK"
            && c.reference.as_deref().is_some_and(|r| r.contains("score"))
    }));
    assert!(constraints.iter().any(|c| {
        c.name == "fk_child_parent"
            && c.constraint_type == "FOREIGN KEY"
            && c.reference
                .as_deref()
                .is_some_and(|r| r.contains("z_ddl_parent"))
    }));

    let indexes = driver
        .list_indexes(&scope, "a_ddl_child")
        .await
        .expect("list_indexes 失败");
    assert!(indexes
        .iter()
        .any(|i| i.name == "idx_child_parent" && i.columns == vec!["parent_id"]));
    // UNIQUE 约束会自动伴生同名索引，DDL 重建层必须按约束名去重跳过
    assert!(indexes.iter().any(|i| i.name == "uq_child_email"));
    // 表达式索引 `lower(email)` 在 pg_index 里无普通列引用，不会出现在普通列索引中或不会生成空列索引
    assert!(!indexes.iter().any(|i| i.columns.is_empty()));

    for sql in [
        "DROP TABLE IF EXISTS a_ddl_child",
        "DROP TABLE IF EXISTS z_ddl_parent",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .expect("清理失败");
    }
    driver.close().await;
}

// === FR-261c PG 类型感知 apply_table_edits 与 Data Diff 集成测试 ===

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_apply_table_edits_preserves_leading_zeros_and_typed_columns() {
    use db_driver::{TableBrowseQuery, TableOrder};

    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "edit_typed_probe",
        "CREATE TABLE edit_typed_probe (
            id UUID PRIMARY KEY,
            code VARCHAR(10) NOT NULL,
            txt TEXT NOT NULL,
            ch CHAR(4) NOT NULL,
            flag BOOL NOT NULL,
            s INT2 NOT NULL,
            i INT4 NOT NULL,
            b INT8 NOT NULL,
            f4 FLOAT4 NOT NULL,
            f8 FLOAT8 NOT NULL,
            amt NUMERIC(10, 2) NOT NULL,
            d DATE NOT NULL,
            ts TIMESTAMP NOT NULL,
            tstz TIMESTAMPTZ NOT NULL,
            j JSON NOT NULL,
            jb JSONB NOT NULL
        )",
    )
    .await;
    let scope = pg_current_scope(&driver).await;
    let pk = vec!["id".to_string()];
    let uid = "550e8400-e29b-41d4-a716-446655440000";

    let insert = TableEdit::Insert {
        values: vec![
            pg_cell("id", Some(uid)),
            pg_cell("code", Some("007")),
            pg_cell("txt", Some("0042")),
            pg_cell("ch", Some("0001")),
            pg_cell("flag", Some("true")),
            pg_cell("s", Some("12")),
            pg_cell("i", Some("345")),
            pg_cell("b", Some("9000000000")),
            pg_cell("f4", Some("1.5")),
            pg_cell("f8", Some("2.25")),
            pg_cell("amt", Some("12.30")),
            pg_cell("d", Some("2026-08-18")),
            pg_cell("ts", Some("2026-08-18 10:20:30")),
            pg_cell("tstz", Some("2026-08-18 10:20:30 UTC")),
            pg_cell("j", Some("{\"a\":1}")),
            pg_cell("jb", Some("{\"ok\":true}")),
        ],
    };
    let applied = driver
        .apply_table_edits(
            &scope,
            "edit_typed_probe",
            &pk,
            &[insert],
            CancellationToken::new(),
        )
        .await
        .expect("类型感知 Insert 应成功");
    assert_eq!(applied.applied, 1);

    let page = driver
        .browse_table(
            &scope,
            "edit_typed_probe",
            &TableBrowseQuery {
                filters: vec![],
                order: Some(TableOrder {
                    column: "id".to_string(),
                    descending: false,
                }),
                limit: 10,
                offset: 0,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("browse_table 失败");
    assert_eq!(page.row_set.rows.len(), 1);
    let row = &page.row_set.rows[0];
    assert_eq!(row[0].as_deref(), Some(uid));
    assert_eq!(row[1].as_deref(), Some("007"), "VARCHAR 前导零必须保留");
    assert_eq!(row[2].as_deref(), Some("0042"), "TEXT 前导零必须保留");
    assert_eq!(row[3].as_deref(), Some("0001"), "CHAR 前导零必须保留");
    assert_eq!(row[4].as_deref(), Some("true"));
    assert_eq!(row[5].as_deref(), Some("12"));
    assert_eq!(row[6].as_deref(), Some("345"));
    assert_eq!(row[7].as_deref(), Some("9000000000"));
    assert_eq!(row[8].as_deref(), Some("1.5"));
    assert_eq!(row[9].as_deref(), Some("2.25"));
    assert_eq!(
        row[10]
            .as_deref()
            .and_then(|v| BigDecimal::from_str(v).ok()),
        Some(BigDecimal::from_str("12.30").unwrap())
    );
    assert_eq!(row[11].as_deref(), Some("2026-08-18"));
    assert_eq!(row[12].as_deref(), Some("2026-08-18 10:20:30"));
    assert_eq!(row[13].as_deref(), Some("2026-08-18 10:20:30 UTC"));
    assert_eq!(row[14].as_deref(), Some("{\"a\":1}"));
    assert_eq!(row[15].as_deref(), Some("{\"ok\":true}"));

    // Update 与 Delete 走 UUID 主键与类型感知绑定
    let updates = vec![TableEdit::Update {
        pk: vec![pg_cell("id", Some(uid))],
        changes: vec![
            pg_cell("code", Some("008")),
            pg_cell("flag", Some("false")),
            pg_cell("amt", Some("99.95")),
            pg_cell("jb", Some("{\"ok\":false}")),
        ],
    }];
    let res = driver
        .apply_table_edits(
            &scope,
            "edit_typed_probe",
            &pk,
            &updates,
            CancellationToken::new(),
        )
        .await
        .expect("类型感知 Update 应成功");
    assert_eq!(res.applied, 1);

    let after_update = driver
        .browse_table(
            &scope,
            "edit_typed_probe",
            &TableBrowseQuery {
                filters: vec![],
                order: None,
                limit: 10,
                offset: 0,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("读取更新结果失败");
    assert_eq!(after_update.row_set.rows[0][1].as_deref(), Some("008"));
    assert_eq!(after_update.row_set.rows[0][4].as_deref(), Some("false"));
    assert_eq!(
        after_update.row_set.rows[0][10]
            .as_deref()
            .and_then(|v| BigDecimal::from_str(v).ok()),
        Some(BigDecimal::from_str("99.95").unwrap())
    );
    assert_eq!(
        after_update.row_set.rows[0][15].as_deref(),
        Some("{\"ok\":false}")
    );

    let del = vec![TableEdit::Delete {
        pk: vec![pg_cell("id", Some(uid))],
    }];
    let res = driver
        .apply_table_edits(
            &scope,
            "edit_typed_probe",
            &pk,
            &del,
            CancellationToken::new(),
        )
        .await
        .expect("UUID 主键 Delete 应成功");
    assert_eq!(res.applied, 1);

    driver
        .query_with_options(
            "DROP TABLE IF EXISTS edit_typed_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("清理失败");
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_data_diff_compares_and_syncs_typed_rows() {
    use db_driver::{compare_table_data, DataDiffKind};

    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "dd_pg_src",
        "CREATE TABLE dd_pg_src (
            id UUID PRIMARY KEY,
            code VARCHAR(16) NOT NULL,
            active BOOL NOT NULL,
            amt NUMERIC(10, 2) NOT NULL,
            d DATE NOT NULL,
            payload JSONB
        )",
    )
    .await;
    pg_setup_edit_table(
        &driver,
        "dd_pg_dst",
        "CREATE TABLE dd_pg_dst (
            id UUID PRIMARY KEY,
            code VARCHAR(16) NOT NULL,
            active BOOL NOT NULL,
            amt NUMERIC(10, 2) NOT NULL,
            d DATE NOT NULL,
            payload JSONB
        )",
    )
    .await;
    pg_setup_edit_table(
        &driver,
        "dd_pg_bytea",
        "CREATE TABLE dd_pg_bytea (id INT PRIMARY KEY, raw BYTEA)",
    )
    .await;

    let id_same = "11111111-1111-1111-1111-111111111111";
    let id_mod = "22222222-2222-2222-2222-222222222222";
    let id_add = "33333333-3333-3333-3333-333333333333";
    let id_del = "44444444-4444-4444-4444-444444444444";

    driver
        .query_with_options(
            &format!(
                "INSERT INTO dd_pg_src VALUES
                  ('{id_same}', '001', true, 10.00, '2026-08-18', '{{\"v\":1}}'),
                  ('{id_mod}', '007', true, 25.50, '2026-08-19', '{{\"v\":2}}'),
                  ('{id_add}', '009', false, 99.00, '2026-08-20', NULL)"
            ),
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("填充源表失败");
    driver
        .query_with_options(
            &format!(
                "INSERT INTO dd_pg_dst VALUES
                  ('{id_same}', '001', true, 10.00, '2026-08-18', '{{\"v\":1}}'),
                  ('{id_mod}', '007', false, 20.00, '2026-08-19', '{{\"v\":1}}'),
                  ('{id_del}', '999', true, 1.00, '2026-08-17', NULL)"
            ),
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("填充目标表失败");

    let scope = pg_current_scope(&driver).await;

    // BYTEA 列必须被拒绝
    let bytea_err = compare_table_data(
        &driver,
        &scope,
        "dd_pg_bytea",
        &driver,
        &scope,
        "dd_pg_bytea",
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(bytea_err.i18n_key(), "error.diff.unsupported_column_type");

    let diff = compare_table_data(
        &driver,
        &scope,
        "dd_pg_src",
        &driver,
        &scope,
        "dd_pg_dst",
        CancellationToken::new(),
    )
    .await
    .expect("PG Data Diff 失败");
    assert_eq!(diff.unchanged_count, 1);
    assert_eq!(diff.rows.len(), 3);
    assert_eq!(diff.rows[0].kind, DataDiffKind::Modified);
    assert_eq!(diff.rows[1].kind, DataDiffKind::Added);
    assert_eq!(diff.rows[2].kind, DataDiffKind::Deleted);

    // 把全部差异转换为 TableEdit 在单事务同步到 dd_pg_dst
    let edits: Vec<TableEdit> = diff
        .rows
        .iter()
        .map(|row| match row.kind {
            DataDiffKind::Added => TableEdit::Insert {
                values: diff
                    .shared_columns
                    .iter()
                    .zip(row.source_values.as_ref().unwrap().iter())
                    .map(|(col, val)| pg_cell(col, val.as_deref()))
                    .collect(),
            },
            DataDiffKind::Modified => TableEdit::Update {
                pk: diff
                    .pk_columns
                    .iter()
                    .zip(row.pk_values.iter())
                    .map(|(col, val)| pg_cell(col, val.as_deref()))
                    .collect(),
                changes: row
                    .changed_columns
                    .iter()
                    .map(|&idx| {
                        pg_cell(
                            &diff.shared_columns[idx],
                            row.source_values.as_ref().unwrap()[idx].as_deref(),
                        )
                    })
                    .collect(),
            },
            DataDiffKind::Deleted => TableEdit::Delete {
                pk: diff
                    .pk_columns
                    .iter()
                    .zip(row.pk_values.iter())
                    .map(|(col, val)| pg_cell(col, val.as_deref()))
                    .collect(),
            },
        })
        .collect();

    let applied = driver
        .apply_table_edits(
            &scope,
            "dd_pg_dst",
            &diff.pk_columns,
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect("同步 PG 差异失败");
    assert_eq!(applied.applied, 3);

    let after = compare_table_data(
        &driver,
        &scope,
        "dd_pg_src",
        &driver,
        &scope,
        "dd_pg_dst",
        CancellationToken::new(),
    )
    .await
    .expect("二次对比失败");
    assert!(after.rows.is_empty(), "全量同步后差异应清零");
    assert_eq!(after.unchanged_count, 3);

    for sql in [
        "DROP TABLE IF EXISTS dd_pg_src",
        "DROP TABLE IF EXISTS dd_pg_dst",
        "DROP TABLE IF EXISTS dd_pg_bytea",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .expect("清理失败");
    }
    driver.close().await;
}

// === R3 / R4 / R5 集成测试（PostgreSQL） ===

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_browse_table_typed_in_not_in_and_raw_where() {
    use db_driver::{FilterOp, TableBrowseQuery, TableFilter, TableOrder};

    let driver = connect().await;
    pg_setup_edit_table(
        &driver,
        "r3_pg_probe",
        "CREATE TABLE r3_pg_probe (id INT PRIMARY KEY, code VARCHAR(32) NOT NULL, score INT NOT NULL)",
    )
    .await;
    driver
        .query_with_options(
            "INSERT INTO r3_pg_probe VALUES (1, '123', 10), (2, 'abc', 20), (3, '007', 30)",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .expect("填充失败");

    let scope = pg_current_scope(&driver).await;

    // 关键验证：varchar 列传纯数字与混合字符串 `123, abc` 均必须按 Text 绑定且不报错
    let page = driver
        .browse_table(
            &scope,
            "r3_pg_probe",
            &TableBrowseQuery {
                filters: vec![
                    TableFilter {
                        column: "code".to_string(),
                        op: FilterOp::In,
                        value: "123\nabc".to_string(),
                    },
                    TableFilter {
                        column: "id".to_string(),
                        op: FilterOp::NotIn,
                        value: "1".to_string(),
                    },
                ],
                raw_where: Some("score >= 20".to_string()),
                order: Some(TableOrder {
                    column: "id".to_string(),
                    descending: false,
                }),
                limit: 10,
                offset: 0,
                read_timeout: None,
            },
            CancellationToken::new(),
        )
        .await
        .expect("PG varchar_col IN (123, abc) 不应报错");
    assert_eq!(page.total, Some(1));
    assert_eq!(page.row_set.rows[0][1].as_deref(), Some("abc"));

    // 危险原生 WHERE 必须拒绝
    for bad in [
        "id = $1",
        "1=1; DROP TABLE r3_pg_probe",
        "1=1 UNION SELECT 1",
    ] {
        let err = driver
            .browse_table(
                &scope,
                "r3_pg_probe",
                &TableBrowseQuery {
                    raw_where: Some(bad.to_string()),
                    limit: 10,
                    ..Default::default()
                },
                CancellationToken::new(),
            )
            .await
            .expect_err("危险 raw_where 必须拒绝");
        assert!(matches!(
            err,
            DriverError::InvalidSql | DriverError::MultipleStatements
        ));
    }

    driver
        .query_with_options(
            "DROP TABLE IF EXISTS r3_pg_probe",
            write_opts(),
            CancellationToken::new(),
        )
        .await
        .ok();
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_read_timeout_cancels_backend_and_keeps_pool_healthy() {
    let driver = connect().await;

    let err = tokio::time::timeout(
        Duration::from_secs(5),
        driver.query_with_options(
            "SELECT pg_sleep(5)",
            QueryOptions {
                row_limit: 10,
                allow_write: false,
                read_timeout: Some(Duration::from_millis(120)),
                ..Default::default()
            },
            CancellationToken::new(),
        ),
    )
    .await
    .expect("超时取消不应阻塞")
    .expect_err("应返回 QueryTimeout");
    assert!(matches!(err, DriverError::QueryTimeout), "实际: {err:?}");
    assert_eq!(err.i18n_key(), "error.driver.query_timeout");

    assert_eq!(driver.ping().await.expect("超时后连接池应可用"), 1);
    driver.close().await;
}

#[tokio::test]
#[ignore = "需要本地 PostgreSQL"]
async fn postgres_get_view_definition_and_list_triggers() {
    let driver = connect().await;
    for sql in [
        "DROP VIEW IF EXISTS r5_pg_view",
        "DROP MATERIALIZED VIEW IF EXISTS r5_pg_mview",
        "DROP TABLE IF EXISTS r5_pg_tbl CASCADE",
        "DROP FUNCTION IF EXISTS r5_pg_noop() CASCADE",
        "CREATE TABLE r5_pg_tbl (id INT PRIMARY KEY, name VARCHAR(32))",
        "CREATE VIEW r5_pg_view AS SELECT id, name FROM r5_pg_tbl",
        "CREATE MATERIALIZED VIEW r5_pg_mview AS SELECT id FROM r5_pg_tbl",
        "CREATE FUNCTION r5_pg_noop() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql",
        "CREATE TRIGGER r5_tr_pg BEFORE INSERT OR UPDATE ON r5_pg_tbl FOR EACH ROW EXECUTE FUNCTION r5_pg_noop()",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .unwrap_or_else(|e| panic!("准备 R5 PG 对象失败 {sql}: {e:?}"));
    }

    let scope = pg_current_scope(&driver).await;
    let view_ddl = Driver::get_view_definition(&driver, &scope, "r5_pg_view")
        .await
        .expect("普通视图 DDL 查询失败")
        .expect("普通视图 DDL 不应为空");
    assert!(view_ddl.starts_with("CREATE OR REPLACE VIEW "));

    let mview_ddl = Driver::get_view_definition(&driver, &scope, "r5_pg_mview")
        .await
        .expect("物化视图 DDL 查询失败")
        .expect("物化视图 DDL 不应为空");
    assert!(mview_ddl.starts_with("CREATE MATERIALIZED VIEW "));

    assert_eq!(
        Driver::get_view_definition(&driver, &scope, "r5_pg_tbl")
            .await
            .expect("普通表查询失败"),
        None
    );

    let triggers = Driver::list_triggers(&driver, &scope, "r5_pg_tbl")
        .await
        .expect("list_triggers 失败");
    assert_eq!(triggers.len(), 1);
    assert_eq!(triggers[0].name, "r5_tr_pg");
    assert_eq!(triggers[0].timing, "BEFORE");
    assert_eq!(triggers[0].event, "INSERT / UPDATE");
    assert!(triggers[0].statement.contains("r5_tr_pg"));

    for sql in [
        "DROP VIEW IF EXISTS r5_pg_view",
        "DROP MATERIALIZED VIEW IF EXISTS r5_pg_mview",
        "DROP TABLE IF EXISTS r5_pg_tbl CASCADE",
        "DROP FUNCTION IF EXISTS r5_pg_noop() CASCADE",
    ] {
        driver
            .query_with_options(sql, write_opts(), CancellationToken::new())
            .await
            .ok();
    }
    driver.close().await;
}
