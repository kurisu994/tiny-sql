//! SQLite driver 的 integration 测试。
//!
//! 与 MySQL / PostgreSQL 不同，SQLite 不需要外部服务：每个用例在系统临时目录
//! 建一份独立的库文件，跑完即删，因此**不加 `#[ignore]`**，`just test` 直接覆盖。

use std::path::PathBuf;
use std::time::Duration;

use db_driver::{
    ApplyEditsResult, Driver, DriverError, EditCell, FilterOp, MetadataScope, QueryOptions,
    SqliteConnectSettings, SqliteDriver, StatementOutcome, TableBrowseQuery, TableEdit,
    TableFilter, TableOrder,
};
use tokio_util::sync::CancellationToken;

/// 一份用完即删的临时库文件。`Drop` 里连 `-wal` / `-shm` 一起清掉。
struct TempDb {
    path: PathBuf,
}

impl TempDb {
    fn new(name: &str) -> Self {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "tiny-sql-sqlite-{name}-{}-{:?}.db",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_file(&path);
        Self { path }
    }

    fn as_str(&self) -> &str {
        self.path.to_str().expect("临时路径应是合法 UTF-8")
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let mut path = self.path.clone().into_os_string();
            path.push(suffix);
            let _ = std::fs::remove_file(PathBuf::from(path));
        }
    }
}

fn write_options() -> QueryOptions {
    QueryOptions {
        row_limit: db_driver::QUERY_RESULT_LIMIT,
        allow_write: true,
        read_timeout: None,
        ..Default::default()
    }
}

fn scope() -> MetadataScope {
    MetadataScope::sqlite("main")
}

async fn open(db: &TempDb) -> SqliteDriver {
    SqliteDriver::connect_with_settings(
        db.as_str(),
        SqliteConnectSettings {
            create_if_missing: true,
            ..Default::default()
        },
    )
    .await
    .expect("SQLite 建库失败")
}

/// 建一份带主键 / 索引 / 外键的样例库。
async fn open_with_seed(db: &TempDb) -> SqliteDriver {
    let driver = open(db).await;
    let script = "
        CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL,
            age INTEGER,
            score REAL DEFAULT 0
        );
        CREATE UNIQUE INDEX idx_users_email ON users (email);
        CREATE TABLE orders (
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users (id),
            amount REAL NOT NULL
        );
        CREATE INDEX idx_orders_user ON orders (user_id);
        CREATE VIEW active_users AS SELECT id, email FROM users WHERE age IS NOT NULL;
        INSERT INTO users (email, age, score) VALUES
            ('a@example.com', 20, 1.5),
            ('b@example.com', 30, 2.5),
            ('c@example.com', NULL, 3.5);
        INSERT INTO orders (id, user_id, amount) VALUES (1, 1, 9.9), (2, 2, 19.9);
    ";
    let result = driver
        .query_many(script, write_options(), CancellationToken::new())
        .await
        .expect("初始化脚本执行失败");
    for statement in &result.statements {
        assert!(
            matches!(statement.outcome, StatementOutcome::Ok { .. }),
            "初始化语句失败：{}",
            statement.sql
        );
    }
    driver
}

#[tokio::test]
async fn sqlite_ping_returns_one() {
    let db = TempDb::new("ping");
    let driver = open(&db).await;
    assert_eq!(driver.ping().await.expect("ping 失败"), 1);
    driver.close().await;
}

#[tokio::test]
async fn sqlite_refuses_missing_file_instead_of_creating_it() {
    let db = TempDb::new("missing");
    let Err(error) = SqliteDriver::connect(db.as_str()).await else {
        panic!("文件不存在时应报连接失败");
    };
    assert_eq!(error.i18n_key(), "error.driver.connect_failed");
    assert!(!db.path.exists(), "连接失败不应留下空库文件");
}

#[tokio::test]
async fn sqlite_lists_main_database_and_user_objects() {
    let db = TempDb::new("metadata");
    let driver = open_with_seed(&db).await;

    let databases = driver
        .list_databases()
        .await
        .expect("database metadata 失败");
    assert!(databases
        .iter()
        .any(|d| d.name == "main" && d.is_current && !d.temporary));
    // 没建过临时表时，SQLite 不一定把 temp 放进 database_list
    assert!(databases.iter().all(|d| d.temporary == (d.name == "temp")));

    // SQLite 没有 schema 层级
    assert!(driver
        .list_schemas("main")
        .await
        .expect("schema metadata 失败")
        .is_empty());

    let tables = driver
        .list_tables(&scope())
        .await
        .expect("table metadata 失败");
    let names: Vec<&str> = tables.iter().map(|t| t.name.as_str()).collect();
    assert!(names.contains(&"users"));
    assert!(names.contains(&"orders"));
    assert!(names.contains(&"active_users"));
    // sqlite_sequence 等内部表不进列表
    assert!(!names.iter().any(|name| name.starts_with("sqlite_")));
    assert_eq!(
        tables
            .iter()
            .find(|t| t.name == "active_users")
            .map(|t| t.table_type.as_str()),
        Some("VIEW")
    );

    driver.close().await;
}

#[tokio::test]
async fn sqlite_columns_carry_key_markers_and_defaults() {
    let db = TempDb::new("columns");
    let driver = open_with_seed(&db).await;

    let columns = driver
        .list_columns(&scope(), "users")
        .await
        .expect("column metadata 失败");
    let by_name = |name: &str| {
        columns
            .iter()
            .find(|column| column.name == name)
            .unwrap_or_else(|| panic!("缺少列 {name}"))
    };

    assert_eq!(by_name("id").column_key, "PRI");
    assert!(!by_name("id").nullable);
    // 唯一索引单列 → UNI（与 MySQL 语义对齐）
    assert_eq!(by_name("email").column_key, "UNI");
    assert!(!by_name("email").nullable);
    assert!(by_name("age").nullable);
    assert_eq!(by_name("score").default_value.as_deref(), Some("0"));

    let order_columns = driver
        .list_columns(&scope(), "orders")
        .await
        .expect("orders column metadata 失败");
    let user_id = order_columns
        .iter()
        .find(|column| column.name == "user_id")
        .expect("缺少 user_id");
    assert_eq!(user_id.column_key, "MUL");

    driver.close().await;
}

#[tokio::test]
async fn sqlite_indexes_include_implicit_rowid_primary_key() {
    let db = TempDb::new("indexes");
    let driver = open_with_seed(&db).await;

    let indexes = driver
        .list_indexes(&scope(), "users")
        .await
        .expect("index metadata 失败");
    // INTEGER PRIMARY KEY 是 rowid 别名，index_list 里查不到，需要补出来
    let primary = indexes
        .iter()
        .find(|index| index.index_type == "PRIMARY")
        .expect("应补出隐式主键索引");
    assert_eq!(primary.columns, vec!["id".to_string()]);
    assert!(primary.unique);

    let unique = indexes
        .iter()
        .find(|index| index.name == "idx_users_email")
        .expect("缺少唯一索引");
    assert_eq!(unique.index_type, "UNIQUE");
    assert!(unique.unique);
    assert_eq!(unique.columns, vec!["email".to_string()]);

    driver.close().await;
}

#[tokio::test]
async fn sqlite_constraints_expose_primary_key_and_foreign_key() {
    let db = TempDb::new("constraints");
    let driver = open_with_seed(&db).await;

    let constraints = driver
        .list_constraints(&scope(), "orders")
        .await
        .expect("constraint metadata 失败");

    let pk = constraints
        .iter()
        .find(|c| c.constraint_type == "PRIMARY KEY")
        .expect("缺少主键约束");
    assert_eq!(pk.columns, vec!["id".to_string()]);

    let fk = constraints
        .iter()
        .find(|c| c.constraint_type == "FOREIGN KEY")
        .expect("缺少外键约束");
    assert_eq!(fk.columns, vec!["user_id".to_string()]);
    // 与 MySQL 同款 `目标表(列)` 文本，前端 ER / 外键跳转直接复用解析规则
    assert_eq!(fk.reference.as_deref(), Some("users(id)"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_schema_overview_returns_all_tables_with_columns_and_constraints() {
    let db = TempDb::new("overview");
    let driver = open_with_seed(&db).await;

    let overview = driver
        .schema_overview(&scope())
        .await
        .expect("schema overview 失败");

    let names: Vec<&str> = overview.iter().map(|table| table.name.as_str()).collect();
    assert!(names.contains(&"users"), "应包含 users：{names:?}");
    assert!(names.contains(&"orders"), "应包含 orders：{names:?}");

    let orders = overview
        .iter()
        .find(|table| table.name == "orders")
        .expect("缺少 orders");
    let id = orders
        .columns
        .iter()
        .find(|column| column.name == "id")
        .expect("缺少 id 列");
    assert_eq!(id.column_key, "PRI", "主键列应标 PRI");
    assert!(
        orders.columns.iter().any(|column| column.name == "user_id"),
        "应带出全部列"
    );

    let fk = orders
        .constraints
        .iter()
        .find(|c| c.constraint_type == "FOREIGN KEY")
        .expect("缺少外键约束");
    assert_eq!(fk.columns, vec!["user_id".to_string()]);
    assert_eq!(fk.reference.as_deref(), Some("users(id)"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_query_applies_row_limit_and_marks_truncation() {
    let db = TempDb::new("limit");
    let driver = open_with_seed(&db).await;

    let row_set = driver
        .query_with_options(
            "SELECT id, email FROM users ORDER BY id",
            QueryOptions {
                row_limit: 2,
                allow_write: false,
                read_timeout: None,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("查询失败");
    assert_eq!(row_set.columns, vec!["id".to_string(), "email".to_string()]);
    assert_eq!(row_set.rows.len(), 2);
    assert!(row_set.truncated, "行数超上限应标记截断");

    driver.close().await;
}

#[tokio::test]
async fn sqlite_query_decodes_null_and_value_types() {
    let db = TempDb::new("decode");
    let driver = open_with_seed(&db).await;

    let row_set = driver
        .query("SELECT age, score, email FROM users WHERE email = 'c@example.com'")
        .await
        .expect("查询失败");
    let row = &row_set.rows[0];
    assert_eq!(row[0], None, "SQL NULL 应解码为 None");
    assert_eq!(row[1].as_deref(), Some("3.5"));
    assert_eq!(row[2].as_deref(), Some("c@example.com"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_write_requires_confirmation_and_pragma_reads_freely() {
    let db = TempDb::new("guard");
    let driver = open_with_seed(&db).await;

    let error = driver
        .query_with_options(
            "DELETE FROM users",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect_err("未确认的写语句应被拒绝");
    assert!(matches!(error, DriverError::WriteRequiresConfirmation));

    // PRAGMA / EXPLAIN QUERY PLAN 按元数据读处理，不要求写确认
    driver
        .query_with_options(
            "PRAGMA table_info('users')",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect("PRAGMA 应可直接执行");
    driver
        .query_with_options(
            "EXPLAIN QUERY PLAN SELECT * FROM users",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect("EXPLAIN QUERY PLAN 应可直接执行");

    driver.close().await;
}

/// 回归：裸 VALUES 曾被追加 `LIMIT n`，而 SQLite 不接受该后缀，执行必报语法错误。
#[tokio::test]
async fn sqlite_bare_values_statement_executes() {
    let db = TempDb::new("values");
    let driver = open(&db).await;

    let row_set = driver
        .query_with_options(
            "VALUES (1), (2), (3)",
            QueryOptions {
                row_limit: 2,
                allow_write: false,
                read_timeout: None,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("裸 VALUES 应能执行");
    // 服务端不能封顶，靠客户端截断
    assert_eq!(row_set.rows.len(), 2);
    assert!(row_set.truncated);

    driver.close().await;
}

/// 回归：PRAGMA 曾被一律当元数据读放行，赋值形式会绕过写确认改写数据库文件。
#[tokio::test]
async fn sqlite_pragma_assignment_requires_write_confirmation() {
    let db = TempDb::new("pragma");
    let driver = open(&db).await;

    for sql in ["PRAGMA user_version = 42", "PRAGMA journal_mode = WAL"] {
        let error = driver
            .query_with_options(sql, QueryOptions::default(), CancellationToken::new())
            .await
            .expect_err("赋值形式的 PRAGMA 应要求写确认");
        assert!(
            matches!(error, DriverError::WriteRequiresConfirmation),
            "{sql}"
        );
    }
    // 未确认就被拦下，库没被改动
    let row_set = driver
        .query("PRAGMA user_version")
        .await
        .expect("查询形式的 PRAGMA 应直接放行");
    assert_eq!(row_set.rows[0][0].as_deref(), Some("0"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_transaction_control_requires_session() {
    let db = TempDb::new("txguard");
    let driver = open_with_seed(&db).await;

    let error = driver
        .query_with_options("BEGIN", write_options(), CancellationToken::new())
        .await
        .expect_err("pool 路径不能执行事务控制语句");
    assert!(matches!(error, DriverError::TxRequiresSession));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_browse_table_filters_orders_and_pages() {
    let db = TempDb::new("browse");
    let driver = open_with_seed(&db).await;

    let query = TableBrowseQuery {
        filters: vec![TableFilter {
            column: "age".to_string(),
            op: FilterOp::IsNotNull,
            value: String::new(),
        }],
        order: Some(TableOrder {
            column: "age".to_string(),
            descending: true,
        }),
        limit: 1,
        offset: 0,
        ..Default::default()
    };
    let result = driver
        .browse_table(&scope(), "users", &query, CancellationToken::new())
        .await
        .expect("浏览失败");
    assert_eq!(result.total, Some(2));
    assert!(result.has_next_page);
    assert_eq!(result.row_set.rows.len(), 1);
    let email_index = result
        .row_set
        .columns
        .iter()
        .position(|column| column == "email")
        .expect("缺少 email 列");
    assert_eq!(
        result.row_set.rows[0][email_index].as_deref(),
        Some("b@example.com"),
        "降序应先返回年龄最大的行"
    );

    driver.close().await;
}

#[tokio::test]
async fn sqlite_browse_table_keeps_headers_on_empty_result() {
    let db = TempDb::new("browse-empty");
    let driver = open_with_seed(&db).await;

    let query = TableBrowseQuery {
        filters: vec![TableFilter {
            column: "email".to_string(),
            op: FilterOp::Eq,
            value: "missing@example.com".to_string(),
        }],
        order: None,
        limit: 50,
        offset: 0,
        ..Default::default()
    };
    let result = driver
        .browse_table(&scope(), "users", &query, CancellationToken::new())
        .await
        .expect("浏览失败");
    assert!(result.row_set.rows.is_empty());
    assert_eq!(result.total, Some(0));
    assert!(!result.has_next_page);
    assert_eq!(
        result.row_set.columns,
        vec![
            "id".to_string(),
            "email".to_string(),
            "age".to_string(),
            "score".to_string()
        ],
        "0 行也要给出表头"
    );

    driver.close().await;
}

#[tokio::test]
async fn sqlite_apply_table_edits_commits_batch() {
    let db = TempDb::new("edits");
    let driver = open_with_seed(&db).await;

    let edits = vec![
        TableEdit::Insert {
            values: vec![
                EditCell {
                    column: "email".to_string(),
                    value: Some("d@example.com".to_string()),
                },
                EditCell {
                    column: "age".to_string(),
                    value: Some("40".to_string()),
                },
            ],
        },
        TableEdit::Update {
            pk: vec![EditCell {
                column: "id".to_string(),
                value: Some("1".to_string()),
            }],
            changes: vec![EditCell {
                column: "age".to_string(),
                value: None,
            }],
        },
        TableEdit::Delete {
            pk: vec![EditCell {
                column: "id".to_string(),
                value: Some("3".to_string()),
            }],
        },
    ];
    let ApplyEditsResult { applied } = driver
        .apply_table_edits(
            &scope(),
            "users",
            &["id".to_string()],
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect("编辑批应用失败");
    assert_eq!(applied, 3);

    let row_set = driver
        .query("SELECT COUNT(*) FROM users WHERE age IS NULL")
        .await
        .expect("校验查询失败");
    assert_eq!(row_set.rows[0][0].as_deref(), Some("1"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_apply_table_edits_rejects_wrong_primary_key() {
    let db = TempDb::new("edits-pk");
    let driver = open_with_seed(&db).await;

    let error = driver
        .apply_table_edits(
            &scope(),
            "users",
            &["email".to_string()],
            &[TableEdit::Delete {
                pk: vec![EditCell {
                    column: "email".to_string(),
                    value: Some("a@example.com".to_string()),
                }],
            }],
            CancellationToken::new(),
        )
        .await
        .expect_err("传入非真实主键应被拒绝");
    assert!(matches!(error, DriverError::NoPrimaryKey));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_apply_table_edits_reports_conflict_and_rolls_back() {
    let db = TempDb::new("edits-conflict");
    let driver = open_with_seed(&db).await;

    let edits = vec![
        TableEdit::Update {
            pk: vec![EditCell {
                column: "id".to_string(),
                value: Some("1".to_string()),
            }],
            changes: vec![EditCell {
                column: "age".to_string(),
                value: Some("99".to_string()),
            }],
        },
        // 不存在的行：影响行数 0，应整体回滚
        TableEdit::Update {
            pk: vec![EditCell {
                column: "id".to_string(),
                value: Some("9999".to_string()),
            }],
            changes: vec![EditCell {
                column: "age".to_string(),
                value: Some("1".to_string()),
            }],
        },
    ];
    let error = driver
        .apply_table_edits(
            &scope(),
            "users",
            &["id".to_string()],
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect_err("命中 0 行应报冲突");
    assert!(matches!(error, DriverError::EditConflict { index: 1 }));

    let row_set = driver
        .query("SELECT age FROM users WHERE id = 1")
        .await
        .expect("校验查询失败");
    assert_eq!(
        row_set.rows[0][0].as_deref(),
        Some("20"),
        "冲突应整体回滚，前一条 UPDATE 不能留下"
    );

    driver.close().await;
}

#[tokio::test]
async fn sqlite_bulk_insert_skips_failed_rows_without_transaction() {
    let db = TempDb::new("bulk");
    let driver = open_with_seed(&db).await;

    let rows = vec![
        vec![Some("e@example.com".to_string()), Some("50".to_string())],
        // email 上有唯一索引，重复值这一行会失败
        vec![Some("a@example.com".to_string()), Some("60".to_string())],
        vec![Some("f@example.com".to_string()), None],
    ];
    let result = driver
        .bulk_insert_rows(
            &scope(),
            "users",
            &["email".to_string(), "age".to_string()],
            &rows,
            false,
            CancellationToken::new(),
        )
        .await
        .expect("批量插入失败");
    assert_eq!(result.inserted, 2);
    assert_eq!(result.failed_rows, vec![1]);

    driver.close().await;
}

#[tokio::test]
async fn sqlite_bulk_insert_rolls_back_whole_batch_when_transactional() {
    let db = TempDb::new("bulk-tx");
    let driver = open_with_seed(&db).await;

    let before = driver
        .query("SELECT COUNT(*) FROM users")
        .await
        .expect("计数失败")
        .rows[0][0]
        .clone();

    let rows = vec![
        vec![Some("g@example.com".to_string())],
        vec![Some("a@example.com".to_string())],
    ];
    let error = driver
        .bulk_insert_rows(
            &scope(),
            "users",
            &["email".to_string()],
            &rows,
            true,
            CancellationToken::new(),
        )
        .await
        .expect_err("事务模式下失败行应整体回滚");
    assert!(matches!(
        error,
        DriverError::EditApplyFailed { index: 1, .. }
    ));

    let after = driver
        .query("SELECT COUNT(*) FROM users")
        .await
        .expect("计数失败")
        .rows[0][0]
        .clone();
    assert_eq!(before, after, "回滚后行数不变");

    driver.close().await;
}

#[tokio::test]
async fn sqlite_query_many_stops_at_first_error_and_skips_rest() {
    let db = TempDb::new("multi");
    let driver = open_with_seed(&db).await;

    let result = driver
        .query_many(
            "UPDATE users SET age = 21 WHERE id = 1; SELECT * FROM missing_table; SELECT 1;",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect("多语句执行返回失败");
    assert_eq!(result.statements.len(), 3);
    assert!(matches!(
        result.statements[0].outcome,
        StatementOutcome::Ok { .. }
    ));
    assert!(matches!(
        result.statements[1].outcome,
        StatementOutcome::Error { .. }
    ));
    assert!(matches!(
        result.statements[2].outcome,
        StatementOutcome::Skipped
    ));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_session_rolls_back_uncommitted_transaction_on_close() {
    let db = TempDb::new("session");
    let driver = open_with_seed(&db).await;

    let mut session = driver.begin_session().await.expect("开启 session 失败");
    assert!(session.in_transaction());
    // 先清子表再清父表：driver 显式开了外键约束，直接删 users 会被数据库挡下
    for sql in ["DELETE FROM orders", "DELETE FROM users"] {
        session
            .query(sql, write_options(), CancellationToken::new())
            .await
            .expect("session 内写入失败");
    }
    session.close().await;

    let row_set = driver
        .query("SELECT COUNT(*) FROM users")
        .await
        .expect("计数失败");
    assert_eq!(
        row_set.rows[0][0].as_deref(),
        Some("3"),
        "未提交事务应在 close 时回滚"
    );

    driver.close().await;
}

#[tokio::test]
async fn sqlite_session_commit_persists_and_clears_transaction_flag() {
    let db = TempDb::new("session-commit");
    let driver = open_with_seed(&db).await;

    let mut session = driver.begin_session().await.expect("开启 session 失败");
    session
        .query(
            "DELETE FROM users WHERE id = 3",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect("session 内写入失败");
    session.commit().await.expect("提交失败");
    assert!(!session.in_transaction());
    assert!(matches!(
        session.commit().await,
        Err(DriverError::SessionNotInTransaction)
    ));
    session.close().await;

    let row_set = driver
        .query("SELECT COUNT(*) FROM users")
        .await
        .expect("计数失败");
    assert_eq!(row_set.rows[0][0].as_deref(), Some("2"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_enforces_foreign_keys() {
    let db = TempDb::new("fk");
    let driver = open_with_seed(&db).await;

    // SQLite 自身默认关闭外键约束，driver 显式打开：删父行应被数据库挡下
    let error = driver
        .query_with_options(
            "DELETE FROM users WHERE id = 1",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect_err("被引用的父行不应删得掉");
    assert_eq!(error.i18n_key(), "error.driver.query_failed");

    driver.close().await;
}

#[tokio::test]
async fn sqlite_cancelled_token_short_circuits_query() {
    let db = TempDb::new("cancel");
    let driver = open_with_seed(&db).await;

    let token = CancellationToken::new();
    token.cancel();
    let error = driver
        .query_with_options("SELECT * FROM users", QueryOptions::default(), token)
        .await
        .expect_err("已取消的 token 应直接短路");
    assert!(matches!(error, DriverError::QueryCancelled));

    // 取消不应污染连接池：后续查询照常可用
    assert_eq!(driver.ping().await.expect("ping 失败"), 1);

    driver.close().await;
}

#[tokio::test]
async fn sqlite_read_only_connection_rejects_writes() {
    let db = TempDb::new("readonly");
    {
        let driver = open_with_seed(&db).await;
        driver.close().await;
    }

    let driver = SqliteDriver::connect_with_settings(
        db.as_str(),
        SqliteConnectSettings {
            read_only: true,
            ..Default::default()
        },
    )
    .await
    .expect("只读打开失败");

    // 读正常
    assert_eq!(
        driver
            .query("SELECT COUNT(*) FROM users")
            .await
            .expect("只读查询失败")
            .rows[0][0]
            .as_deref(),
        Some("3")
    );
    // 写被 SQLite 自身拒绝
    let error = driver
        .query_with_options(
            "DELETE FROM users",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect_err("只读连接不应允许写入");
    assert_eq!(error.i18n_key(), "error.driver.query_failed");

    driver.close().await;
}

// === FR-261c Data Diff 集成测试 ===

#[tokio::test]
async fn sqlite_data_diff_compares_and_syncs_subset_in_single_transaction() {
    use db_driver::{compare_table_data, DataDiffKind};

    let src_db = TempDb::new("diff-src");
    let dst_db = TempDb::new("diff-dst");
    let src = open(&src_db).await;
    let dst = open(&dst_db).await;

    src.query_many(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT, src_extra TEXT);
         INSERT INTO items (id, name, note, src_extra) VALUES
           (1, 'same', 'ok', 'x'),
           (2, 'empty-note', '', 'x'),
           (3, 'added-row', NULL, 'x');",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化源库失败");

    dst.query_many(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT, dst_extra TEXT);
         INSERT INTO items (id, name, note, dst_extra) VALUES
           (1, 'same', 'ok', 'y'),
           (2, 'empty-note', NULL, 'y'),
           (4, 'deleted-row', 'old', 'y');",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化目标库失败");

    let diff = compare_table_data(
        &src,
        &scope(),
        "items",
        &dst,
        &scope(),
        "items",
        CancellationToken::new(),
    )
    .await
    .expect("Data Diff 对比失败");

    assert_eq!(diff.pk_columns, vec!["id"]);
    assert_eq!(diff.shared_columns, vec!["id", "name", "note"]);
    assert_eq!(diff.unchanged_count, 1);
    assert_eq!(diff.rows.len(), 3);
    assert_eq!(diff.rows[0].kind, DataDiffKind::Modified);
    assert_eq!(diff.rows[0].changed_columns, vec![2]); // "" vs NULL
    assert_eq!(diff.rows[1].kind, DataDiffKind::Added);
    assert_eq!(diff.rows[2].kind, DataDiffKind::Deleted);

    // 仅勾选 Added 与 Modified，不删除 id=4
    let edits = vec![
        TableEdit::Update {
            pk: vec![EditCell {
                column: "id".to_string(),
                value: Some("2".to_string()),
            }],
            changes: vec![EditCell {
                column: "note".to_string(),
                value: Some(String::new()),
            }],
        },
        TableEdit::Insert {
            values: vec![
                EditCell {
                    column: "id".to_string(),
                    value: Some("3".to_string()),
                },
                EditCell {
                    column: "name".to_string(),
                    value: Some("added-row".to_string()),
                },
                EditCell {
                    column: "note".to_string(),
                    value: None,
                },
            ],
        },
    ];
    let applied = dst
        .apply_table_edits(
            &scope(),
            "items",
            &diff.pk_columns,
            &edits,
            CancellationToken::new(),
        )
        .await
        .expect("同步子集失败");
    assert_eq!(applied.applied, 2);

    // 复查：仅剩未勾选的 Deleted 行
    let after = compare_table_data(
        &src,
        &scope(),
        "items",
        &dst,
        &scope(),
        "items",
        CancellationToken::new(),
    )
    .await
    .expect("二次对比失败");
    assert_eq!(after.unchanged_count, 3);
    assert_eq!(after.rows.len(), 1);
    assert_eq!(after.rows[0].kind, DataDiffKind::Deleted);

    src.close().await;
    dst.close().await;
}

#[tokio::test]
async fn sqlite_data_diff_enforces_pk_blob_and_10000_row_limits() {
    use db_driver::compare_table_data;

    let src_db = TempDb::new("diff-guard-src");
    let dst_db = TempDb::new("diff-guard-dst");
    let src = open(&src_db).await;
    let dst = open(&dst_db).await;

    src.query_many(
        "CREATE TABLE no_pk (id INTEGER, val TEXT);
         CREATE TABLE with_blob (id INTEGER PRIMARY KEY, raw BLOB);
         CREATE TABLE big_tbl (id INTEGER PRIMARY KEY);
         WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 10001)
         INSERT INTO big_tbl (id) SELECT x FROM cnt;",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化测试表失败");
    dst.query_many(
        "CREATE TABLE no_pk (id INTEGER, val TEXT);
         CREATE TABLE with_blob (id INTEGER PRIMARY KEY, raw BLOB);
         CREATE TABLE big_tbl (id INTEGER PRIMARY KEY);",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化目标测试表失败");

    let err = compare_table_data(
        &src,
        &scope(),
        "no_pk",
        &dst,
        &scope(),
        "no_pk",
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.i18n_key(), "error.driver.no_primary_key");

    let err = compare_table_data(
        &src,
        &scope(),
        "with_blob",
        &dst,
        &scope(),
        "with_blob",
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.i18n_key(), "error.diff.unsupported_column_type");

    let err = compare_table_data(
        &src,
        &scope(),
        "big_tbl",
        &dst,
        &scope(),
        "big_tbl",
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.i18n_key(), "error.diff.table_too_large");

    src.close().await;
    dst.close().await;
}

/// 回归（FAIL-2）：SQLite TEXT/VARCHAR 主键 `"007"` 与普通列 `"007"`/`"12.30"` 的
/// `apply_table_edits` 及 Data Diff 同步往返不丢前导/尾随零、不误报 EditConflict。
#[tokio::test]
async fn sqlite_apply_table_edits_and_data_diff_preserve_text_zeros_and_pk() {
    use db_driver::compare_table_data;

    let src_db = TempDb::new("diff-zeros-src");
    let dst_db = TempDb::new("diff-zeros-dst");
    let src = open(&src_db).await;
    let dst = open(&dst_db).await;

    src.query_many(
        "CREATE TABLE codes (
            id TEXT PRIMARY KEY,
            code VARCHAR(16) NOT NULL,
            price_text TEXT NOT NULL
         );
         INSERT INTO codes (id, code, price_text) VALUES
           ('007', '007', '12.30'),
           ('008', '009', '00.50');",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化源库失败");

    dst.query_many(
        "CREATE TABLE codes (
            id TEXT PRIMARY KEY,
            code VARCHAR(16) NOT NULL,
            price_text TEXT NOT NULL
         );
         INSERT INTO codes (id, code, price_text) VALUES
           ('007', '000', '10.00');",
        write_options(),
        CancellationToken::new(),
    )
    .await
    .expect("初始化目标库失败");

    // 1. 直接 apply_table_edits 以 TEXT 主键 "007" 更新及插入 "009" 不应丢零或报 EditConflict
    let applied = dst
        .apply_table_edits(
            &scope(),
            "codes",
            &["id".to_string()],
            &[
                TableEdit::Update {
                    pk: vec![EditCell {
                        column: "id".to_string(),
                        value: Some("007".to_string()),
                    }],
                    changes: vec![
                        EditCell {
                            column: "code".to_string(),
                            value: Some("007".to_string()),
                        },
                        EditCell {
                            column: "price_text".to_string(),
                            value: Some("12.30".to_string()),
                        },
                    ],
                },
                TableEdit::Insert {
                    values: vec![
                        EditCell {
                            column: "id".to_string(),
                            value: Some("008".to_string()),
                        },
                        EditCell {
                            column: "code".to_string(),
                            value: Some("009".to_string()),
                        },
                        EditCell {
                            column: "price_text".to_string(),
                            value: Some("00.50".to_string()),
                        },
                    ],
                },
            ],
            CancellationToken::new(),
        )
        .await
        .expect("TEXT 主键 007 编辑不应冲突或丢零");
    assert_eq!(applied.applied, 2);

    // 2. Data Diff 二次比对必须完全一致（若丢零则会变成 "7" / "12.3" 再次出现差异）
    let diff = compare_table_data(
        &src,
        &scope(),
        "codes",
        &dst,
        &scope(),
        "codes",
        CancellationToken::new(),
    )
    .await
    .expect("Data Diff 对比失败");
    assert!(
        diff.rows.is_empty(),
        "同步后不得因丢零产生残余差异: {:?}",
        diff.rows
    );
    assert_eq!(diff.unchanged_count, 2);

    src.close().await;
    dst.close().await;
}

// === R3 / R4 / R5 集成测试 ===

#[tokio::test]
async fn sqlite_browse_table_supports_in_not_in_and_raw_where_guard() {
    let db = TempDb::new("r3-browse");
    let driver = open_with_seed(&db).await;

    // IN（换行/逗号混用）+ NOT IN
    let res = driver
        .browse_table(
            &scope(),
            "users",
            &TableBrowseQuery {
                filters: vec![
                    TableFilter {
                        column: "email".to_string(),
                        op: FilterOp::In,
                        value: "a@example.com\nc@example.com, x@example.com".to_string(),
                    },
                    TableFilter {
                        column: "id".to_string(),
                        op: FilterOp::NotIn,
                        value: "3".to_string(),
                    },
                ],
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
        .expect("IN / NOT IN 筛选失败");
    assert_eq!(res.total, Some(1));
    assert_eq!(res.row_set.rows.len(), 1);
    assert_eq!(res.row_set.rows[0][1].as_deref(), Some("a@example.com"));

    // 合法原生 WHERE（以 (<expr>) 包裹）
    let res = driver
        .browse_table(
            &scope(),
            "users",
            &TableBrowseQuery {
                raw_where: Some("age >= 20 AND score > 2.0 OR email = 'a@example.com'".to_string()),
                limit: 10,
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("合法 raw_where 失败");
    assert_eq!(res.total, Some(2));

    // 危险原生 WHERE 必须拒绝
    for bad in [
        "1=1; DROP TABLE users",
        "1=1 -- comment",
        "1=1 UNION SELECT 1,2,3,4",
        "1=1) OR (1=1",
    ] {
        let err = driver
            .browse_table(
                &scope(),
                "users",
                &TableBrowseQuery {
                    raw_where: Some(bad.to_string()),
                    limit: 10,
                    ..Default::default()
                },
                CancellationToken::new(),
            )
            .await
            .expect_err("危险 raw_where 必须拒绝");
        assert!(
            matches!(
                err,
                DriverError::InvalidSql | DriverError::MultipleStatements
            ),
            "bad=`{bad}` err={err:?}"
        );
    }

    driver.close().await;
}

#[tokio::test]
async fn sqlite_read_timeout_interrupts_slow_read_only_and_keeps_pool_healthy() {
    let db = TempDb::new("r4-timeout");
    let driver = open_with_seed(&db).await;

    // 构造一个会运行足够久的纯读递归 CTE
    let slow_sql = "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 100000000) SELECT SUM(x) FROM cnt";
    let err = driver
        .query_with_options(
            slow_sql,
            QueryOptions {
                row_limit: 10,
                allow_write: false,
                read_timeout: Some(Duration::from_millis(40)),
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect_err("慢读查询应触发超时");
    assert!(matches!(err, DriverError::QueryTimeout), "实际: {err:?}");
    assert_eq!(err.i18n_key(), "error.driver.query_timeout");

    // 连接池未被污染，后续查询正常
    assert_eq!(driver.ping().await.expect("超时后 ping 失败"), 1);

    // 写路径不受 read_timeout 限制
    let write_res = driver
        .query_with_options(
            "INSERT INTO users (email, age, score) VALUES ('d@example.com', 40, 4.5)",
            QueryOptions {
                row_limit: 10,
                allow_write: true,
                read_timeout: Some(Duration::from_millis(500)),
                ..Default::default()
            },
            CancellationToken::new(),
        )
        .await
        .expect("写路径应不受 read_timeout 阻断");
    assert_eq!(write_res.rows[0][0].as_deref(), Some("1"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_get_view_definition_and_list_triggers() {
    let db = TempDb::new("r5-meta");
    let driver = open_with_seed(&db).await;

    let res = driver
        .query_many(
            "CREATE TRIGGER tr_users_ins INSERT ON users BEGIN SELECT 1; END;
             CREATE TRIGGER tr_users_upd AFTER UPDATE OF email, age ON users BEGIN SELECT 1; END;",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect("创建触发器失败");
    for stmt in &res.statements {
        assert!(
            matches!(stmt.outcome, StatementOutcome::Ok { .. }),
            "触发器 DDL 执行失败: {:?}",
            stmt
        );
    }

    let view_ddl = driver
        .get_view_definition(&scope(), "active_users")
        .await
        .expect("获取视图 DDL 失败")
        .expect("视图 DDL 不应为空");
    assert!(
        view_ddl.to_ascii_uppercase().contains("CREATE VIEW") && view_ddl.contains("active_users"),
        "视图 DDL 不符合预期: {view_ddl}"
    );
    // 普通表 / 不存在的视图返回 None
    assert_eq!(
        driver
            .get_view_definition(&scope(), "users")
            .await
            .expect("普通表查询失败"),
        None
    );

    let triggers = driver
        .list_triggers(&scope(), "users")
        .await
        .expect("list_triggers 失败");
    assert_eq!(triggers.len(), 2);
    assert_eq!(triggers[0].name, "tr_users_ins");
    assert_eq!(triggers[0].timing, "BEFORE");
    assert_eq!(triggers[0].event, "INSERT");
    assert!(triggers[0].statement.contains("tr_users_ins"));

    assert_eq!(triggers[1].name, "tr_users_upd");
    assert_eq!(triggers[1].timing, "AFTER");
    assert_eq!(triggers[1].event, "UPDATE OF email, age");

    driver.close().await;
}

#[tokio::test]
async fn sqlite_untyped_and_view_computed_columns_report_any_and_decode_values() {
    let db = TempDb::new("untyped-any");
    let driver = open_with_seed(&db).await;

    let setup = driver
        .query_many(
            "CREATE TABLE flex_items (id INTEGER PRIMARY KEY, payload);
             INSERT INTO flex_items (id, payload) VALUES
               (1, 42),
               (2, 'hello'),
               (3, 3.25),
               (4, NULL),
               (5, X'DEADBEEF');
             CREATE VIEW user_computed_view AS
               SELECT id, email || '!' AS display_label, COALESCE(age, 0) + 1 AS next_age
               FROM users;",
            write_options(),
            CancellationToken::new(),
        )
        .await
        .expect("创建无声明类型表与计算列视图失败");
    for stmt in &setup.statements {
        assert!(
            matches!(stmt.outcome, StatementOutcome::Ok { .. }),
            "准备语句失败: {:?}",
            stmt
        );
    }

    // 1. 无声明类型普通列返回 "ANY" 而非误导性的 "BLOB"
    let table_cols = driver
        .list_columns(&scope(), "flex_items")
        .await
        .expect("读取 flex_items 列失败");
    let payload_col = table_cols
        .iter()
        .find(|c| c.name == "payload")
        .expect("缺少 payload 列");
    assert_eq!(payload_col.data_type, "ANY");

    // 2. 视图计算列在 pragma_table_info 中声明类型为空，应返回 "ANY"
    let view_cols = driver
        .list_columns(&scope(), "user_computed_view")
        .await
        .expect("读取视图列失败");
    let by_name = |name: &str| {
        view_cols
            .iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("缺少视图列 {name}"))
    };
    assert_eq!(by_name("display_label").data_type, "ANY");
    assert_eq!(by_name("next_age").data_type, "ANY");

    // 3. 运行时 ValueRef 动态解码（含真实 BLOB 二进制值）保持正常
    let flex_rows = driver
        .query("SELECT id, payload FROM flex_items ORDER BY id")
        .await
        .expect("查询 flex_items 失败");
    assert_eq!(flex_rows.rows.len(), 5);
    assert_eq!(flex_rows.rows[0][1].as_deref(), Some("42"));
    assert_eq!(flex_rows.rows[1][1].as_deref(), Some("hello"));
    assert_eq!(flex_rows.rows[2][1].as_deref(), Some("3.25"));
    assert_eq!(flex_rows.rows[3][1], None);
    assert_eq!(flex_rows.rows[4][1].as_deref(), Some("<4 bytes>"));

    let view_rows = driver
        .query("SELECT display_label, next_age FROM user_computed_view ORDER BY id")
        .await
        .expect("查询计算列视图失败");
    assert_eq!(view_rows.rows[0][0].as_deref(), Some("a@example.com!"));
    assert_eq!(view_rows.rows[0][1].as_deref(), Some("21"));
    assert_eq!(view_rows.rows[2][1].as_deref(), Some("1"));

    driver.close().await;
}

#[tokio::test]
async fn sqlite_query_and_edit_errors_expose_sanitized_sql_detail() {
    let db = TempDb::new("sql-detail");
    let driver = open_with_seed(&db).await;

    let multi = driver
        .query_many(
            "SELECT * FROM missing_table_xyz;",
            QueryOptions::default(),
            CancellationToken::new(),
        )
        .await
        .expect("多语句执行返回失败");
    match &multi.statements[0].outcome {
        StatementOutcome::Error { key, detail, .. } => {
            assert_eq!(key, "error.driver.query_failed");
            let detail = detail.as_deref().expect("应携带清洗后的 SQL 诊断");
            assert!(
                detail.contains("no such table") && detail.contains("missing_table_xyz"),
                "实际诊断: {detail}"
            );
            assert!(!detail.contains("error returned from database:"));
        }
        other => panic!("期望 StatementOutcome::Error，实际: {other:?}"),
    }

    // 触发唯一索引约束冲突，验证 SQLite EditApplyFailed 保留真实 SQL 诊断而非 i18n key
    let edit_err = driver
        .apply_table_edits(
            &scope(),
            "users",
            &["id".to_string()],
            &[TableEdit::Insert {
                values: vec![EditCell {
                    column: "email".to_string(),
                    value: Some("a@example.com".to_string()),
                }],
            }],
            CancellationToken::new(),
        )
        .await
        .expect_err("重复 email 应触发唯一约束失败");
    assert_eq!(edit_err.i18n_key(), "error.driver.edit_apply_failed");
    assert_eq!(edit_err.to_string(), "error.driver.edit_apply_failed");
    let edit_detail = edit_err
        .sanitized_sql_detail()
        .expect("编辑失败应携带清洗后的约束错误诊断");
    assert!(
        edit_detail.contains("UNIQUE constraint failed"),
        "实际诊断: {edit_detail}"
    );

    driver.close().await;
}
