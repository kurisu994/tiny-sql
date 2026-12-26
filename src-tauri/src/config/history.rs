//! SQL 执行历史持久化（FR-106，v0.2 Week 6）
//!
//! 最近 100 条历史整体加密落盘 `history.enc`，加密器与连接配置同一套
//! [`SecurityManager`]（未启用主密码时用 v1 本地 key，启用后用 v2 派生 key）。
//! 锁定状态下历史不可读写，返回 `error.security.locked`。
//!
//! 安全约束（V2-R04 & P0-05）：
//! - 历史只经本模块落盘，不进入日志、不进入导出内容；用户可从 UI 显式清空。
//! - 落盘前通过 [`redact_sql_passwords`] 脱敏凭证类 SQL 中的密码字面量为 `'***'`，
//!   防止建号/改密语句明文口令残留历史记录。

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::security::{SecurityManager, HISTORY_FILENAME};

/// 历史保留上限（最近的排在最前）。
pub const HISTORY_LIMIT: usize = 100;

/// 脱敏后写入历史记录的密码占位字面量。
const REDACTED_LITERAL: &str = "'***'";

/// 单条 SQL 历史记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub connection_name: String,
    pub driver: String,
    pub database: String,
    #[serde(default)]
    pub schema: Option<String>,
    pub sql: String,
    /// ISO 8601 执行时间
    pub executed_at: String,
    pub success: bool,
}

/// 词法记号类型，用于在不误伤普通字符串字面量与注释的前提下定位密码字面量。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SqlTokenKind {
    Word,
    SingleQuoted,
    DoubleQuoted,
    DollarQuoted,
    BacktickQuoted,
    Symbol(char),
    Ignored,
}

#[derive(Debug, Clone, Copy)]
struct SqlToken {
    kind: SqlTokenKind,
    start: usize,
    end: usize,
}

impl SqlToken {
    fn is_string_literal(self) -> bool {
        matches!(
            self.kind,
            SqlTokenKind::SingleQuoted | SqlTokenKind::DoubleQuoted | SqlTokenKind::DollarQuoted
        )
    }

    fn text(self, sql: &str) -> &str {
        &sql[self.start..self.end]
    }

    fn eq_keyword(self, sql: &str, keyword: &str) -> bool {
        self.kind == SqlTokenKind::Word && self.text(sql).eq_ignore_ascii_case(keyword)
    }
}

/// 扫描引号字符串（支持 `''` / `""` 双写转义与 `\'` / `\"` 反斜杠转义；未闭合则扫到末尾）。
fn scan_quoted(sql: &str, start: usize, quote: char) -> usize {
    let mut iter = sql[start..].char_indices();
    // 跳过起始引号
    iter.next();
    while let Some((offset, ch)) = iter.next() {
        if ch == '\\' && quote != '`' {
            // 反斜杠转义下一个字符（支持 \' / \" / \\）
            iter.next();
            continue;
        }
        if ch == quote {
            // 检查是否为双写转义（'' / "" / ``）
            let next_pos = start + offset + ch.len_utf8();
            if sql[next_pos..].starts_with(quote) {
                iter.next();
                continue;
            }
            return next_pos;
        }
    }
    sql.len()
}

/// 识别 PostgreSQL 美元引号起始分隔符（`$$` 或 `$tag$`），避免误判 `$1` 参数占位符。
fn parse_dollar_quote_tag(rest: &str) -> Option<usize> {
    let after = rest.strip_prefix('$')?;
    if after.starts_with('$') {
        return Some(2);
    }
    let mut iter = after.char_indices();
    let (_, first) = iter.next()?;
    if !(first.is_ascii_alphabetic() || first == '_' || !first.is_ascii()) {
        return None;
    }
    for (offset, ch) in iter {
        if ch == '$' {
            return Some(1 + offset + 1);
        }
        if !(ch.is_ascii_alphanumeric() || ch == '_' || !ch.is_ascii()) {
            return None;
        }
    }
    None
}

/// 将 SQL 按词法切片（保留精确 UTF-8 字节区间），注释与空白归为 `Ignored`。
fn tokenize_sql(sql: &str) -> Vec<SqlToken> {
    let mut tokens = Vec::new();
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        let rest = &sql[i..];
        let Some(ch) = rest.chars().next() else {
            break;
        };

        if ch.is_whitespace() {
            let start = i;
            i += ch.len_utf8();
            while i < len {
                let Some(next) = sql[i..].chars().next() else {
                    break;
                };
                if !next.is_whitespace() {
                    break;
                }
                i += next.len_utf8();
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::Ignored,
                start,
                end: i,
            });
            continue;
        }

        // 单行注释：-- ... 或 # ...
        if rest.starts_with("--") || ch == '#' {
            let start = i;
            if let Some(nl) = rest.find('\n') {
                i += nl + 1;
            } else {
                i = len;
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::Ignored,
                start,
                end: i,
            });
            continue;
        }

        // 块注释：/* ... */
        if let Some(body) = rest.strip_prefix("/*") {
            let start = i;
            if let Some(close) = body.find("*/") {
                i += 2 + close + 2;
            } else {
                i = len;
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::Ignored,
                start,
                end: i,
            });
            continue;
        }

        // PostgreSQL 转义字符串字面量：E'...' / e'...'
        if (ch == 'e' || ch == 'E') && sql[i + 1..].starts_with('\'') {
            let end = scan_quoted(sql, i + 1, '\'');
            tokens.push(SqlToken {
                kind: SqlTokenKind::SingleQuoted,
                start: i,
                end,
            });
            i = end;
            continue;
        }

        // PostgreSQL 美元引号字面量：$$...$$ 或 $tag$...$tag$
        if let Some(tag_len) = parse_dollar_quote_tag(rest) {
            let tag = &rest[..tag_len];
            let end = match rest[tag_len..].find(tag) {
                Some(close) => i + tag_len + close + tag_len,
                None => len,
            };
            tokens.push(SqlToken {
                kind: SqlTokenKind::DollarQuoted,
                start: i,
                end,
            });
            i = end;
            continue;
        }

        if ch == '\'' {
            let end = scan_quoted(sql, i, '\'');
            tokens.push(SqlToken {
                kind: SqlTokenKind::SingleQuoted,
                start: i,
                end,
            });
            i = end;
            continue;
        }

        if ch == '"' {
            let end = scan_quoted(sql, i, '"');
            tokens.push(SqlToken {
                kind: SqlTokenKind::DoubleQuoted,
                start: i,
                end,
            });
            i = end;
            continue;
        }

        if ch == '`' {
            let end = scan_quoted(sql, i, '`');
            tokens.push(SqlToken {
                kind: SqlTokenKind::BacktickQuoted,
                start: i,
                end,
            });
            i = end;
            continue;
        }

        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            i += ch.len_utf8();
            while i < len {
                let Some(next) = sql[i..].chars().next() else {
                    break;
                };
                if next.is_ascii_alphanumeric() || next == '_' {
                    i += next.len_utf8();
                } else {
                    break;
                }
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::Word,
                start,
                end: i,
            });
            continue;
        }

        let start = i;
        i += ch.len_utf8();
        tokens.push(SqlToken {
            kind: SqlTokenKind::Symbol(ch),
            start,
            end: i,
        });
    }

    tokens
}

/// 脱敏 SQL 凭证语句中的密码字面量为 `'***'`（P0-05）。
///
/// 覆盖 MySQL / MariaDB 与 PostgreSQL 常见语法（大小写不敏感，正确处理 `''` 与 `\'` 转义）：
/// - `IDENTIFIED BY '...'` / `IDENTIFIED BY "..."`（含可选后续 `REPLACE '...'`）
/// - `IDENTIFIED WITH <plugin> BY '...'` / `IDENTIFIED WITH <plugin> AS '...'`
/// - `WITH [ENCRYPTED|UNENCRYPTED] PASSWORD '...'` / `PASSWORD '...'`
/// - `PASSWORD('...')` / `OLD_PASSWORD('...')`
/// - `SET PASSWORD [FOR ...] = '...'`
///
/// 普通 `SELECT` 语句及字符串字面量内部出现的关键字不会被误改。
pub fn redact_sql_passwords(sql: &str) -> String {
    let tokens = tokenize_sql(sql);
    let sig: Vec<SqlToken> = tokens
        .into_iter()
        .filter(|t| t.kind != SqlTokenKind::Ignored)
        .collect();

    let mut redactions: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;

    while i < sig.len() {
        let tok = sig[i];

        // 1. MySQL: IDENTIFIED [WITH <plugin>] (BY | AS) '<secret>' [REPLACE '<old>']
        if tok.eq_keyword(sql, "IDENTIFIED") {
            let mut next = i + 1;
            if next < sig.len() && sig[next].eq_keyword(sql, "BY") {
                if next + 1 < sig.len() && sig[next + 1].is_string_literal() {
                    redactions.push((sig[next + 1].start, sig[next + 1].end));
                    next += 2;
                    // ALTER USER ... IDENTIFIED BY 'new' REPLACE 'old'
                    if next + 1 < sig.len()
                        && sig[next].eq_keyword(sql, "REPLACE")
                        && sig[next + 1].is_string_literal()
                    {
                        redactions.push((sig[next + 1].start, sig[next + 1].end));
                        next += 2;
                    }
                    i = next;
                    continue;
                }
            } else if next + 2 < sig.len() && sig[next].eq_keyword(sql, "WITH") {
                // 跳过插件名（标识符或引号字符串）
                let plugin_tok = sig[next + 1];
                let plugin_valid = matches!(
                    plugin_tok.kind,
                    SqlTokenKind::Word
                        | SqlTokenKind::SingleQuoted
                        | SqlTokenKind::DoubleQuoted
                        | SqlTokenKind::BacktickQuoted
                );
                let kw_idx = next + 2;
                if plugin_valid
                    && kw_idx + 1 < sig.len()
                    && (sig[kw_idx].eq_keyword(sql, "BY") || sig[kw_idx].eq_keyword(sql, "AS"))
                    && sig[kw_idx + 1].is_string_literal()
                {
                    redactions.push((sig[kw_idx + 1].start, sig[kw_idx + 1].end));
                    next = kw_idx + 2;
                    if next + 1 < sig.len()
                        && sig[next].eq_keyword(sql, "REPLACE")
                        && sig[next + 1].is_string_literal()
                    {
                        redactions.push((sig[next + 1].start, sig[next + 1].end));
                        next += 2;
                    }
                    i = next;
                    continue;
                }
            }
        }

        // 2. MySQL: SET PASSWORD [FOR user] = '<secret>' [REPLACE '<old>']
        if tok.eq_keyword(sql, "SET") && i + 1 < sig.len() && sig[i + 1].eq_keyword(sql, "PASSWORD")
        {
            let mut j = i + 2;
            while j < sig.len() && sig[j].kind != SqlTokenKind::Symbol(';') {
                if sig[j].kind == SqlTokenKind::Symbol('=')
                    && j + 1 < sig.len()
                    && sig[j + 1].is_string_literal()
                {
                    redactions.push((sig[j + 1].start, sig[j + 1].end));
                    j += 2;
                    if j + 1 < sig.len()
                        && sig[j].eq_keyword(sql, "REPLACE")
                        && sig[j + 1].is_string_literal()
                    {
                        redactions.push((sig[j + 1].start, sig[j + 1].end));
                    }
                    break;
                }
                j += 1;
            }
        }

        // 3. PostgreSQL / 通用: [WITH] [ENCRYPTED|UNENCRYPTED] PASSWORD '<secret>'
        //    以及 MySQL 函数形式: PASSWORD('<secret>') / OLD_PASSWORD('<secret>')
        if tok.eq_keyword(sql, "PASSWORD") || tok.eq_keyword(sql, "OLD_PASSWORD") {
            if i + 1 < sig.len() && sig[i + 1].is_string_literal() {
                redactions.push((sig[i + 1].start, sig[i + 1].end));
                i += 2;
                continue;
            }
            if i + 3 < sig.len()
                && sig[i + 1].kind == SqlTokenKind::Symbol('(')
                && sig[i + 2].is_string_literal()
                && sig[i + 3].kind == SqlTokenKind::Symbol(')')
            {
                redactions.push((sig[i + 2].start, sig[i + 2].end));
                i += 4;
                continue;
            }
        }

        i += 1;
    }

    if redactions.is_empty() {
        return sql.to_string();
    }

    redactions.sort_by_key(|&(start, _)| start);
    let mut out = String::with_capacity(sql.len());
    let mut cursor = 0;
    for (start, end) in redactions {
        if start < cursor {
            continue;
        }
        out.push_str(&sql[cursor..start]);
        out.push_str(REDACTED_LITERAL);
        cursor = end;
    }
    out.push_str(&sql[cursor..]);
    out
}

/// SQL 历史存储：加载 / 追加（截断到上限）/ 清空。
pub struct HistoryStore {
    security: Arc<SecurityManager>,
    store_path: PathBuf,
}

impl HistoryStore {
    pub fn new(app_data_dir: PathBuf, security: Arc<SecurityManager>) -> Self {
        Self {
            security,
            store_path: app_data_dir.join(HISTORY_FILENAME),
        }
    }

    /// 读取全部历史（最新在前）。文件不存在返回空；锁定返回稳定 key。
    pub fn load(&self) -> Result<Vec<HistoryEntry>, String> {
        if !self.store_path.exists() {
            return Ok(vec![]);
        }
        let blob = std::fs::read_to_string(&self.store_path).map_err(|e| e.to_string())?;
        if blob.trim().is_empty() {
            return Ok(vec![]);
        }
        let json = self.security.read_cipher(&blob)?.decrypt(&blob)?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    }

    /// 追加一条历史（先脱敏密码字面量）并截断到 [`HISTORY_LIMIT`]。
    pub fn record(&self, mut entry: HistoryEntry) -> Result<(), String> {
        entry.sql = redact_sql_passwords(&entry.sql);
        let mut entries = self.load().unwrap_or_default();
        entries.insert(0, entry);
        entries.truncate(HISTORY_LIMIT);
        self.save(&entries)
    }

    /// 清空全部历史（显式用户操作）。
    pub fn clear(&self) -> Result<(), String> {
        self.save(&[])
    }

    fn save(&self, entries: &[HistoryEntry]) -> Result<(), String> {
        let json = serde_json::to_string(entries).map_err(|e| e.to_string())?;
        let blob = self.security.write_cipher()?.encrypt(&json)?;
        if let Some(parent) = self.store_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp_path = self.store_path.with_extension("tmp");
        std::fs::write(&tmp_path, blob).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp_path, &self.store_path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::SecurityStatus;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-sql-hist-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_store() -> (PathBuf, Arc<SecurityManager>, HistoryStore) {
        let dir = temp_dir();
        let security = Arc::new(SecurityManager::new(dir.clone()).unwrap());
        let store = HistoryStore::new(dir.clone(), security.clone());
        (dir, security, store)
    }

    fn entry(id: &str, sql: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.to_string(),
            connection_id: "c1".to_string(),
            connection_name: "prod".to_string(),
            driver: "mysql".to_string(),
            database: "app".to_string(),
            schema: None,
            sql: sql.to_string(),
            executed_at: "2026-08-19T10:00:00Z".to_string(),
            success: true,
        }
    }

    #[test]
    fn record_keeps_newest_first_and_caps_at_limit() {
        let (dir, _security, store) = temp_store();
        for i in 0..120 {
            store
                .record(entry(&format!("e{i}"), &format!("SELECT {i}")))
                .unwrap();
        }
        let entries = store.load().unwrap();
        assert_eq!(entries.len(), HISTORY_LIMIT);
        assert_eq!(entries[0].id, "e119", "最新记录必须在最前");
        assert_eq!(entries[99].id, "e20", "超过上限的旧记录必须被淘汰");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn history_file_has_no_plaintext_sql() {
        // V2-R04：落盘文件不能出现明文 SQL
        let (dir, _security, store) = temp_store();
        store
            .record(entry(
                "e1",
                "SELECT * FROM salary WHERE name = 'alice-secret'",
            ))
            .unwrap();
        let raw = std::fs::read_to_string(dir.join(HISTORY_FILENAME)).unwrap();
        assert!(!raw.contains("alice-secret"), "SQL 明文泄露: {raw}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clear_empties_history() {
        let (dir, _security, store) = temp_store();
        store.record(entry("e1", "SELECT 1")).unwrap();
        store.clear().unwrap();
        assert!(store.load().unwrap().is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn locked_history_is_unavailable_until_unlock() {
        let (dir, security, store) = temp_store();
        store.record(entry("e1", "SELECT 1")).unwrap();
        security.setup_master_password("pw").unwrap();
        security.lock();

        assert_eq!(store.load().unwrap_err(), "error.security.locked");
        assert_eq!(
            store.record(entry("e2", "SELECT 2")).unwrap_err(),
            "error.security.locked"
        );

        security.unlock("pw").unwrap();
        let entries = store.load().unwrap();
        assert_eq!(entries.len(), 1, "迁移后旧历史必须保留");
        // 解锁后新历史写为 v2
        store.record(entry("e2", "SELECT 2")).unwrap();
        let raw = std::fs::read_to_string(dir.join(HISTORY_FILENAME)).unwrap();
        assert!(crate::config::encryption::is_v2_envelope(&raw));
        assert_eq!(security.status(), SecurityStatus::Unlocked);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn redact_mysql_identified_by_and_with_plugin() {
        assert_eq!(
            redact_sql_passwords("CREATE USER 'alice'@'%' IDENTIFIED BY 's3cr3t!';"),
            "CREATE USER 'alice'@'%' IDENTIFIED BY '***';"
        );
        assert_eq!(
            redact_sql_passwords(
                "alter user 'bob'@'localhost' identified with caching_sha2_password by 'Top''Sec\\\'ret' replace 'OldPass';"
            ),
            "alter user 'bob'@'localhost' identified with caching_sha2_password by '***' replace '***';"
        );
        assert_eq!(
            redact_sql_passwords(
                "ALTER USER 'ops'@'%' IDENTIFIED WITH 'mysql_native_password' BY \"double\\\"quote\";"
            ),
            "ALTER USER 'ops'@'%' IDENTIFIED WITH 'mysql_native_password' BY '***';"
        );
        assert_eq!(
            redact_sql_passwords("SET PASSWORD FOR 'alice'@'%' = 'MyNewPass';"),
            "SET PASSWORD FOR 'alice'@'%' = '***';"
        );
        assert_eq!(
            redact_sql_passwords("SET PASSWORD = PASSWORD('legacy_pw');"),
            "SET PASSWORD = PASSWORD('***');"
        );
    }

    #[test]
    fn redact_postgresql_role_passwords() {
        assert_eq!(
            redact_sql_passwords("CREATE ROLE app_rw LOGIN WITH PASSWORD 'pg_secret';"),
            "CREATE ROLE app_rw LOGIN WITH PASSWORD '***';"
        );
        assert_eq!(
            redact_sql_passwords("ALTER USER app_rw WITH ENCRYPTED PASSWORD 'p''g\\\\secret';"),
            "ALTER USER app_rw WITH ENCRYPTED PASSWORD '***';"
        );
        assert_eq!(
            redact_sql_passwords("alter role readonly_user password '中文''口令';"),
            "alter role readonly_user password '***';"
        );
        // PostgreSQL 转义字符串与美元引号密码字面量
        assert_eq!(
            redact_sql_passwords(r"ALTER ROLE app_rw WITH PASSWORD E'p\'g\\secret';"),
            "ALTER ROLE app_rw WITH PASSWORD '***';"
        );
        assert_eq!(
            redact_sql_passwords("CREATE USER app_u WITH PASSWORD e'a''b';"),
            "CREATE USER app_u WITH PASSWORD '***';"
        );
        assert_eq!(
            redact_sql_passwords("ALTER USER app_rw WITH ENCRYPTED PASSWORD $$top$secret$$;"),
            "ALTER USER app_rw WITH ENCRYPTED PASSWORD '***';"
        );
        assert_eq!(
            redact_sql_passwords("CREATE ROLE app_rw PASSWORD $pw$my 'secret' $$nested$$$pw$;"),
            "CREATE ROLE app_rw PASSWORD '***';"
        );
    }

    #[test]
    fn redact_preserves_normal_select_statements() {
        let normal = "SELECT id, password, 'IDENTIFIED BY ''demo''' AS note FROM users WHERE status = 'active' AND password = 'not_a_ddl_clause';";
        assert_eq!(redact_sql_passwords(normal), normal);

        let pg_param_and_dollar =
            "SELECT * FROM users WHERE id = $1 AND note = $$PASSWORD 'ignored'$$;";
        assert_eq!(
            redact_sql_passwords(pg_param_and_dollar),
            pg_param_and_dollar
        );

        let with_comments =
            "SELECT /* PASSWORD 'commented' */ id FROM accounts WHERE email = 'a@b.com';";
        assert_eq!(redact_sql_passwords(with_comments), with_comments);
    }

    #[test]
    fn record_persists_redacted_password_sql() {
        let (dir, _security, store) = temp_store();
        store
            .record(entry(
                "e-cred",
                "CREATE USER 'ci'@'%' IDENTIFIED BY 'SuperSecret123';",
            ))
            .unwrap();
        let entries = store.load().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].sql, "CREATE USER 'ci'@'%' IDENTIFIED BY '***';");
        assert!(!entries[0].sql.contains("SuperSecret123"));
        std::fs::remove_dir_all(&dir).ok();
    }
}
