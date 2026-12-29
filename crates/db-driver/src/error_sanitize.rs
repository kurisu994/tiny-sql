//! SQL 引擎错误诊断文本清洗与脱敏模块。
//!
//! 职责：
//! - 屏蔽连接池、IO、TLS、网络传输等非 SQL 引擎报错，避免向前端泄露 Rust/sqlx 内部实现语言；
//! - 剥离 `error returned from database: ` 等驱动包装前缀；
//! - 脱敏连接 URI 凭据（`<scheme>://user:pass@host` → `<scheme>://[REDACTED]@host`）与
//!   `password=...` / `pwd=...` 字样；
//! - 压缩多余空白与换行，并按字符截断到最多 320 字符。

/// 返回给前端的 SQL 诊断详情最大字符数。
pub const MAX_DIAGNOSTIC_CHARS: usize = 320;

/// 敏感凭据脱敏占位符。
const REDACTED: &str = "[REDACTED]";

/// 命中这些片段时判定为连接池 / IO / TLS / 传输层非 SQL 报错，返回 `None`。
const NON_SQL_TRANSPORT_MARKERS: &[&str] = &[
    "pool timed out",
    "closed pool",
    "pool closed",
    "error communicating with database",
    "connection closed",
    "connection refused",
    "connection reset",
    "connection timed out",
    "io error",
    "broken pipe",
    "unexpected eof",
    "tls",
    "rustls",
    "ssl handshake",
    "certificate verify failed",
    "background worker crashed",
    "encountered unexpected or invalid data",
    "error occurred while decoding",
    "channel closed",
    "failed to lookup address",
];

/// 可安全剥离的驱动包装前缀（按 ASCII 忽略大小写匹配）。
const WRAPPER_PREFIXES: &[&str] = &[
    "error returned from database:",
    "database error:",
    "error executing query:",
];

/// 清洗并脱敏数据库驱动原始错误文本，提取适合展示给用户的 SQL 引擎诊断信息。
///
/// - 若 `raw` 属于连接池 / IO / TLS / 传输层错误，或清洗后为空，返回 `None`；
/// - 否则剥离驱动前缀、脱敏 URI 账密与 `password=`/`pwd=`、压缩空白并按字符截断至最多 320 字符。
pub fn sanitize_sql_diagnostic(raw: &str) -> Option<String> {
    if raw.trim().is_empty() || is_non_sql_transport_error(raw) {
        return None;
    }

    let stripped = strip_wrapper_prefixes(raw);
    if stripped.is_empty() {
        return None;
    }

    let uri_redacted = redact_uri_credentials(stripped);
    let kv_redacted = redact_password_kv(&uri_redacted);
    let compacted = kv_redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    if compacted.is_empty() {
        return None;
    }

    if compacted.chars().count() > MAX_DIAGNOSTIC_CHARS {
        Some(compacted.chars().take(MAX_DIAGNOSTIC_CHARS).collect())
    } else {
        Some(compacted)
    }
}

/// 判断原始错误是否属于连接池、IO 或传输层内部错误（非 SQL 引擎语法/约束反馈）。
fn is_non_sql_transport_error(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    NON_SQL_TRANSPORT_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

/// 循环剥离前导空白与 sqlx 等驱动包装前缀。
fn strip_wrapper_prefixes(mut text: &str) -> &str {
    loop {
        let trimmed = text.trim_start();
        let mut matched_rest = None;
        for prefix in WRAPPER_PREFIXES {
            if trimmed.len() >= prefix.len()
                && trimmed.is_char_boundary(prefix.len())
                && trimmed[..prefix.len()].eq_ignore_ascii_case(prefix)
            {
                matched_rest = Some(&trimmed[prefix.len()..]);
                break;
            }
        }
        match matched_rest {
            Some(rest) => text = rest,
            None => return trimmed,
        }
    }
}

/// 判断字符是否结束 URI authority 段（避免跨空格/引号误伤后面的普通邮箱地址）。
fn is_uri_authority_delimiter(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '/' | '?' | '#' | '\'' | '"' | '`' | ',' | ';' | ')' | ']' | '>' | '}'
        )
}

/// 脱敏文本中所有 `<scheme>://<userinfo>@<host>` 形式的 URI 凭据。
fn redact_uri_credentials(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while let Some(rel) = input[cursor..].find("://") {
        let after_scheme = cursor + rel + 3;
        let rest = &input[after_scheme..];
        let auth_len = rest
            .char_indices()
            .find(|(_, ch)| is_uri_authority_delimiter(*ch))
            .map(|(idx, _)| idx)
            .unwrap_or(rest.len());
        let authority = &rest[..auth_len];

        // 取 authority 内最后一个 `@`，确保密码本身包含 `@` 时也能完整脱敏
        if let Some(at_pos) = authority.rfind('@') {
            out.push_str(&input[cursor..after_scheme]);
            out.push_str(REDACTED);
            out.push('@');
            cursor = after_scheme + at_pos + 1;
        } else {
            out.push_str(&input[cursor..after_scheme]);
            cursor = after_scheme;
        }
    }

    out.push_str(&input[cursor..]);
    out
}

/// 判断字符是否结束未加引号的 `password=...` / `pwd=...` 取值。
fn is_kv_value_delimiter(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, ';' | ',' | '&' | ')' | ']' | '}' | '\'' | '"' | '`')
}

/// 消费 `=` 后面的密码值（支持单/双引号包裹、转义引号与普通分隔符边界）。
fn consume_kv_value(val_slice: &str) -> usize {
    if val_slice.starts_with(REDACTED) {
        return REDACTED.len();
    }
    let mut chars = val_slice.char_indices();
    let Some((_, first)) = chars.next() else {
        return 0;
    };
    if first == '\'' || first == '"' {
        let quote = first;
        let mut escaped = false;
        let mut iter = chars.peekable();
        while let Some((idx, ch)) = iter.next() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
            if ch == quote {
                // SQL 双写引号转义（'' / ""）继续消费
                if let Some((_, next_ch)) = iter.peek() {
                    if *next_ch == quote {
                        iter.next();
                        continue;
                    }
                }
                return idx + ch.len_utf8();
            }
        }
        // 未闭合引号消费到串尾，杜绝明文残留
        val_slice.len()
    } else {
        val_slice
            .char_indices()
            .find(|(_, ch)| is_kv_value_delimiter(*ch))
            .map(|(idx, _)| idx)
            .unwrap_or(val_slice.len())
    }
}

/// 尝试从 `input[pos..]` 起始处匹配 `password=...` 或 `pwd=...`（忽略大小写与等号两侧空格）。
fn match_password_kv(input: &str, pos: usize) -> Option<(&'static str, usize)> {
    // 前一字节不能是 ASCII 字母数字，避免误伤普通单词内部；保留 `_`/`-`/`&`/`;`/空白等边界
    if pos > 0 && input.as_bytes()[pos - 1].is_ascii_alphanumeric() {
        return None;
    }

    let rest = &input[pos..];
    let (canonical_key, key_len) = ["password", "pwd"].into_iter().find_map(|candidate| {
        if rest.len() >= candidate.len()
            && rest.is_char_boundary(candidate.len())
            && rest[..candidate.len()].eq_ignore_ascii_case(candidate)
        {
            Some((candidate, candidate.len()))
        } else {
            None
        }
    })?;

    let after_key = &rest[key_len..];
    let ws_before_eq = after_key
        .bytes()
        .take_while(|b| matches!(b, b' ' | b'\t'))
        .count();
    let at_eq = &after_key[ws_before_eq..];
    if !at_eq.starts_with('=') {
        return None;
    }

    let after_eq = &at_eq[1..];
    let ws_after_eq = after_eq
        .bytes()
        .take_while(|b| matches!(b, b' ' | b'\t'))
        .count();
    let val_slice = &after_eq[ws_after_eq..];
    let val_len = consume_kv_value(val_slice);

    Some((
        canonical_key,
        key_len + ws_before_eq + 1 + ws_after_eq + val_len,
    ))
}

/// 脱敏文本中的 `password=...` 与 `pwd=...` 键值对。
fn redact_password_kv(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while cursor < input.len() {
        if let Some((canonical_key, consumed)) = match_password_kv(input, cursor) {
            out.push_str(canonical_key);
            out.push('=');
            out.push_str(REDACTED);
            cursor += consumed;
        } else {
            let ch = input[cursor..]
                .chars()
                .next()
                .expect("cursor 应始终位于合法 UTF-8 字符边界");
            out.push(ch);
            cursor += ch.len_utf8();
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_non_sql_transport_and_pool_errors() {
        for raw in [
            "pool timed out while waiting for an open connection",
            "attempted to acquire a connection on a closed pool",
            "error communicating with database: Connection reset by peer",
            "connection closed by server",
            "IO error: unexpected end of file",
            "error occurred while attempting to establish a TLS connection: bad cert",
            "rustls handshake error",
            "broken pipe (os error 32)",
            "connection refused (os error 61)",
            "background worker crashed",
            "   \n\t  ",
        ] {
            assert_eq!(
                sanitize_sql_diagnostic(raw),
                None,
                "传输层/空报错不应透传：{raw}"
            );
        }
    }

    #[test]
    fn strips_sqlx_wrapper_prefixes_and_compacts_whitespace() {
        let raw = "  error returned from database:   1064 (42000):\n  You have an error\tin your SQL syntax at line 3  ";
        assert_eq!(
            sanitize_sql_diagnostic(raw).as_deref(),
            Some("1064 (42000): You have an error in your SQL syntax at line 3")
        );

        assert_eq!(
            sanitize_sql_diagnostic("error returned from database:   \n\t "),
            None
        );

        assert_eq!(
            sanitize_sql_diagnostic(
                "Error Returned From Database: relation \"missing\" does not exist"
            )
            .as_deref(),
            Some("relation \"missing\" does not exist")
        );
    }

    #[test]
    fn redacts_uri_credentials_across_schemes_without_breaking_emails() {
        let raw = "error returned from database: failed near mysql://root:s3cr3t@127.0.0.1:3306/app and postgres://admin:p@ss:123@db.internal:5432/prod and postgresql://u:p@host/db";
        let sanitized = sanitize_sql_diagnostic(raw).expect("应保留脱敏后的诊断文本");
        assert!(sanitized.contains("mysql://[REDACTED]@127.0.0.1:3306/app"));
        assert!(sanitized.contains("postgres://[REDACTED]@db.internal:5432/prod"));
        assert!(sanitized.contains("postgresql://[REDACTED]@host/db"));
        assert!(!sanitized.contains("s3cr3t"));
        assert!(!sanitized.contains("p@ss:123"));
        assert!(!sanitized.contains("admin:"));

        // 普通邮箱约束报错与无凭据 URI 不应被误脱敏
        let email_err =
            "error returned from database: Duplicate entry 'alice@example.com' for key 'email'";
        assert_eq!(
            sanitize_sql_diagnostic(email_err).as_deref(),
            Some("Duplicate entry 'alice@example.com' for key 'email'")
        );
        let no_cred_uri = "invalid URL 'https://example.com/a' for user 'bob@example.com'";
        assert_eq!(
            sanitize_sql_diagnostic(no_cred_uri).as_deref(),
            Some(no_cred_uri)
        );
    }

    #[test]
    fn redacts_password_and_pwd_kv_variants() {
        let raw = "invalid dsn user=root password=top_secret; PWD = 'my ''quoted'' pass', db_password=\"abc 123\"&pwd=xyz)";
        let sanitized = sanitize_sql_diagnostic(raw).expect("应返回脱敏结果");
        assert_eq!(
            sanitized,
            "invalid dsn user=root password=[REDACTED]; pwd=[REDACTED], db_password=[REDACTED]&pwd=[REDACTED])"
        );
        assert!(!sanitized.contains("top_secret"));
        assert!(!sanitized.contains("quoted"));
        assert!(!sanitized.contains("abc 123"));
        assert!(!sanitized.contains("xyz"));

        // 幂等性：已脱敏文本再次清洗不会产生多余括号
        assert_eq!(sanitize_sql_diagnostic(&sanitized), Some(sanitized));
    }

    #[test]
    fn truncates_to_320_chars_safely_with_multibyte_utf8() {
        let long_cn = format!("表名冲突：{}", "中".repeat(400));
        let sanitized = sanitize_sql_diagnostic(&long_cn).expect("超长报错应截断后保留");
        assert_eq!(sanitized.chars().count(), MAX_DIAGNOSTIC_CHARS);
        assert!(sanitized.starts_with("表名冲突："));

        // 位于 320 字符边界附近的凭据仍须在截断前先完成脱敏
        let near_boundary = format!("{} password=super_secret_token", "x".repeat(310));
        let redacted = sanitize_sql_diagnostic(&near_boundary).expect("应返回截断结果");
        assert_eq!(redacted.chars().count(), MAX_DIAGNOSTIC_CHARS);
        assert!(!redacted.contains("super_secret"));
    }
}
