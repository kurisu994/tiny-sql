//! 表数据浏览的筛选、IN/NOT IN 解析与单行原生 WHERE 安全校验（FR-242 / R3）。
//!
//! 集中管理 [`FilterOp`]、[`TableFilter`]、[`TableBrowseQuery`] 等浏览查询契约，
//! 并为 MySQL / PostgreSQL / SQLite 三方言提供参数化 `IN` / `NOT IN` 构造与
//! 词法状态机级别的 `raw_where` 校验，确保绝不出现多语句、注释逃逸或子句注入。

use std::collections::HashMap;
use std::time::Duration;

use crate::{
    quote_mysql_ident, quote_pg_ident, quote_sqlite_ident, DriverError, RowSet, SqlDialect,
};

/// 浏览查询每页行数上限（FR-242）：超出 clamp，防超大页拖垮隧道。
pub const TABLE_BROWSE_MAX_LIMIT: usize = 10_000;

/// `IN` / `NOT IN` 单次筛选最多允许的值个数（R3）。
pub const MAX_IN_FILTER_VALUES: usize = 1_000;

/// 筛选操作符（FR-242 / R3）。枚举值即 SQL 语义，不允许拼接原始用户输入。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilterOp {
    Eq,
    NotEq,
    Gt,
    GtEq,
    Lt,
    LtEq,
    Like,
    NotLike,
    IsNull,
    IsNotNull,
    In,
    NotIn,
}

/// 单条筛选条件：列名由应用层按已加载 metadata 白名单校验后传入（driver 只做
/// 标识符引用转义），值全部参数化绑定，绝不拼接进 SQL 文本。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableFilter {
    pub column: String,
    pub op: FilterOp,
    /// 统一按文本传输；`IsNull` / `IsNotNull` 时忽略，`In` / `NotIn` 按 `,` 或 `\n` 分隔。
    pub value: String,
}

/// 单列排序（FR-242）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableOrder {
    pub column: String,
    pub descending: bool,
}

/// 表数据浏览查询（FR-242 / R3 / R4）：服务端 WHERE / ORDER BY / LIMIT / OFFSET。
#[derive(Debug, Clone, Default)]
pub struct TableBrowseQuery {
    pub filters: Vec<TableFilter>,
    /// 单行原生 `WHERE` 快捷表达式，经 [`validate_raw_where`] 校验后作为 `(<expr>)` 拼入。
    pub raw_where: Option<String>,
    pub order: Option<TableOrder>,
    pub limit: usize,
    pub offset: usize,
    /// 单条浏览查询的读取超时；`None` 表示不启用语句级超时。
    pub read_timeout: Option<Duration>,
}

impl TableBrowseQuery {
    pub(crate) fn effective_limit(&self) -> usize {
        self.limit.clamp(1, TABLE_BROWSE_MAX_LIMIT)
    }
}

/// 浏览查询结果（FR-242）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableBrowseResult {
    pub row_set: RowSet,
    /// 满足筛选条件的总行数；COUNT 超时或失败时为 None（前端降级为未知总数分页）。
    pub total: Option<u64>,
    /// 是否还有下一页（有 total 时精确计算，否则用 LIMIT+1 探测）。
    pub has_next_page: bool,
}

/// 筛选值绑定（FR-242）：能解析为整数/浮点的按数值绑定（PostgreSQL 严格类型比较
/// 需要），其余按文本（MySQL 隐式转换、PG 日期/布尔文本均可比较）。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum FilterValue {
    Int(i64),
    Float(f64),
    Text(String),
}

pub(crate) fn parse_filter_value(raw: &str) -> FilterValue {
    let trimmed = raw.trim();
    if !trimmed.is_empty() {
        if let Ok(value) = trimmed.parse::<i64>() {
            return FilterValue::Int(value);
        }
        if let Ok(value) = trimmed.parse::<f64>() {
            if value.is_finite() {
                return FilterValue::Float(value);
            }
        }
    }
    FilterValue::Text(raw.to_string())
}

/// 拆分 `IN` / `NOT IN` 值列表（支持逗号 `,` 与换行 `\n` / `\r\n` 分隔），
/// 去除每项首尾空白并丢弃空项；空列表或超过 [`MAX_IN_FILTER_VALUES`] 时返回 `InvalidSql`。
pub(crate) fn parse_in_filter_items(raw: &str) -> Result<Vec<String>, DriverError> {
    let items: Vec<String> = raw
        .split([',', '\n', '\r'])
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_string)
        .collect();
    if items.is_empty() || items.len() > MAX_IN_FILTER_VALUES {
        return Err(DriverError::InvalidSql);
    }
    Ok(items)
}

/// 由筛选条件与可选原生 `WHERE` 表达式生成完整的 `WHERE` 子句与参数绑定值（MySQL / SQLite）。
pub(crate) fn build_browse_where(
    filters: &[TableFilter],
    raw_where: Option<&str>,
    dialect: SqlDialect,
) -> Result<(String, Vec<FilterValue>), DriverError> {
    let validated_raw = validate_raw_where(raw_where, dialect)?;
    let quote = match dialect {
        SqlDialect::MySql => quote_mysql_ident,
        SqlDialect::PostgreSql => quote_pg_ident,
        SqlDialect::Sqlite => quote_sqlite_ident,
    };
    let (clauses, binds) = build_filter_clauses_generic(filters, quote, |_| "?".to_string())?;
    Ok(combine_where_clauses(clauses, validated_raw, binds))
}

/// 仅由结构化筛选生成 `WHERE` 子句与绑定值（兼容现有单测调用）。
#[cfg(test)]
pub(crate) fn build_filter_clause(
    filters: &[TableFilter],
    quote: impl Fn(&str) -> String,
    placeholder: impl Fn(usize) -> String,
) -> Result<(String, Vec<FilterValue>), DriverError> {
    let (clauses, binds) = build_filter_clauses_generic(filters, quote, placeholder)?;
    Ok(combine_where_clauses(clauses, None, binds))
}

fn build_filter_clauses_generic(
    filters: &[TableFilter],
    quote: impl Fn(&str) -> String,
    placeholder: impl Fn(usize) -> String,
) -> Result<(Vec<String>, Vec<FilterValue>), DriverError> {
    let mut clauses: Vec<String> = Vec::new();
    let mut binds: Vec<FilterValue> = Vec::new();
    for filter in filters {
        let column = quote(&filter.column);
        let clause = match filter.op {
            FilterOp::Eq
            | FilterOp::NotEq
            | FilterOp::Gt
            | FilterOp::GtEq
            | FilterOp::Lt
            | FilterOp::LtEq
            | FilterOp::Like
            | FilterOp::NotLike => {
                let op = scalar_sql_op(filter.op);
                binds.push(parse_filter_value(&filter.value));
                format!("{column} {op} {}", placeholder(binds.len()))
            }
            FilterOp::IsNull => format!("{column} IS NULL"),
            FilterOp::IsNotNull => format!("{column} IS NOT NULL"),
            FilterOp::In | FilterOp::NotIn => {
                let items = parse_in_filter_items(&filter.value)?;
                let keyword = if filter.op == FilterOp::In {
                    "IN"
                } else {
                    "NOT IN"
                };
                let mut phs = Vec::with_capacity(items.len());
                for item in items {
                    binds.push(parse_filter_value(&item));
                    phs.push(placeholder(binds.len()));
                }
                format!("{column} {keyword} ({})", phs.join(", "))
            }
        };
        clauses.push(clause);
    }
    Ok((clauses, binds))
}

/// PostgreSQL 浏览筛选构造：感知目标列数据类型，避免 `varchar_col IN (123)` 或混合 `IN (123, abc)`
/// 触发 PostgreSQL 参数类型推断冲突。
pub(crate) fn build_pg_browse_where(
    filters: &[TableFilter],
    raw_where: Option<&str>,
    column_types: &HashMap<String, String>,
) -> Result<(String, Vec<FilterValue>), DriverError> {
    let validated_raw = validate_raw_where(raw_where, SqlDialect::PostgreSql)?;
    let mut clauses: Vec<String> = Vec::new();
    let mut binds: Vec<FilterValue> = Vec::new();

    for filter in filters {
        let column = quote_pg_ident(&filter.column);
        let col_type = column_types.get(&filter.column).map(String::as_str);
        let clause = match filter.op {
            FilterOp::Eq
            | FilterOp::NotEq
            | FilterOp::Gt
            | FilterOp::GtEq
            | FilterOp::Lt
            | FilterOp::LtEq
            | FilterOp::Like
            | FilterOp::NotLike => {
                let op = scalar_sql_op(filter.op);
                let (val, cast) = pg_bind_scalar(col_type, filter.op, &filter.value);
                binds.push(val);
                let ph = pg_placeholder(binds.len(), cast);
                format!("{column} {op} {ph}")
            }
            FilterOp::IsNull => format!("{column} IS NULL"),
            FilterOp::IsNotNull => format!("{column} IS NOT NULL"),
            FilterOp::In | FilterOp::NotIn => {
                let items = parse_in_filter_items(&filter.value)?;
                let keyword = if filter.op == FilterOp::In {
                    "IN"
                } else {
                    "NOT IN"
                };
                let (typed_items, cast) = pg_bind_in_items(col_type, &items)?;
                let mut phs = Vec::with_capacity(typed_items.len());
                for val in typed_items {
                    binds.push(val);
                    phs.push(pg_placeholder(binds.len(), cast));
                }
                format!("{column} {keyword} ({})", phs.join(", "))
            }
        };
        clauses.push(clause);
    }

    Ok(combine_where_clauses(clauses, validated_raw, binds))
}

fn pg_placeholder(index: usize, cast: Option<&'static str>) -> String {
    match cast {
        Some(ty) => format!("CAST(${index} AS {ty})"),
        None => format!("${index}"),
    }
}

fn is_pg_text_like_type(data_type: &str) -> bool {
    let lower = data_type.trim().to_ascii_lowercase();
    matches!(lower.as_str(), "text" | "name" | "citext")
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
}

fn is_pg_uuid_type(data_type: &str) -> bool {
    data_type.trim().eq_ignore_ascii_case("uuid")
}

fn is_pg_integer_type(data_type: &str) -> bool {
    let lower = data_type.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "smallint" | "int2" | "integer" | "int" | "int4" | "bigint" | "int8"
    )
}

fn is_pg_float_or_numeric_type(data_type: &str) -> bool {
    let lower = data_type.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "real" | "float4" | "double precision" | "float8" | "numeric" | "decimal"
    ) || lower.starts_with("numeric(")
        || lower.starts_with("decimal(")
}

fn pg_bind_scalar(
    col_type: Option<&str>,
    op: FilterOp,
    raw: &str,
) -> (FilterValue, Option<&'static str>) {
    if matches!(op, FilterOp::Like | FilterOp::NotLike) {
        return (FilterValue::Text(raw.to_string()), None);
    }
    match col_type {
        Some(ty) if is_pg_text_like_type(ty) => (FilterValue::Text(raw.to_string()), None),
        Some(ty) if is_pg_uuid_type(ty) => (FilterValue::Text(raw.to_string()), Some("uuid")),
        _ => (parse_filter_value(raw), None),
    }
}

fn pg_bind_in_items(
    col_type: Option<&str>,
    items: &[String],
) -> Result<(Vec<FilterValue>, Option<&'static str>), DriverError> {
    match col_type {
        // 文本类列一律按文本绑定，防止 `varchar_col IN (123)` 被绑定为 Int
        Some(ty) if is_pg_text_like_type(ty) => Ok((
            items.iter().map(|s| FilterValue::Text(s.clone())).collect(),
            None,
        )),
        // UUID 列按文本绑定并显式 CAST 为 uuid
        Some(ty) if is_pg_uuid_type(ty) => Ok((
            items.iter().map(|s| FilterValue::Text(s.clone())).collect(),
            Some("uuid"),
        )),
        // 整型列要求各项全部可解析为整数
        Some(ty) if is_pg_integer_type(ty) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let parsed = item.parse::<i64>().map_err(|_| DriverError::InvalidSql)?;
                out.push(FilterValue::Int(parsed));
            }
            Ok((out, None))
        }
        // 浮点 / NUMERIC 列要求各项全部为有限数值（按 numeric/float8 安全绑定）
        Some(ty) if is_pg_float_or_numeric_type(ty) => {
            let lower = ty.trim().to_ascii_lowercase();
            let is_numeric = lower.starts_with("numeric") || lower.starts_with("decimal");
            if is_numeric {
                // 校验为合法数值格式后按文本 + CAST($N AS numeric) 绑定，保留十进制精度
                for item in items {
                    let v = item.parse::<f64>().map_err(|_| DriverError::InvalidSql)?;
                    if !v.is_finite() {
                        return Err(DriverError::InvalidSql);
                    }
                }
                return Ok((
                    items.iter().map(|s| FilterValue::Text(s.clone())).collect(),
                    Some("numeric"),
                ));
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let v = item.parse::<f64>().map_err(|_| DriverError::InvalidSql)?;
                if !v.is_finite() {
                    return Err(DriverError::InvalidSql);
                }
                out.push(FilterValue::Float(v));
            }
            Ok((out, None))
        }
        // 未知或其余类型：同构时按解析类型绑定，异构（如 `123, abc`）统一按 Text 绑定
        _ => {
            let parsed: Vec<FilterValue> = items.iter().map(|s| parse_filter_value(s)).collect();
            let has_int = parsed.iter().any(|v| matches!(v, FilterValue::Int(_)));
            let has_float = parsed.iter().any(|v| matches!(v, FilterValue::Float(_)));
            let has_text = parsed.iter().any(|v| matches!(v, FilterValue::Text(_)));
            let kind_count = usize::from(has_int) + usize::from(has_float) + usize::from(has_text);
            if kind_count > 1 {
                Ok((
                    items.iter().map(|s| FilterValue::Text(s.clone())).collect(),
                    None,
                ))
            } else {
                Ok((parsed, None))
            }
        }
    }
}

fn scalar_sql_op(op: FilterOp) -> &'static str {
    match op {
        FilterOp::Eq => "=",
        FilterOp::NotEq => "<>",
        FilterOp::Gt => ">",
        FilterOp::GtEq => ">=",
        FilterOp::Lt => "<",
        FilterOp::LtEq => "<=",
        FilterOp::Like => "LIKE",
        FilterOp::NotLike => "NOT LIKE",
        FilterOp::IsNull | FilterOp::IsNotNull | FilterOp::In | FilterOp::NotIn => unreachable!(),
    }
}

fn combine_where_clauses(
    mut clauses: Vec<String>,
    raw_where: Option<String>,
    binds: Vec<FilterValue>,
) -> (String, Vec<FilterValue>) {
    if let Some(expr) = raw_where {
        clauses.push(format!("({expr})"));
    }
    if clauses.is_empty() {
        (String::new(), binds)
    } else {
        (format!(" WHERE {}", clauses.join(" AND ")), binds)
    }
}

/// 顶层（`depth == 0`）禁止出现的 SQL 子句关键字（防脱出 `WHERE (<expr>)`）。
const RAW_WHERE_TOP_LEVEL_FORBIDDEN: &[&str] = &[
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "ORDER",
    "GROUP",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "FETCH",
    "INTO",
    "FOR",
    "LOCK",
    "PROCEDURE",
    "WINDOW",
    "RETURNING",
    "VALUES",
];

/// 任意深度均禁止出现的语句 / DDL / DML / 控制关键字。
const RAW_WHERE_ANY_DEPTH_FORBIDDEN: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "DROP",
    "ALTER",
    "CREATE",
    "TRUNCATE",
    "REPLACE",
    "GRANT",
    "REVOKE",
    "CALL",
    "EXEC",
    "EXECUTE",
    "DO",
    "SET",
    "VACUUM",
    "ANALYZE",
    "LOAD",
    "PREPARE",
    "DEALLOCATE",
    "PRAGMA",
    "ATTACH",
    "DETACH",
    "COPY",
];

/// 任意深度均禁止出现的锁表 / 写文件连续关键字序列（即使藏在子查询中也拒绝）。
const RAW_WHERE_FORBIDDEN_SEQUENCES: &[&[&str]] = &[
    &["FOR", "UPDATE"],
    &["FOR", "SHARE"],
    &["FOR", "NO", "KEY", "UPDATE"],
    &["FOR", "KEY", "SHARE"],
    &["LOCK", "IN", "SHARE", "MODE"],
    &["INTO", "OUTFILE"],
    &["INTO", "DUMPFILE"],
];

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawWhereToken {
    word: String,
    depth: usize,
}

/// 校验表浏览页手写单行原生 `WHERE` 条件（R3）。
///
/// 防护规则：
/// - `None` 或空白字符串返回 `Ok(None)`；
/// - 必须单行（拒绝 `\r`、`\n`、`\0`）；
/// - 方言感知词法扫描：支持单引号（MySQL `\` 转义，PG `E'...'` / `U&'...'` / `$tag$...$tag$`）、
///   双引号、MySQL/SQLite 反引号、SQLite `[...]`，未闭合即拒绝（`InvalidSql`）；
/// - 拒绝引号/标识符外的注释（`--`、`/*`、`*/`、MySQL `#`）；
/// - 拒绝引号/标识符外的分号 `;`（`MultipleStatements`）；
/// - 拒绝引号/标识符外的位置绑定占位符（MySQL/SQLite `?`，PG `$<digits>`）；
/// - 括号必须成对闭合且不能下溢（防 `1=1) ...` 逃逸）；
/// - 顶层禁止子句关键字（`UNION`/`ORDER`/`LIMIT` 等），任意深度禁止 DML/DDL 与锁/写文件序列。
pub fn validate_raw_where(
    raw: Option<&str>,
    dialect: SqlDialect,
) -> Result<Option<String>, DriverError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.contains(['\r', '\n', '\0']) {
        return Err(DriverError::InvalidSql);
    }

    let chars: Vec<char> = trimmed.chars().collect();
    let mut index = 0usize;
    let mut depth = 0usize;
    let mut prev_is_ident = false;
    let mut tokens: Vec<RawWhereToken> = Vec::new();
    let mut word = String::new();

    let flush_word = |word: &mut String, depth: usize, tokens: &mut Vec<RawWhereToken>| {
        if !word.is_empty() {
            tokens.push(RawWhereToken {
                word: word.to_ascii_uppercase(),
                depth,
            });
            word.clear();
        }
    };

    while index < chars.len() {
        let ch = chars[index];
        let next = chars.get(index + 1).copied();

        // PostgreSQL 扩展字符串 E'...' / U&'...'
        if dialect == SqlDialect::PostgreSql && !prev_is_ident {
            if matches!(ch, 'e' | 'E') && next == Some('\'') {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_single_quote(&chars, index + 2, true)?;
                prev_is_ident = false;
                continue;
            }
            if matches!(ch, 'u' | 'U') && next == Some('&') && chars.get(index + 2) == Some(&'\'') {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_single_quote(&chars, index + 3, false)?;
                prev_is_ident = false;
                continue;
            }
        }

        match ch {
            '\'' => {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_single_quote(&chars, index + 1, dialect == SqlDialect::MySql)?;
                prev_is_ident = false;
            }
            '"' => {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_quoted_ident(&chars, index + 1, '"', dialect == SqlDialect::MySql)?;
                prev_is_ident = false;
            }
            '`' if matches!(dialect, SqlDialect::MySql | SqlDialect::Sqlite) => {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_quoted_ident(&chars, index + 1, '`', false)?;
                prev_is_ident = false;
            }
            '[' if dialect == SqlDialect::Sqlite => {
                flush_word(&mut word, depth, &mut tokens);
                index = scan_sqlite_bracket_ident(&chars, index + 1)?;
                prev_is_ident = false;
            }
            '-' if next == Some('-') => return Err(DriverError::InvalidSql),
            '/' if next == Some('*') => return Err(DriverError::InvalidSql),
            '*' if next == Some('/') => return Err(DriverError::InvalidSql),
            '#' if dialect == SqlDialect::MySql => return Err(DriverError::InvalidSql),
            ';' => return Err(DriverError::MultipleStatements),
            '?' if matches!(dialect, SqlDialect::MySql | SqlDialect::Sqlite) => {
                return Err(DriverError::InvalidSql);
            }
            '$' if dialect == SqlDialect::PostgreSql => {
                if prev_is_ident {
                    // PG 合法的非首标识符字符 `$`（如 `col$1`、`a$x$`），保留在当前标识符内，
                    // 避免误触 `$tag$` dollar-quote 或 `$<digits>` 占位符扫描引发词法失步。
                    word.push('$');
                    index += 1;
                    prev_is_ident = true;
                } else {
                    flush_word(&mut word, depth, &mut tokens);
                    // 拒绝 PG 位置占位符 `$<digits>`
                    if next.is_some_and(|c| c.is_ascii_digit()) {
                        return Err(DriverError::InvalidSql);
                    }
                    // 解析 PG dollar-quote `$tag$...$tag$`
                    if let Some(after_dollar) = try_scan_pg_dollar_quote(&chars, index)? {
                        index = after_dollar;
                        prev_is_ident = false;
                        continue;
                    }
                    index += 1;
                    prev_is_ident = false;
                }
            }
            '(' => {
                flush_word(&mut word, depth, &mut tokens);
                depth += 1;
                index += 1;
                prev_is_ident = false;
            }
            ')' => {
                flush_word(&mut word, depth, &mut tokens);
                if depth == 0 {
                    return Err(DriverError::InvalidSql);
                }
                depth -= 1;
                index += 1;
                prev_is_ident = false;
            }
            c if c.is_ascii_alphanumeric() || c == '_' => {
                word.push(c);
                index += 1;
                prev_is_ident = true;
            }
            _ => {
                flush_word(&mut word, depth, &mut tokens);
                index += 1;
                prev_is_ident = ch.is_alphanumeric() || ch == '_';
            }
        }
    }

    flush_word(&mut word, depth, &mut tokens);
    if depth != 0 {
        return Err(DriverError::InvalidSql);
    }

    for token in &tokens {
        if RAW_WHERE_ANY_DEPTH_FORBIDDEN.contains(&token.word.as_str()) {
            return Err(DriverError::InvalidSql);
        }
        if token.depth == 0 && RAW_WHERE_TOP_LEVEL_FORBIDDEN.contains(&token.word.as_str()) {
            return Err(DriverError::InvalidSql);
        }
    }

    // 检查任意深度禁止的连续关键字序列（且要求序列内括号深度一致，避免跨括号误判或漏判）
    for seq in RAW_WHERE_FORBIDDEN_SEQUENCES {
        if seq.len() <= tokens.len()
            && tokens.windows(seq.len()).any(|win| {
                let first_depth = win[0].depth;
                win.iter()
                    .enumerate()
                    .all(|(i, tok)| tok.depth == first_depth && tok.word == seq[i])
            })
        {
            return Err(DriverError::InvalidSql);
        }
    }

    Ok(Some(trimmed.to_string()))
}

fn scan_single_quote(
    chars: &[char],
    mut index: usize,
    backslash_escape: bool,
) -> Result<usize, DriverError> {
    while index < chars.len() {
        let ch = chars[index];
        if backslash_escape && ch == '\\' {
            if index + 1 >= chars.len() {
                return Err(DriverError::InvalidSql);
            }
            index += 2;
            continue;
        }
        if ch == '\'' {
            if chars.get(index + 1) == Some(&'\'') {
                index += 2;
                continue;
            }
            return Ok(index + 1);
        }
        index += 1;
    }
    Err(DriverError::InvalidSql)
}

fn scan_quoted_ident(
    chars: &[char],
    mut index: usize,
    quote: char,
    reject_backslash: bool,
) -> Result<usize, DriverError> {
    while index < chars.len() {
        if reject_backslash && chars[index] == '\\' {
            return Err(DriverError::InvalidSql);
        }
        if chars[index] == quote {
            if chars.get(index + 1) == Some(&quote) {
                index += 2;
                continue;
            }
            return Ok(index + 1);
        }
        index += 1;
    }
    Err(DriverError::InvalidSql)
}

fn scan_sqlite_bracket_ident(chars: &[char], mut index: usize) -> Result<usize, DriverError> {
    while index < chars.len() {
        if chars[index] == ']' {
            return Ok(index + 1);
        }
        index += 1;
    }
    Err(DriverError::InvalidSql)
}

/// 尝试从 `index`（位于 `$`）扫描 PG dollar-quote。
/// 若匹配 `$tag$` 开界但未闭合，返回 `Err(DriverError::InvalidSql)`；
/// 若不是 `$tag$` 形式则返回 `Ok(None)`。
fn try_scan_pg_dollar_quote(chars: &[char], start: usize) -> Result<Option<usize>, DriverError> {
    let mut end = start + 1;
    if end < chars.len() && (chars[end].is_ascii_alphabetic() || chars[end] == '_') {
        end += 1;
        while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_') {
            end += 1;
        }
    }
    if end >= chars.len() || chars[end] != '$' {
        return Ok(None);
    }
    let tag = &chars[start..=end];
    let mut cursor = end + 1;
    while cursor + tag.len() <= chars.len() {
        if &chars[cursor..cursor + tag.len()] == tag {
            return Ok(Some(cursor + tag.len()));
        }
        cursor += 1;
    }
    Err(DriverError::InvalidSql)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_in_filter_items_splits_commas_newlines_and_enforces_bounds() {
        assert_eq!(
            parse_in_filter_items("1, 2,\n 3\r\n, , 4 ").unwrap(),
            vec!["1", "2", "3", "4"]
        );
        assert!(matches!(
            parse_in_filter_items(" , \n \r\n "),
            Err(DriverError::InvalidSql)
        ));
        let ok_1000 = (1..=MAX_IN_FILTER_VALUES)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            parse_in_filter_items(&ok_1000).unwrap().len(),
            MAX_IN_FILTER_VALUES
        );
        let over_1000 = (1..=MAX_IN_FILTER_VALUES + 1)
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(matches!(
            parse_in_filter_items(&over_1000),
            Err(DriverError::InvalidSql)
        ));
    }

    #[test]
    fn build_browse_where_supports_in_not_in_and_raw_where() {
        let (sql, binds) = build_browse_where(
            &[
                TableFilter {
                    column: "id".to_string(),
                    op: FilterOp::In,
                    value: "1, 2\n3".to_string(),
                },
                TableFilter {
                    column: "status".to_string(),
                    op: FilterOp::NotIn,
                    value: "deleted, banned".to_string(),
                },
            ],
            Some("age >= 18 AND active = 1"),
            SqlDialect::MySql,
        )
        .unwrap();
        assert_eq!(
            sql,
            " WHERE `id` IN (?, ?, ?) AND `status` NOT IN (?, ?) AND (age >= 18 AND active = 1)"
        );
        assert_eq!(
            binds,
            vec![
                FilterValue::Int(1),
                FilterValue::Int(2),
                FilterValue::Int(3),
                FilterValue::Text("deleted".to_string()),
                FilterValue::Text("banned".to_string()),
            ]
        );
    }

    #[test]
    fn pg_browse_where_resolves_column_types_and_heterogeneous_in_lists() {
        let mut types = HashMap::new();
        types.insert("code".to_string(), "character varying(20)".to_string());
        types.insert("id".to_string(), "integer".to_string());
        types.insert("uid".to_string(), "uuid".to_string());

        // varchar_col IN (123, 007)：必须全部绑定为 Text，保留前导零且不报错
        let (sql, binds) = build_pg_browse_where(
            &[TableFilter {
                column: "code".to_string(),
                op: FilterOp::In,
                value: "123, 007".to_string(),
            }],
            None,
            &types,
        )
        .unwrap();
        assert_eq!(sql, " WHERE \"code\" IN ($1, $2)");
        assert_eq!(
            binds,
            vec![
                FilterValue::Text("123".to_string()),
                FilterValue::Text("007".to_string()),
            ]
        );

        // 异构列表 IN (123, abc) 在未查到列类型时也统一绑定为 Text
        let (sql, binds) = build_pg_browse_where(
            &[TableFilter {
                column: "unknown_col".to_string(),
                op: FilterOp::In,
                value: "123, abc".to_string(),
            }],
            None,
            &types,
        )
        .unwrap();
        assert_eq!(sql, " WHERE \"unknown_col\" IN ($1, $2)");
        assert_eq!(
            binds,
            vec![
                FilterValue::Text("123".to_string()),
                FilterValue::Text("abc".to_string()),
            ]
        );

        // integer 列全数字绑 Int，含文本拒绝 InvalidSql
        let (_, binds) = build_pg_browse_where(
            &[TableFilter {
                column: "id".to_string(),
                op: FilterOp::In,
                value: "1, 2".to_string(),
            }],
            None,
            &types,
        )
        .unwrap();
        assert_eq!(binds, vec![FilterValue::Int(1), FilterValue::Int(2)]);
        assert!(matches!(
            build_pg_browse_where(
                &[TableFilter {
                    column: "id".to_string(),
                    op: FilterOp::In,
                    value: "1, abc".to_string(),
                }],
                None,
                &types,
            ),
            Err(DriverError::InvalidSql)
        ));

        // uuid 列显式 CAST 为 uuid
        let (sql, _) = build_pg_browse_where(
            &[TableFilter {
                column: "uid".to_string(),
                op: FilterOp::In,
                value: "550e8400-e29b-41d4-a716-446655440000".to_string(),
            }],
            None,
            &types,
        )
        .unwrap();
        assert_eq!(sql, " WHERE \"uid\" IN (CAST($1 AS uuid))");
    }

    #[test]
    fn validate_raw_where_accepts_safe_expressions_and_literals() {
        assert_eq!(validate_raw_where(None, SqlDialect::MySql).unwrap(), None);
        assert_eq!(
            validate_raw_where(Some("   "), SqlDialect::PostgreSql).unwrap(),
            None
        );

        // 字符串与标识符内部的关键字/注释符/分号/?/$1 不应误杀
        let safe_cases = [
            (
                SqlDialect::MySql,
                "status = 'active; -- not comment /* */ # ?' AND `order` = 1",
            ),
            (SqlDialect::MySql, r"note = 'it\'s ok; DROP TABLE x'"),
            (
                SqlDialect::PostgreSql,
                "payload ? 'k' AND title = $tag$a; UNION SELECT 1$tag$ AND raw = E'x\\';--'",
            ),
            (
                SqlDialect::PostgreSql,
                "txt = U&'d\\0061t\\+000061' AND tag <> '$1'",
            ),
            (
                SqlDialect::Sqlite,
                "[group] = 'a;b' AND id IN (SELECT user_id FROM orders ORDER BY id LIMIT 5)",
            ),
        ];
        for (dialect, expr) in safe_cases {
            let res = validate_raw_where(Some(expr), dialect)
                .unwrap_or_else(|e| panic!("{dialect:?} 合法条件应放行 `{expr}`: {e:?}"));
            assert_eq!(res.as_deref(), Some(expr));
        }
    }

    #[test]
    fn validate_raw_where_rejects_injections_comments_placeholders_and_newlines() {
        let mysql_bad = [
            "a = 1\nOR b = 2",
            "a = 1\rOR b = 2",
            "a = 1\0",
            "a = 'unclosed",
            "`unclosed = 1",
            "(a = 1",
            "a = 1) OR (1 = 1",
            "a = 1 -- comment",
            "a = 1 /* block */",
            "a = 1 */",
            "a = 1 # mysql comment",
            "a = ?",
            "a = 1 UNION SELECT * FROM secrets",
            "a = 1 ORDER BY id",
            "a = 1 LIMIT 1",
            "a = 1 INTO OUTFILE '/tmp/x'",
            "a = 1 FOR UPDATE",
            "a = 1 LOCK IN SHARE MODE",
            "EXISTS (SELECT 1 FROM t FOR UPDATE)",
            "EXISTS (DELETE FROM t)",
            "DROP TABLE users",
        ];
        for expr in mysql_bad {
            assert!(
                validate_raw_where(Some(expr), SqlDialect::MySql).is_err(),
                "MySQL 应拒绝 `{expr}`"
            );
        }

        // 分号返回 MultipleStatements
        assert!(matches!(
            validate_raw_where(Some("1=1; DROP TABLE users"), SqlDialect::MySql),
            Err(DriverError::MultipleStatements)
        ));

        // PostgreSQL 占位符 $1 拒绝、未闭合 dollar-quote 拒绝、# 允许作为操作符（非注释）
        assert!(validate_raw_where(Some("id = $1"), SqlDialect::PostgreSql).is_err());
        assert!(validate_raw_where(Some("s = $tag$unclosed"), SqlDialect::PostgreSql).is_err());
        assert!(validate_raw_where(Some("arr @> ARRAY[1]"), SqlDialect::PostgreSql).is_ok());

        // SQLite 方括号未闭合拒绝、`?` 拒绝、`#` 允许在非 MySQL
        assert!(validate_raw_where(Some("[col = 1"), SqlDialect::Sqlite).is_err());
        assert!(validate_raw_where(Some("id = ?"), SqlDialect::Sqlite).is_err());
        assert!(validate_raw_where(Some("PRAGMA user_version"), SqlDialect::Sqlite).is_err());
    }

    #[test]
    fn validate_raw_where_prevents_mysql_double_quote_backslash_and_pg_ident_dollar_desync() {
        // 1. MySQL 默认关闭 ANSI_QUOTES 时 `"..."` 内 `\"` 会被识别为转义，必须直接拒绝 `\`
        assert!(matches!(
            validate_raw_where(
                Some(r#"a = "x\" AND 'y" ) UNION SELECT 1,2 -- '"#),
                SqlDialect::MySql
            ),
            Err(DriverError::InvalidSql)
        ));
        // PG 与 SQLite 中 `"..."` 始终是标识符（`\` 无转义意义），仍可正常使用
        assert!(validate_raw_where(Some(r#""a\b" = 1"#), SqlDialect::PostgreSql).is_ok());

        // 2. PG 标识符内部允许 `$`（如 `col$1`、`a$x$`），不得将其误扫为 dollar-quote 或位置参数
        assert_eq!(
            validate_raw_where(Some("col$1 = 1"), SqlDialect::PostgreSql).unwrap(),
            Some("col$1 = 1".to_string())
        );
        assert!(matches!(
            validate_raw_where(
                Some("1=1 OR a$x$) UNION SELECT 1,2 -- $x$"),
                SqlDialect::PostgreSql
            ),
            Err(DriverError::InvalidSql)
        ));
        assert!(matches!(
            validate_raw_where(
                Some("(1=1 OR a$x$) UNION SELECT 1,2 -- $x$"),
                SqlDialect::PostgreSql
            ),
            Err(DriverError::InvalidSql)
        ));
    }
}
