//! MySQL 会话默认库上下文管理：解析目标库、校验转义标识符并在执行连接上切换库。
//!
//! MySQL 连接池在连接配置未指定默认 `database` 时每条物理连接的 `DATABASE()` 为 `NULL`，
//! 即便指定了初始默认库，用户在侧栏切库后池内连接仍停留在旧库。
//! 本模块负责在执行 SQL / 事务 / 多语句脚本前通过文本协议 `USE` 绑定当前选中库，
//! 并主动清空 `sqlx-mysql` 连接级预处理缓存（`cache_statement` 仅按裸 SQL 文本做 key，
//! 切库前不清空会导致不同库同名表误命中旧库 `statement_id`）。

use sqlx::{Connection, Executor};
use tokio_util::sync::CancellationToken;

use crate::{quote_mysql_identifier, validate_database_name, DriverError};

/// 解析 MySQL 执行应使用的目标数据库：优先显式传入的会话选中库，否则回退连接初始默认库。
pub(crate) fn resolve_mysql_target_database<'a>(
    explicit: Option<&'a str>,
    default_db: Option<&'a str>,
) -> Option<&'a str> {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| default_db.map(str::trim).filter(|s| !s.is_empty()))
}

/// 校验并构造 MySQL `USE \`db\`` 语句。
///
/// 复用 `validate_database_name`（非空、≤ 64 字符、不含 `\0`）与反引号双写转义，
/// 不合法库名直接返回 [`DriverError::InvalidIdentifier`]。
pub(crate) fn build_use_database_sql(database: &str) -> Result<String, DriverError> {
    let name = validate_database_name(database)?;
    Ok(format!("USE {}", quote_mysql_identifier(name)))
}

/// 在指定 MySQL 物理连接上切换默认数据库并清空连接级预处理缓存。
///
/// - 切库使用文本协议（`sqlx::raw_sql`），规避 MySQL 预处理协议不支持 `USE`（`1295`）；
/// - 切库前先清空 `cache_statement`，杜绝同名表跨库命中旧库 prepared statement；
/// - 切库失败立即返回错误，严禁静默继续执行以免 SQL 落到池内残留旧库；
/// - 取消时标记连接 `close_on_drop` 并返回 [`DriverError::QueryCancelled`]。
pub(crate) async fn select_mysql_database(
    conn: &mut sqlx::pool::PoolConnection<sqlx::MySql>,
    database: &str,
    cancel_token: &CancellationToken,
) -> Result<(), DriverError> {
    let use_sql = build_use_database_sql(database)?;
    if cancel_token.is_cancelled() {
        return Err(DriverError::QueryCancelled);
    }

    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            conn.close_on_drop();
            return Err(DriverError::QueryCancelled);
        }
        res = conn.clear_cached_statements() => {
            if let Err(err) = res {
                conn.close_on_drop();
                return Err(DriverError::QueryFailed(err.to_string()));
            }
        }
    }

    tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            conn.close_on_drop();
            Err(DriverError::QueryCancelled)
        }
        res = conn.execute(sqlx::raw_sql(&use_sql)) => {
            res.map(|_| ()).map_err(|e| DriverError::QueryFailed(e.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_target_database_prefers_explicit_and_falls_back_to_default() {
        assert_eq!(
            resolve_mysql_target_database(Some("fw_agreas"), Some("default_db")),
            Some("fw_agreas")
        );
        assert_eq!(
            resolve_mysql_target_database(Some("  fw_card  "), None),
            Some("fw_card")
        );
        assert_eq!(
            resolve_mysql_target_database(Some("   "), Some("default_db")),
            Some("default_db")
        );
        assert_eq!(
            resolve_mysql_target_database(None, Some("  app  ")),
            Some("app")
        );
        assert_eq!(resolve_mysql_target_database(None, None), None);
        assert_eq!(resolve_mysql_target_database(Some(""), Some("  ")), None);
    }

    #[test]
    fn build_use_database_sql_quotes_special_names_and_rejects_invalid() {
        assert_eq!(
            build_use_database_sql("fw_agreas").unwrap(),
            "USE `fw_agreas`"
        );
        assert_eq!(
            build_use_database_sql("fw-attendance").unwrap(),
            "USE `fw-attendance`"
        );
        assert_eq!(build_use_database_sql("  a`b  ").unwrap(), "USE `a``b`");

        assert!(matches!(
            build_use_database_sql(""),
            Err(DriverError::InvalidIdentifier)
        ));
        assert!(matches!(
            build_use_database_sql("   "),
            Err(DriverError::InvalidIdentifier)
        ));
        assert!(matches!(
            build_use_database_sql("bad\0db"),
            Err(DriverError::InvalidIdentifier)
        ));
        let too_long = "a".repeat(65);
        assert!(matches!(
            build_use_database_sql(&too_long),
            Err(DriverError::InvalidIdentifier)
        ));
        let max_len = "a".repeat(64);
        assert_eq!(
            build_use_database_sql(&max_len).unwrap(),
            format!("USE `{max_len}`")
        );
    }
}
