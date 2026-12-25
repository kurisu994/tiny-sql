//! OpenSSH `~/.ssh/config` 单次只读解析器
//!
//! 严格只读（仅调用 `std::fs::read_to_string`），绝不写入或修改用户的 `~/.ssh/config`。
//! 支持：
//! - 跨多个 `Host` 块的 OpenSSH 首次匹配生效语义（含 `Host *`、多模式与 `!` 否定模式）
//! - `HostName`、`Port`、`User`、`IdentityFile`、`ProxyJump`
//! - `ProxyJump` 逗号多跳与递归展开（支持 `[user@]host[:port]`、IPv6 `[user@][::1][:port]`、
//!   别名、`none` 停止跳转、环依赖检测 `ProxyJumpCycle` 与最大深度 16）
//! - 对 `Include`、`Match`、`ProxyCommand` 等未支持指令输出非致命 `warnings`，不中止解析

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use thiserror::Error;

/// `ProxyJump` 递归展开的最大深度上限，防止配置异常导致无限递归。
const MAX_PROXY_JUMP_DEPTH: usize = 16;

/// 解析后的单跳 SSH 配置（供上层转为持久化 `SshHop`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedSshHop {
    pub host: String,
    pub port: u16,
    pub username: String,
    /// `"privateKey"` | `"agent"`
    pub auth_type: String,
    pub private_key_path: Option<String>,
}

/// SSH Config 解析结果，包含展开后的多跳链路与非致命告警。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshConfigImportResult {
    pub alias: String,
    pub hops: Vec<ImportedSshHop>,
    pub warnings: Vec<String>,
}

/// SSH Config 解析错误，映射稳定 `error.ssh.*` i18n key。
#[derive(Debug, Error, PartialEq, Eq)]
pub enum SshConfigError {
    /// 未找到 `~/.ssh/config` 文件
    #[error("error.ssh.config_not_found")]
    NotFound,
    /// 读取 `~/.ssh/config` 失败
    #[error("error.ssh.config_read_failed: {0}")]
    ReadFailed(String),
    /// SSH Config 中未找到目标 Host 配置
    #[error("error.ssh.config_host_not_found: {0}")]
    HostNotFound(String),
    /// `ProxyJump` 存在循环引用或超出深度上限
    #[error("error.ssh.proxyjump_cycle: {0}")]
    ProxyJumpCycle(String),
}

impl SshConfigError {
    /// 返回稳定的前端 i18n key。
    pub fn i18n_key(&self) -> &'static str {
        match self {
            Self::NotFound => "error.ssh.config_not_found",
            Self::ReadFailed(_) => "error.ssh.config_read_failed",
            Self::HostNotFound(_) => "error.ssh.config_host_not_found",
            Self::ProxyJumpCycle(_) => "error.ssh.proxyjump_cycle",
        }
    }
}

/// 返回当前用户默认的 `~/.ssh/config` 路径。
pub fn default_ssh_config_path() -> Option<PathBuf> {
    crate::home_dir().map(|home| home.join(".ssh").join("config"))
}

/// 从默认 `~/.ssh/config` 列出所有具名 `Host` 别名（过滤纯通配符/否定模式）。
pub fn list_hosts_from_default() -> Result<Vec<String>, SshConfigError> {
    let path = default_ssh_config_path().ok_or(SshConfigError::NotFound)?;
    list_hosts_from_file(&path)
}

/// 从指定路径只读列出所有具名 `Host` 别名。
pub fn list_hosts_from_file(path: &Path) -> Result<Vec<String>, SshConfigError> {
    let content = read_config_readonly(path)?;
    Ok(list_hosts_from_str(&content))
}

/// 从配置文本中列出所有具名 `Host` 别名（保持出现顺序并去重，排除 `*`、`?`、`!` 模式）。
pub fn list_hosts_from_str(content: &str) -> Vec<String> {
    let parsed = parse_config(content);
    let mut seen = HashSet::new();
    let mut hosts = Vec::new();
    for block in &parsed.blocks {
        for pat in &block.patterns {
            if pat.starts_with('!') || pat.contains('*') || pat.contains('?') {
                continue;
            }
            if seen.insert(pat.clone()) {
                hosts.push(pat.clone());
            }
        }
    }
    hosts
}

/// 从默认 `~/.ssh/config` 解析目标 `alias` 及其递归 `ProxyJump` 多跳链路。
pub fn resolve_host_from_default(alias: &str) -> Result<SshConfigImportResult, SshConfigError> {
    let path = default_ssh_config_path().ok_or(SshConfigError::NotFound)?;
    resolve_host_from_file(&path, alias)
}

/// 从指定路径只读解析目标 `alias` 及其递归 `ProxyJump` 多跳链路。
pub fn resolve_host_from_file(
    path: &Path,
    alias: &str,
) -> Result<SshConfigImportResult, SshConfigError> {
    let content = read_config_readonly(path)?;
    resolve_host_from_str(&content, alias)
}

/// 从配置文本只读解析目标 `alias` 及其递归 `ProxyJump` 多跳链路。
pub fn resolve_host_from_str(
    content: &str,
    alias: &str,
) -> Result<SshConfigImportResult, SshConfigError> {
    let alias = alias.trim();
    if alias.is_empty() {
        return Err(SshConfigError::HostNotFound(String::new()));
    }

    let parsed = parse_config(content);
    let mut warnings = parsed.global_warnings.clone();
    let mut visiting = Vec::new();
    let mut hops = Vec::new();

    resolve_chain(
        &parsed,
        alias,
        None,
        None,
        true,
        &mut visiting,
        0,
        &mut hops,
        &mut warnings,
    )?;

    Ok(SshConfigImportResult {
        alias: alias.to_string(),
        hops,
        warnings,
    })
}

fn read_config_readonly(path: &Path) -> Result<String, SshConfigError> {
    match std::fs::read_to_string(path) {
        Ok(content) => Ok(content),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(SshConfigError::NotFound),
        Err(err) => Err(SshConfigError::ReadFailed(err.to_string())),
    }
}

#[derive(Debug, Default)]
struct HostBlock {
    patterns: Vec<String>,
    hostname: Option<String>,
    port: Option<u16>,
    user: Option<String>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
    proxy_command_line: Option<usize>,
}

#[derive(Debug)]
struct ParsedConfig {
    blocks: Vec<HostBlock>,
    global_warnings: Vec<String>,
}

fn parse_config(content: &str) -> ParsedConfig {
    // 首个 Host 之前的顶层指令视作隐式 `Host *`
    let mut blocks = vec![HostBlock {
        patterns: vec!["*".to_string()],
        ..Default::default()
    }];
    let mut global_warnings = Vec::new();
    let mut in_match_block = false;

    for (idx, raw_line) in content.lines().enumerate() {
        let line_no = idx + 1;
        let cleaned = strip_comment(raw_line).trim();
        if cleaned.is_empty() {
            continue;
        }

        let Some((keyword, args_raw)) = split_keyword_and_args(cleaned) else {
            continue;
        };

        match keyword.as_str() {
            "host" => {
                in_match_block = false;
                let patterns = split_tokens(args_raw);
                if !patterns.is_empty() {
                    blocks.push(HostBlock {
                        patterns,
                        ..Default::default()
                    });
                }
            }
            "match" => {
                in_match_block = true;
                push_unique_warning(
                    &mut global_warnings,
                    format!("第 {line_no} 行包含未支持指令 Match，已跳过该条件块，请核对导入结果"),
                );
            }
            "include" => {
                push_unique_warning(
                    &mut global_warnings,
                    format!(
                        "第 {line_no} 行包含未支持指令 Include（{}），未自动加载外部文件，请核对导入结果",
                        args_raw.trim()
                    ),
                );
            }
            _ if in_match_block => {
                // 跳过 Match 条件块内的指令，避免污染前面的 Host 块
            }
            "hostname" => {
                if let Some(val) = first_token(args_raw) {
                    let current = blocks.last_mut().expect("存在隐式默认块");
                    if current.hostname.is_none() {
                        current.hostname = Some(val);
                    }
                }
            }
            "port" => {
                if let Some(val) = first_token(args_raw) {
                    if let Ok(port) = val.parse::<u16>() {
                        let current = blocks.last_mut().expect("存在隐式默认块");
                        if current.port.is_none() {
                            current.port = Some(port);
                        }
                    }
                }
            }
            "user" => {
                if let Some(val) = first_token(args_raw) {
                    let current = blocks.last_mut().expect("存在隐式默认块");
                    if current.user.is_none() {
                        current.user = Some(val);
                    }
                }
            }
            "identityfile" => {
                if let Some(val) = first_token(args_raw) {
                    let current = blocks.last_mut().expect("存在隐式默认块");
                    if current.identity_file.is_none() && !val.eq_ignore_ascii_case("none") {
                        current.identity_file = Some(val);
                    }
                }
            }
            "proxyjump" => {
                let val = unquote_outer(args_raw.trim());
                if !val.is_empty() {
                    let current = blocks.last_mut().expect("存在隐式默认块");
                    if current.proxy_jump.is_none() {
                        current.proxy_jump = Some(val);
                    }
                }
            }
            "proxycommand" => {
                let current = blocks.last_mut().expect("存在隐式默认块");
                if current.proxy_command_line.is_none() {
                    current.proxy_command_line = Some(line_no);
                }
            }
            _ => {}
        }
    }

    ParsedConfig {
        blocks,
        global_warnings,
    }
}

#[allow(clippy::too_many_arguments)]
fn resolve_chain(
    parsed: &ParsedConfig,
    target: &str,
    user_override: Option<String>,
    port_override: Option<u16>,
    require_explicit_match: bool,
    visiting: &mut Vec<String>,
    depth: usize,
    out_hops: &mut Vec<ImportedSshHop>,
    warnings: &mut Vec<String>,
) -> Result<(), SshConfigError> {
    if depth > MAX_PROXY_JUMP_DEPTH {
        return Err(SshConfigError::ProxyJumpCycle(target.to_string()));
    }
    if visiting.iter().any(|seen| seen == target) {
        return Err(SshConfigError::ProxyJumpCycle(target.to_string()));
    }

    visiting.push(target.to_string());

    let matched = resolve_single_host(parsed, target, warnings);
    if require_explicit_match && !matched.found_specific {
        visiting.pop();
        return Err(SshConfigError::HostNotFound(target.to_string()));
    }

    if let Some(proxy_jump) = matched.proxy_jump.as_deref() {
        let trimmed = proxy_jump.trim();
        if !trimmed.eq_ignore_ascii_case("none") && !trimmed.is_empty() {
            for jump_raw in trimmed.split(',') {
                let jump_spec = jump_raw.trim();
                if jump_spec.is_empty() {
                    continue;
                }
                if jump_spec.eq_ignore_ascii_case("none") {
                    break;
                }
                let parsed_jump = parse_jump_spec(jump_spec);
                resolve_chain(
                    parsed,
                    &parsed_jump.host,
                    parsed_jump.user,
                    parsed_jump.port,
                    false,
                    visiting,
                    depth + 1,
                    out_hops,
                    warnings,
                )?;
            }
        }
    }

    let host = matched
        .hostname
        .map(|h| h.replace("%h", target))
        .unwrap_or_else(|| target.to_string());
    let port = port_override.or(matched.port).unwrap_or(22);
    let username = user_override
        .or(matched.user)
        .unwrap_or_else(default_username);
    let (auth_type, private_key_path) = match matched.identity_file {
        Some(path) if !path.trim().is_empty() => ("privateKey".to_string(), Some(path)),
        _ => ("agent".to_string(), None),
    };

    out_hops.push(ImportedSshHop {
        host,
        port,
        username,
        auth_type,
        private_key_path,
    });

    visiting.pop();
    Ok(())
}

#[derive(Default)]
struct ResolvedFields {
    found_specific: bool,
    hostname: Option<String>,
    port: Option<u16>,
    user: Option<String>,
    identity_file: Option<String>,
    proxy_jump: Option<String>,
}

/// 按 OpenSSH 自顶向下首次匹配生效规则汇总目标别名的有效字段。
fn resolve_single_host(
    parsed: &ParsedConfig,
    target: &str,
    warnings: &mut Vec<String>,
) -> ResolvedFields {
    let mut resolved = ResolvedFields::default();

    for block in &parsed.blocks {
        let (matched, has_specific) = block_matches(&block.patterns, target);
        if !matched {
            continue;
        }
        if has_specific {
            resolved.found_specific = true;
        }
        if resolved.hostname.is_none() {
            resolved.hostname = block.hostname.clone();
        }
        if resolved.port.is_none() {
            resolved.port = block.port;
        }
        if resolved.user.is_none() {
            resolved.user = block.user.clone();
        }
        if resolved.identity_file.is_none() {
            resolved.identity_file = block.identity_file.clone();
        }
        if resolved.proxy_jump.is_none() {
            resolved.proxy_jump = block.proxy_jump.clone();
        }
        if let Some(line_no) = block.proxy_command_line {
            push_unique_warning(
                warnings,
                format!("第 {line_no} 行包含未支持指令 ProxyCommand，请核对导入结果"),
            );
        }
    }

    resolved
}

fn push_unique_warning(warnings: &mut Vec<String>, warning: String) {
    if !warnings.contains(&warning) {
        warnings.push(warning);
    }
}

/// 判断 `Host` 块的模式列表是否匹配目标主机，以及是否命中了非纯 `*` 的具体模式。
fn block_matches(patterns: &[String], target: &str) -> (bool, bool) {
    let mut positive_matched = false;
    let mut has_specific = false;

    for pat in patterns {
        if let Some(neg) = pat.strip_prefix('!') {
            if glob_match(neg, target) {
                return (false, false);
            }
        } else if glob_match(pat, target) {
            positive_matched = true;
            if pat != "*" {
                has_specific = true;
            }
        }
    }

    (positive_matched, has_specific)
}

/// 支持 `*` 与 `?` 的轻量通配符匹配（O(n*m) 双指针回溯）。
fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }

    pi == p.len()
}

struct JumpTarget {
    user: Option<String>,
    host: String,
    port: Option<u16>,
}

/// 解析 `ProxyJump` 单跳写法：`[user@]host[:port]` 或 IPv6 `[user@][::1][:port]`。
fn parse_jump_spec(spec: &str) -> JumpTarget {
    let trimmed = spec.trim();
    let (user, host_port) = match trimmed.split_once('@') {
        Some((u, rest)) if !u.trim().is_empty() && !rest.trim().is_empty() => {
            (Some(u.trim().to_string()), rest.trim())
        }
        _ => (None, trimmed),
    };

    if let Some(after_open) = host_port.strip_prefix('[') {
        if let Some((bracketed_host, rest)) = after_open.split_once(']') {
            let port = rest.strip_prefix(':').and_then(|p| {
                (!p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
                    .then(|| p.parse::<u16>().ok())
                    .flatten()
            });
            return JumpTarget {
                user,
                host: bracketed_host.to_string(),
                port,
            };
        }
    }

    let colon_count = host_port.chars().filter(|&c| c == ':').count();
    if colon_count == 1 {
        if let Some((h, p)) = host_port.split_once(':') {
            if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(port) = p.parse::<u16>() {
                    return JumpTarget {
                        user,
                        host: h.to_string(),
                        port: Some(port),
                    };
                }
            }
        }
    }

    JumpTarget {
        user,
        host: host_port.to_string(),
        port: None,
    }
}

fn strip_comment(line: &str) -> &str {
    let mut in_quotes = false;
    for (idx, ch) in line.char_indices() {
        match ch {
            '"' => in_quotes = !in_quotes,
            '#' if !in_quotes => return &line[..idx],
            _ => {}
        }
    }
    line
}

fn split_keyword_and_args(line: &str) -> Option<(String, &str)> {
    let mut kw_end = line.len();
    for (idx, ch) in line.char_indices() {
        if ch.is_whitespace() || ch == '=' {
            kw_end = idx;
            break;
        }
    }
    if kw_end == 0 {
        return None;
    }
    let keyword = line[..kw_end].to_ascii_lowercase();
    let mut rest = line[kw_end..].trim_start();
    if let Some(after_eq) = rest.strip_prefix('=') {
        rest = after_eq.trim_start();
    }
    Some((keyword, rest))
}

fn split_tokens(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_token = false;

    for ch in input.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                has_token = true;
            }
            c if c.is_whitespace() && !in_quotes => {
                if has_token {
                    tokens.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            c => {
                current.push(c);
                has_token = true;
            }
        }
    }
    if has_token {
        tokens.push(current);
    }
    tokens
}

fn first_token(input: &str) -> Option<String> {
    split_tokens(input).into_iter().next()
}

fn unquote_outer(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn default_username() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "root".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_concrete_hosts_filtering_wildcards_and_negations() {
        let cfg = r#"
Host bastion bastion-prod *.internal !db.internal
    User ops

Host *
    ServerAliveInterval 60

Host app-db ?-temp
    HostName 10.0.1.20
"#;
        assert_eq!(
            list_hosts_from_str(cfg),
            vec![
                "bastion".to_string(),
                "bastion-prod".to_string(),
                "app-db".to_string()
            ]
        );
    }

    #[test]
    fn multi_block_first_match_wins_with_wildcards_and_negation() {
        let cfg = r#"
# 命中首个匹配的 Host 块，后续同字段不得覆盖
Host web-prod
    HostName 10.20.0.5
    User deploy

Host *.prod !web-prod
    User should-not-apply
    Port 2202

Host web-*
    Port 2222
    IdentityFile ~/.ssh/id_web

Host *
    User fallback-user
    Port 22
    IdentityFile ~/.ssh/id_default
"#;
        let resolved = resolve_host_from_str(cfg, "web-prod").unwrap();
        assert_eq!(resolved.hops.len(), 1);
        assert_eq!(resolved.hops[0].host, "10.20.0.5");
        assert_eq!(resolved.hops[0].port, 2222);
        assert_eq!(resolved.hops[0].username, "deploy");
        assert_eq!(resolved.hops[0].auth_type, "privateKey");
        assert_eq!(
            resolved.hops[0].private_key_path.as_deref(),
            Some("~/.ssh/id_web")
        );
    }

    #[test]
    fn recursive_proxy_jump_expands_multi_hop_and_ipv6() {
        let cfg = r#"
Host edge
    HostName 203.0.113.1
    User edge-user
    Port 2201
    IdentityFile ~/.ssh/id_edge

Host inner
    HostName 10.1.0.2
    User inner-user
    ProxyJump edge

Host target-db
    HostName 10.2.0.99
    User db-user
    Port 2222
    ProxyJump inner, ops@[::1]:2223
"#;
        let resolved = resolve_host_from_str(cfg, "target-db").unwrap();
        assert_eq!(
            resolved.hops,
            vec![
                ImportedSshHop {
                    host: "203.0.113.1".into(),
                    port: 2201,
                    username: "edge-user".into(),
                    auth_type: "privateKey".into(),
                    private_key_path: Some("~/.ssh/id_edge".into()),
                },
                ImportedSshHop {
                    host: "10.1.0.2".into(),
                    port: 22,
                    username: "inner-user".into(),
                    auth_type: "agent".into(),
                    private_key_path: None,
                },
                ImportedSshHop {
                    host: "::1".into(),
                    port: 2223,
                    username: "ops".into(),
                    auth_type: "agent".into(),
                    private_key_path: None,
                },
                ImportedSshHop {
                    host: "10.2.0.99".into(),
                    port: 2222,
                    username: "db-user".into(),
                    auth_type: "agent".into(),
                    private_key_path: None,
                },
            ]
        );
    }

    #[test]
    fn proxy_jump_none_stops_inherited_jump() {
        let cfg = r#"
Host direct-box
    HostName 10.0.0.8
    User alice
    ProxyJump none

Host *
    ProxyJump bastion
"#;
        let resolved = resolve_host_from_str(cfg, "direct-box").unwrap();
        assert_eq!(resolved.hops.len(), 1);
        assert_eq!(resolved.hops[0].host, "10.0.0.8");
    }

    #[test]
    fn proxy_jump_cycle_returns_cycle_error() {
        let cfg = r#"
Host hop-a
    HostName 10.0.0.1
    User u1
    ProxyJump hop-b

Host hop-b
    HostName 10.0.0.2
    User u2
    ProxyJump hop-a
"#;
        let err = resolve_host_from_str(cfg, "hop-a").unwrap_err();
        assert!(matches!(err, SshConfigError::ProxyJumpCycle(_)));
        assert_eq!(err.i18n_key(), "error.ssh.proxyjump_cycle");
    }

    #[test]
    fn unknown_host_returns_not_found_even_with_wildcard_star() {
        let cfg = r#"
Host *
    User default

Host known
    HostName 127.0.0.1
"#;
        let err = resolve_host_from_str(cfg, "missing").unwrap_err();
        assert!(matches!(err, SshConfigError::HostNotFound(_)));
        assert_eq!(err.i18n_key(), "error.ssh.config_host_not_found");
    }

    #[test]
    fn unsupported_directives_emit_non_fatal_warnings() {
        let cfg = r#"
Include conf.d/*.conf

Host tunnel-box
    HostName 10.0.0.5
    User ops
    ProxyCommand ssh -W %h:%p gateway

Match host *.internal
    User internal-user
"#;
        let resolved = resolve_host_from_str(cfg, "tunnel-box").unwrap();
        assert_eq!(resolved.hops.len(), 1);
        assert_eq!(resolved.hops[0].username, "ops");
        assert!(resolved.warnings.iter().any(|w| w.contains("Include")));
        assert!(resolved.warnings.iter().any(|w| w.contains("ProxyCommand")));
        assert!(resolved.warnings.iter().any(|w| w.contains("Match")));
    }

    static NEXT_TEST_CONFIG_ID: std::sync::atomic::AtomicUsize =
        std::sync::atomic::AtomicUsize::new(0);

    #[test]
    fn file_import_is_strictly_readonly_and_preserves_content_and_mtime() {
        let seq = NEXT_TEST_CONFIG_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "tiny-sql-ssh-cfg-{}-{}.conf",
            std::process::id(),
            seq
        ));
        let original = "Host prod\n    HostName 10.8.8.8\n    User dba\n    Port 2222\n";
        std::fs::write(&path, original).unwrap();
        let meta_before = std::fs::metadata(&path).unwrap();
        let mtime_before = meta_before.modified().unwrap();

        let hosts = list_hosts_from_file(&path).unwrap();
        assert_eq!(hosts, vec!["prod".to_string()]);
        let resolved = resolve_host_from_file(&path, "prod").unwrap();
        assert_eq!(resolved.hops[0].host, "10.8.8.8");

        let meta_after = std::fs::metadata(&path).unwrap();
        assert_eq!(meta_after.modified().unwrap(), mtime_before);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);

        let _ = std::fs::remove_file(&path);
    }
}
