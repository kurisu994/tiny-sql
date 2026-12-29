//! 隐私优先 BYOK AI 副驾驶核心模块（FR-265）
//!
//! 安全不变量（零业务行数据隔离）：
//! - 本模块**严禁**引入或调用 `db_driver`、`Driver::query`、`Driver::browse_table` 或任何 `RowSet` / 行数据；
//! - 仅接收结构化表定义摘要（表名、列名、类型、空值、主键、外键）、当前 SQL、报错文本与 EXPLAIN 摘要；
//! - 默认关闭（`enabled == false` 时立即返回 `error.ai.disabled` 且不发起任何网络请求）；
//! - 仅构造并发送 OpenAI 兼容 `/chat/completions` 请求，不自动执行任何返回的 SQL。

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// AI HTTP 请求超时时间（秒）
const AI_REQUEST_TIMEOUT_SECS: u64 = 45;

/// AI 连通性探测与模型列表请求超时时间（秒）
const AI_PROBE_TIMEOUT_SECS: u64 = 15;

/// 传给 AI 的单列表结构摘要（仅 DDL 元数据，不含任何业务行数据）
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiColumnSchema {
    /// 列名
    pub name: String,
    /// 列数据类型
    pub data_type: String,
    /// 是否允许为 NULL
    pub nullable: bool,
    /// 是否为主键列
    pub is_primary_key: bool,
}

/// 传给 AI 的单表结构摘要（仅 DDL 元数据，不含任何业务行数据）
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiTableSchema {
    /// 表名
    pub table_name: String,
    /// 列定义列表
    pub columns: Vec<AiColumnSchema>,
    /// 外键摘要列表
    #[serde(default)]
    pub foreign_keys: Vec<String>,
}

/// AI 副驾驶工作模式
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AiAssistMode {
    /// `⌘I` 内联生成 / 复杂 JOIN 编写
    Generate,
    /// SQL 报错一键诊断修复
    Diagnose,
    /// EXPLAIN 慢查询与索引优化建议
    Optimize,
}

/// AI 副驾驶请求入参（严禁携带业务行数据）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistInput {
    /// 是否启用 AI 副驾驶（默认关闭）
    pub enabled: bool,
    /// 服务提供方：`"openai_compatible"` | `"ollama"`
    pub provider: String,
    /// 接口基础地址（仅允许 `http://` 或 `https://`）
    pub base_url: String,
    /// 模型名称
    pub model: String,
    /// 数据库方言（如 `"mysql"` / `"postgresql"` / `"sqlite"`）
    pub driver: String,
    /// 辅助模式
    pub mode: AiAssistMode,
    /// 用户自然语言指令
    #[serde(default)]
    pub prompt: String,
    /// 编辑器当前 SQL
    #[serde(default)]
    pub current_sql: String,
    /// 最近一次报错信息（Diagnose 模式）
    #[serde(default)]
    pub error_message: Option<String>,
    /// EXPLAIN 执行计划文本摘要（Optimize 模式）
    #[serde(default)]
    pub explain_summary: Option<String>,
    /// 选中的相关表 DDL 摘要
    #[serde(default)]
    pub tables: Vec<AiTableSchema>,
}

/// AI 副驾驶返回结果
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistResult {
    /// 从响应中提取的可执行 SQL 建议（仅作预览/填充，由本地代码控制执行安全）
    pub sql: Option<String>,
    /// 中文解释说明
    pub explanation: String,
}

/// AI 连通性测试 / 模型列表探测入参（绝不含业务表或行数据）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProbeInput {
    /// 服务提供方：`"openai_compatible"` | `"ollama"`
    pub provider: String,
    /// 接口基础地址（仅允许 `http://` 或 `https://`）
    pub base_url: String,
    /// 待探测的目标模型名称（可为空）
    #[serde(default)]
    pub model: String,
    /// 可选的表单临时 API Key；为空时回退读取后端已保存密钥
    #[serde(default)]
    pub api_key: Option<String>,
}

/// AI 连通性测试结果
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiConnectionTestResult {
    /// 服务端是否可达且鉴权通过
    pub ok: bool,
    /// 探测往返耗时（毫秒）
    pub latency_ms: u64,
    /// 探测到的模型 ID 列表（已去重并排序）
    pub models: Vec<String>,
    /// 当 `model` 非空且服务端返回模型列表时，指示是否匹配；未传模型或回退探测时为 `None`
    pub model_matched: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct ModelsListResponse {
    #[serde(default)]
    data: Vec<OpenAiModelEntry>,
    #[serde(default)]
    models: Vec<OllamaModelEntry>,
}

#[derive(Debug, Deserialize)]
struct OpenAiModelEntry {
    id: String,
}

#[derive(Debug, Deserialize)]
struct OllamaModelEntry {
    #[serde(default)]
    name: String,
    #[serde(default)]
    model: String,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionResponse {
    #[serde(default)]
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatMessage,
}

#[derive(Debug, Deserialize)]
struct ChatMessage {
    content: Option<String>,
}

/// 校验基础 URL 合法性（禁止 userinfo `@`、query `?`、fragment `#` 与空白），返回去除末尾 `/` 的 URL。
fn validate_and_trim_base_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let after_scheme = if let Some(rest) = trimmed.strip_prefix("http://") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("https://") {
        rest
    } else {
        return Err("error.ai.invalid_config".to_string());
    };

    // 拒绝空主机、路径前导斜杠、空白、userinfo(@)、query(?) 与 fragment(#)，防止 SSRF / 凭据注入
    if after_scheme.is_empty()
        || after_scheme.starts_with('/')
        || after_scheme.starts_with(':')
        || after_scheme.chars().any(char::is_whitespace)
        || after_scheme.contains('@')
        || after_scheme.contains('?')
        || after_scheme.contains('#')
    {
        return Err("error.ai.invalid_config".to_string());
    }

    let authority = after_scheme.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.starts_with(':') {
        return Err("error.ai.invalid_config".to_string());
    }

    Ok(trimmed.to_string())
}

/// 校验并规范化 OpenAI 兼容 Chat Completions 接口地址。
///
/// 规则：
/// - 必须以 `http://` 或 `https://` 开头且包含有效主机部分（拒绝 `@` / `?` / `#`）；
/// - 去除末尾 `/` 后：
///   - 若已以 `/chat/completions` 结尾则原样保留；
///   - 若以 `/v1` 结尾则拼接 `/chat/completions`；
///   - 否则拼接 `/v1/chat/completions`。
pub fn normalize_chat_completions_url(base_url: &str) -> Result<String, String> {
    let trimmed = validate_and_trim_base_url(base_url)?;

    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed)
    } else if trimmed.ends_with("/v1") {
        Ok(format!("{trimmed}/chat/completions"))
    } else {
        Ok(format!("{trimmed}/v1/chat/completions"))
    }
}

/// 校验并规范化 OpenAI 兼容 `/v1/models` 接口地址。
///
/// 规则：
/// - 必须满足 [`validate_and_trim_base_url`] 校验；
/// - 去除末尾 `/` 后：
///   - 若以 `/chat/completions` 结尾，替换为 `/models`；
///   - 若已以 `/models` 结尾，原样保留；
///   - 若以 `/v1` 结尾，拼接 `/models`；
///   - 否则拼接 `/v1/models`。
pub fn normalize_models_url(base_url: &str) -> Result<String, String> {
    let trimmed = validate_and_trim_base_url(base_url)?;

    if let Some(prefix) = trimmed.strip_suffix("/chat/completions") {
        Ok(format!("{prefix}/models"))
    } else if trimmed.ends_with("/models") {
        Ok(trimmed)
    } else if trimmed.ends_with("/v1") {
        Ok(format!("{trimmed}/models"))
    } else {
        Ok(format!("{trimmed}/v1/models"))
    }
}

/// 校验配置合法性并返回规范化后的请求 URL 与可选 API Key。
fn validate_request_config<'a>(
    input: &AiAssistInput,
    api_key: Option<&'a str>,
) -> Result<(String, Option<&'a str>), String> {
    if !input.enabled {
        return Err("error.ai.disabled".to_string());
    }

    let provider = input.provider.trim();
    if provider != "openai_compatible" && provider != "ollama" {
        return Err("error.ai.invalid_config".to_string());
    }

    if input.model.trim().is_empty() {
        return Err("error.ai.invalid_config".to_string());
    }

    let endpoint = normalize_chat_completions_url(&input.base_url)?;
    let clean_key = api_key.map(str::trim).filter(|k| !k.is_empty());

    if provider == "openai_compatible" && clean_key.is_none() {
        return Err("error.ai.missing_key".to_string());
    }

    Ok((endpoint, clean_key))
}

/// 构造仅包含 DDL 摘要与 SQL/报错/EXPLAIN 的 OpenAI Chat Completions JSON 请求体。
pub fn build_chat_request_body(input: &AiAssistInput) -> serde_json::Value {
    let mode_label = match input.mode {
        AiAssistMode::Generate => "生成 / 改写 SQL",
        AiAssistMode::Diagnose => "报错诊断修复",
        AiAssistMode::Optimize => "EXPLAIN 慢查询与索引优化",
    };

    let system_prompt = "你是 tiny-sql 的隐私优先 SQL 副驾驶。你只能看到表结构（DDL 摘要）、当前 SQL、报错信息或 EXPLAIN 执行计划，绝无业务表行数据。\
请严格基于给定表结构与数据库方言提供准确建议，并用简洁中文说明。\
若需要给出 SQL，请将其放在单个 ```sql ... ``` 代码块中。";

    let mut sections = Vec::new();
    sections.push(format!("任务模式: {mode_label}"));
    if !input.driver.trim().is_empty() {
        sections.push(format!("数据库方言: {}", input.driver.trim()));
    }

    if input.tables.is_empty() {
        sections.push("表结构（DDL 摘要）: 无".to_string());
    } else {
        let mut ddl_lines = Vec::with_capacity(input.tables.len());
        for table in &input.tables {
            let cols: Vec<String> = table
                .columns
                .iter()
                .map(|col| {
                    let mut flags = Vec::new();
                    if col.is_primary_key {
                        flags.push("PK");
                    }
                    flags.push(if col.nullable { "NULL" } else { "NOT NULL" });
                    format!("{} {} ({})", col.name, col.data_type, flags.join(", "))
                })
                .collect();
            let mut line = format!("- {}: [{}]", table.table_name, cols.join("; "));
            if !table.foreign_keys.is_empty() {
                line.push_str(&format!("; 外键: {}", table.foreign_keys.join("; ")));
            }
            ddl_lines.push(line);
        }
        sections.push(format!("表结构（DDL 摘要）:\n{}", ddl_lines.join("\n")));
    }

    if !input.current_sql.trim().is_empty() {
        sections.push(format!(
            "当前 SQL:\n```sql\n{}\n```",
            input.current_sql.trim()
        ));
    }

    if let Some(err) = input
        .error_message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sections.push(format!("报错信息:\n{err}"));
    }

    if let Some(explain) = input
        .explain_summary
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sections.push(format!("EXPLAIN 摘要:\n{explain}"));
    }

    if !input.prompt.trim().is_empty() {
        sections.push(format!("用户要求:\n{}", input.prompt.trim()));
    }

    serde_json::json!({
        "model": input.model.trim(),
        "temperature": 0.2,
        "messages": [
            {
                "role": "system",
                "content": system_prompt,
            },
            {
                "role": "user",
                "content": sections.join("\n\n"),
            }
        ]
    })
}

/// 从模型回复文本中提取 SQL 代码块与剩余解释文字。
pub fn parse_ai_response_content(content: &str) -> AiAssistResult {
    if let Some((sql, explanation)) = extract_fenced_sql(content) {
        AiAssistResult {
            sql: Some(sql),
            explanation,
        }
    } else {
        AiAssistResult {
            sql: None,
            explanation: content.trim().to_string(),
        }
    }
}

/// 优先提取 ```` ```sql ```` 代码块；若无则回退匹配通用/方言代码块。
fn extract_fenced_sql(content: &str) -> Option<(String, String)> {
    let preferred_tags = ["sql"];
    let fallback_tags = ["", "mysql", "postgresql", "postgres", "sqlite"];

    find_fenced_block(content, &preferred_tags)
        .or_else(|| find_fenced_block(content, &fallback_tags))
}

fn find_fenced_block(content: &str, allowed_tags: &[&str]) -> Option<(String, String)> {
    let mut cursor = 0usize;
    while let Some(rel_start) = content[cursor..].find("```") {
        let fence_start = cursor + rel_start;
        let after_ticks = fence_start + 3;
        let Some(rel_newline) = content[after_ticks..].find('\n') else {
            break;
        };
        let tag = content[after_ticks..after_ticks + rel_newline]
            .trim()
            .to_ascii_lowercase();
        let body_start = after_ticks + rel_newline + 1;
        let Some(rel_end) = content[body_start..].find("```") else {
            break;
        };
        let body_end = body_start + rel_end;
        let fence_end = body_end + 3;

        if allowed_tags.iter().any(|allowed| *allowed == tag) {
            let sql = content[body_start..body_end].trim();
            if !sql.is_empty() {
                let before = content[..fence_start].trim();
                let after = content[fence_end..].trim();
                let explanation = match (before.is_empty(), after.is_empty()) {
                    (true, true) => String::new(),
                    (false, true) => before.to_string(),
                    (true, false) => after.to_string(),
                    (false, false) => format!("{before}\n\n{after}"),
                };
                return Some((sql.to_string(), explanation));
            }
        }
        cursor = fence_end;
    }
    None
}

/// 发起 BYOK AI 副驾驶请求（支持 OpenAI 兼容接口与本地 Ollama）。
pub async fn request_assist(
    input: &AiAssistInput,
    api_key: Option<&str>,
) -> Result<AiAssistResult, String> {
    let (endpoint, clean_key) = validate_request_config(input, api_key)?;
    let body = build_chat_request_body(input);

    // 幂等安装 rustls ring CryptoProvider，避免运行期或单测缺少 provider
    let _ = rustls::crypto::ring::default_provider().install_default();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(AI_REQUEST_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "error.ai.request_failed".to_string())?;

    let mut request = client.post(&endpoint).json(&body);
    if let Some(key) = clean_key {
        request = request.bearer_auth(key);
    }

    let response = request
        .send()
        .await
        .map_err(|_| "error.ai.request_failed".to_string())?;

    if !response.status().is_success() {
        return Err("error.ai.request_failed".to_string());
    }

    let parsed: ChatCompletionResponse = response
        .json()
        .await
        .map_err(|_| "error.ai.request_failed".to_string())?;

    let content = parsed
        .choices
        .into_iter()
        .find_map(|c| c.message.content)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "error.ai.request_failed".to_string())?;

    Ok(parse_ai_response_content(&content))
}

/// 校验探测请求入参并解析有效 API Key（优先使用请求中的非空临时 Key，否则回退已存密钥）。
fn resolve_probe_auth<'a>(
    input: &'a AiProbeInput,
    stored_key: Option<&'a str>,
) -> Result<Option<&'a str>, String> {
    let provider = input.provider.trim();
    if provider != "openai_compatible" && provider != "ollama" {
        return Err("error.ai.invalid_config".to_string());
    }

    let draft_key = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());
    let saved_key = stored_key.map(str::trim).filter(|k| !k.is_empty());
    let effective_key = draft_key.or(saved_key);

    if provider == "openai_compatible" && effective_key.is_none() {
        return Err("error.ai.missing_key".to_string());
    }

    Ok(effective_key)
}

/// 构造带超时与禁用重定向策略的探测客户端（防重定向 SSRF 与 Bearer 密钥泄漏）。
fn build_probe_client() -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(AI_PROBE_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "error.ai.request_failed".to_string())
}

/// 解析 `/v1/models`（OpenAI `{ data: [{ id }] }`）或 Ollama `{ models: [{ name }] }` 响应，去重排序。
fn parse_models_payload(payload: ModelsListResponse) -> Vec<String> {
    let mut unique = BTreeSet::new();
    for item in payload.data {
        let id = item.id.trim();
        if !id.is_empty() {
            unique.insert(id.to_string());
        }
    }
    for item in payload.models {
        let name = if !item.name.trim().is_empty() {
            item.name.trim()
        } else {
            item.model.trim()
        };
        if !name.is_empty() {
            unique.insert(name.to_string());
        }
    }
    unique.into_iter().collect()
}

/// 拉取 AI 服务端可用模型列表（仅元数据枚举，绝不触碰数据库或业务行数据）。
pub async fn list_models(
    input: &AiProbeInput,
    stored_key: Option<&str>,
) -> Result<Vec<String>, String> {
    let effective_key = resolve_probe_auth(input, stored_key)?;
    let models_url = normalize_models_url(&input.base_url)?;
    let client = build_probe_client()?;

    let mut req = client.get(&models_url);
    if let Some(key) = effective_key {
        req = req.bearer_auth(key);
    }

    let resp = req
        .send()
        .await
        .map_err(|_| "error.ai.request_failed".to_string())?;
    if !resp.status().is_success() {
        return Err("error.ai.request_failed".to_string());
    }

    let parsed: ModelsListResponse = resp
        .json()
        .await
        .map_err(|_| "error.ai.request_failed".to_string())?;
    Ok(parse_models_payload(parsed))
}

/// 测试 AI 服务连通性与模型可用性：
/// - 优先探测 `GET <models_url>`；
/// - 若服务返回 404/405 且配置了非空 `model`，则回退发送最小 `POST <chat_completions_url>` (`max_tokens: 1`)。
pub async fn test_connection(
    input: &AiProbeInput,
    stored_key: Option<&str>,
) -> Result<AiConnectionTestResult, String> {
    let effective_key = resolve_probe_auth(input, stored_key)?;
    let models_url = normalize_models_url(&input.base_url)?;
    let chat_url = normalize_chat_completions_url(&input.base_url)?;
    let client = build_probe_client()?;

    let started = Instant::now();
    let mut req = client.get(&models_url);
    if let Some(key) = effective_key {
        req = req.bearer_auth(key);
    }

    let resp = req
        .send()
        .await
        .map_err(|_| "error.ai.request_failed".to_string())?;
    let status = resp.status();
    let trimmed_model = input.model.trim();

    if status.is_success() {
        let parsed: ModelsListResponse = resp
            .json()
            .await
            .map_err(|_| "error.ai.request_failed".to_string())?;
        let models = parse_models_payload(parsed);
        let latency_ms = started.elapsed().as_millis() as u64;
        let model_matched =
            (!trimmed_model.is_empty()).then(|| models.iter().any(|m| m == trimmed_model));
        return Ok(AiConnectionTestResult {
            ok: true,
            latency_ms,
            models,
            model_matched,
        });
    }

    if (status == reqwest::StatusCode::NOT_FOUND
        || status == reqwest::StatusCode::METHOD_NOT_ALLOWED)
        && !trimmed_model.is_empty()
    {
        let body = serde_json::json!({
            "model": trimmed_model,
            "max_tokens": 1,
            "messages": [
                {
                    "role": "user",
                    "content": "ping"
                }
            ]
        });
        let mut fallback_req = client.post(&chat_url).json(&body);
        if let Some(key) = effective_key {
            fallback_req = fallback_req.bearer_auth(key);
        }
        let fallback_resp = fallback_req
            .send()
            .await
            .map_err(|_| "error.ai.request_failed".to_string())?;
        if fallback_resp.status().is_success() {
            let latency_ms = started.elapsed().as_millis() as u64;
            return Ok(AiConnectionTestResult {
                ok: true,
                latency_ms,
                models: Vec::new(),
                model_matched: None,
            });
        }
    }

    Err("error.ai.request_failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    #[derive(Debug)]
    struct CapturedHttpRequest {
        request_line: String,
        headers: HashMap<String, String>,
        body: String,
    }

    fn base_input() -> AiAssistInput {
        AiAssistInput {
            enabled: true,
            provider: "openai_compatible".to_string(),
            base_url: "https://api.openai.com/v1".to_string(),
            model: "gpt-4o-mini".to_string(),
            driver: "postgresql".to_string(),
            mode: AiAssistMode::Generate,
            prompt: "查询最近下单的用户".to_string(),
            current_sql: "SELECT * FROM users;".to_string(),
            error_message: Some("column u.missing does not exist".to_string()),
            explain_summary: Some("Seq Scan on orders (cost=0.00..12.50 rows=250)".to_string()),
            tables: vec![
                AiTableSchema {
                    table_name: "users".to_string(),
                    columns: vec![
                        AiColumnSchema {
                            name: "id".to_string(),
                            data_type: "bigint".to_string(),
                            nullable: false,
                            is_primary_key: true,
                        },
                        AiColumnSchema {
                            name: "email".to_string(),
                            data_type: "varchar(255)".to_string(),
                            nullable: false,
                            is_primary_key: false,
                        },
                    ],
                    foreign_keys: vec![],
                },
                AiTableSchema {
                    table_name: "orders".to_string(),
                    columns: vec![AiColumnSchema {
                        name: "user_id".to_string(),
                        data_type: "bigint".to_string(),
                        nullable: false,
                        is_primary_key: false,
                    }],
                    foreign_keys: vec!["orders.user_id -> users.id".to_string()],
                },
            ],
        }
    }

    fn spawn_mock_http_server(
        response_content: &str,
    ) -> (String, mpsc::Receiver<CapturedHttpRequest>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();
        let response_json = serde_json::json!({
            "choices": [{
                "message": {
                    "content": response_content
                }
            }]
        })
        .to_string();

        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut buffer = Vec::new();
            let mut chunk = [0u8; 4096];
            let header_end;
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    return;
                }
                buffer.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos;
                    break;
                }
            }

            let header_text = String::from_utf8_lossy(&buffer[..header_end]).to_string();
            let mut lines = header_text.split("\r\n");
            let request_line = lines.next().unwrap_or_default().to_string();
            let mut headers = HashMap::new();
            for line in lines {
                if let Some((k, v)) = line.split_once(':') {
                    headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                }
            }
            let content_length = headers
                .get("content-length")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);

            let body_start = header_end + 4;
            while buffer.len() < body_start + content_length {
                let n = stream.read(&mut chunk).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buffer.extend_from_slice(&chunk[..n]);
            }
            let body = String::from_utf8_lossy(&buffer[body_start..body_start + content_length])
                .to_string();

            let _ = tx.send(CapturedHttpRequest {
                request_line,
                headers,
                body,
            });

            let http_response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response_json.len(),
                response_json
            );
            let _ = stream.write_all(http_response.as_bytes());
            let _ = stream.flush();
        });

        (format!("http://127.0.0.1:{}", addr.port()), rx)
    }

    #[tokio::test]
    async fn disabled_returns_error_without_making_network_call() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();

        let mut input = base_input();
        input.enabled = false;
        input.base_url = format!("http://127.0.0.1:{port}");

        let err = request_assist(&input, Some("sk-test")).await.unwrap_err();
        assert_eq!(err, "error.ai.disabled");
        // 监听器不应收到任何连接
        assert!(listener.accept().is_err());
    }

    #[tokio::test]
    async fn openai_compatible_missing_key_is_rejected() {
        let input = base_input();
        assert_eq!(
            request_assist(&input, None).await.unwrap_err(),
            "error.ai.missing_key"
        );
        assert_eq!(
            request_assist(&input, Some("   ")).await.unwrap_err(),
            "error.ai.missing_key"
        );
    }

    #[test]
    fn invalid_config_and_url_normalization_behave_as_specified() {
        assert_eq!(
            normalize_chat_completions_url("http://127.0.0.1:11434").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("http://127.0.0.1:11434/").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://api.openai.com/v1").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://api.openai.com/v1/").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://api.openai.com/v1/chat/completions").unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_completions_url("https://proxy.example.com/custom/chat/completions/")
                .unwrap(),
            "https://proxy.example.com/custom/chat/completions"
        );

        assert_eq!(
            normalize_chat_completions_url("ftp://example.com").unwrap_err(),
            "error.ai.invalid_config"
        );
        assert_eq!(
            normalize_chat_completions_url("https://").unwrap_err(),
            "error.ai.invalid_config"
        );
        assert_eq!(
            normalize_chat_completions_url("").unwrap_err(),
            "error.ai.invalid_config"
        );

        let mut bad_model = base_input();
        bad_model.model = "   ".to_string();
        assert_eq!(
            validate_request_config(&bad_model, Some("sk-1")).unwrap_err(),
            "error.ai.invalid_config"
        );

        let mut bad_provider = base_input();
        bad_provider.provider = "anthropic".to_string();
        assert_eq!(
            validate_request_config(&bad_provider, Some("sk-1")).unwrap_err(),
            "error.ai.invalid_config"
        );
    }

    #[tokio::test]
    async fn ollama_without_key_succeeds_and_omits_authorization_header() {
        let (base_url, rx) = spawn_mock_http_server(
            "建议按 user_id 关联查询：\n\n```sql\nSELECT u.id, u.email FROM users u INNER JOIN orders o ON o.user_id = u.id;\n```\n\n记得确认索引覆盖。",
        );

        let mut input = base_input();
        input.provider = "ollama".to_string();
        input.base_url = base_url;
        input.model = "qwen2.5-coder:7b".to_string();

        let res = request_assist(&input, None).await.unwrap();
        assert_eq!(
            res.sql.as_deref(),
            Some("SELECT u.id, u.email FROM users u INNER JOIN orders o ON o.user_id = u.id;")
        );
        assert_eq!(
            res.explanation,
            "建议按 user_id 关联查询：\n\n记得确认索引覆盖。"
        );

        let captured = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(captured.request_line, "POST /v1/chat/completions HTTP/1.1");
        assert!(
            !captured.headers.contains_key("authorization"),
            "Ollama 未配 Key 时不得发送 Authorization 请求头"
        );
    }

    #[tokio::test]
    async fn openai_compatible_sends_only_ddl_and_sql_with_zero_business_row_data() {
        let (base_url, rx) = spawn_mock_http_server(
            "```sql\nCREATE INDEX idx_orders_user_id ON orders (user_id);\n```",
        );

        let mut input = base_input();
        input.mode = AiAssistMode::Optimize;
        input.base_url = format!("{base_url}/v1");

        let res = request_assist(&input, Some("sk-live-secret"))
            .await
            .unwrap();
        assert_eq!(
            res.sql.as_deref(),
            Some("CREATE INDEX idx_orders_user_id ON orders (user_id);")
        );

        let captured = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(captured.request_line, "POST /v1/chat/completions HTTP/1.1");
        assert_eq!(
            captured.headers.get("authorization").map(String::as_str),
            Some("Bearer sk-live-secret")
        );

        let json: serde_json::Value = serde_json::from_str(&captured.body).unwrap();
        assert_eq!(json["model"], "gpt-4o-mini");
        let messages = json["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        let user_content = messages[1]["content"].as_str().unwrap();

        // 必须包含 DDL 摘要、当前 SQL、报错与 EXPLAIN 摘要
        assert!(user_content.contains("users"));
        assert!(user_content.contains("orders.user_id -> users.id"));
        assert!(user_content.contains("SELECT * FROM users;"));
        assert!(user_content.contains("column u.missing does not exist"));
        assert!(user_content.contains("Seq Scan on orders"));
        assert!(user_content.contains("查询最近下单的用户"));

        // 严格断言请求体只含结构化 DDL 与 SQL 元数据，绝对不含任何业务行数据字段或示例行值
        assert!(json.get("rows").is_none());
        assert!(json.get("rowSet").is_none());
        assert!(json.get("data").is_none());
        assert!(!captured.body.contains("alice@"));
        assert!(!captured.body.contains("row_values"));
    }

    #[test]
    fn parse_ai_response_handles_plain_text_without_sql_block() {
        let res = parse_ai_response_content("当前索引已覆盖该查询，无需新增索引。");
        assert_eq!(res.sql, None);
        assert_eq!(res.explanation, "当前索引已覆盖该查询，无需新增索引。");
    }

    #[test]
    fn url_validation_rejects_userinfo_query_fragment_and_normalizes_models_url() {
        for bad in [
            "https://user:pass@api.openai.com/v1",
            "https://api.openai.com/v1?foo=bar",
            "https://api.openai.com/v1#frag",
            "http://:8080/v1",
            "https://api.openai.com/v1 bad",
        ] {
            assert_eq!(
                normalize_chat_completions_url(bad).unwrap_err(),
                "error.ai.invalid_config",
                "chat url 应拒绝非法地址: {bad}"
            );
            assert_eq!(
                normalize_models_url(bad).unwrap_err(),
                "error.ai.invalid_config",
                "models url 应拒绝非法地址: {bad}"
            );
        }

        assert_eq!(
            normalize_models_url("http://127.0.0.1:11434").unwrap(),
            "http://127.0.0.1:11434/v1/models"
        );
        assert_eq!(
            normalize_models_url("https://api.openai.com/v1/").unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            normalize_models_url("https://api.openai.com/v1/chat/completions").unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            normalize_models_url("https://proxy.example.com/custom/models/").unwrap(),
            "https://proxy.example.com/custom/models"
        );
    }

    fn spawn_scripted_http_server(
        responses: Vec<(u16, &'static str, String)>,
    ) -> (String, mpsc::Receiver<CapturedHttpRequest>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel();

        std::thread::spawn(move || {
            for (status, reason, response_json) in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end;
                loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buffer.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos;
                        break;
                    }
                }

                let header_text = String::from_utf8_lossy(&buffer[..header_end]).to_string();
                let mut lines = header_text.split("\r\n");
                let request_line = lines.next().unwrap_or_default().to_string();
                let mut headers = HashMap::new();
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                    }
                }
                let content_length = headers
                    .get("content-length")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0);

                let body_start = header_end + 4;
                while buffer.len() < body_start + content_length {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buffer.extend_from_slice(&chunk[..n]);
                }
                let body =
                    String::from_utf8_lossy(&buffer[body_start..body_start + content_length])
                        .to_string();

                let _ = tx.send(CapturedHttpRequest {
                    request_line,
                    headers,
                    body,
                });

                let extra_header = if status == 302 {
                    "Location: http://127.0.0.1:9/secret\r\n"
                } else {
                    ""
                };
                let http_response = format!(
                    "HTTP/1.1 {status} {reason}\r\n{extra_header}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    response_json.len(),
                    response_json
                );
                let _ = stream.write_all(http_response.as_bytes());
                let _ = stream.flush();
            }
        });

        (format!("http://127.0.0.1:{}", addr.port()), rx)
    }

    #[tokio::test]
    async fn list_models_supports_openai_and_ollama_and_deduplicates_sorted() {
        let (base_url, rx) = spawn_scripted_http_server(vec![(
            200,
            "OK",
            serde_json::json!({
                "data": [
                    { "id": "gpt-4o" },
                    { "id": "gpt-4o-mini" },
                    { "id": "gpt-4o" },
                    { "id": "  " }
                ]
            })
            .to_string(),
        )]);

        let input = AiProbeInput {
            provider: "openai_compatible".to_string(),
            base_url: base_url.clone(),
            model: "gpt-4o-mini".to_string(),
            api_key: Some("sk-draft".to_string()),
        };
        let models = list_models(&input, Some("sk-stored")).await.unwrap();
        assert_eq!(models, vec!["gpt-4o", "gpt-4o-mini"]);

        let captured = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(captured.request_line, "GET /v1/models HTTP/1.1");
        assert_eq!(
            captured.headers.get("authorization").map(String::as_str),
            Some("Bearer sk-draft")
        );

        let (ollama_url, rx_ollama) = spawn_scripted_http_server(vec![(
            200,
            "OK",
            serde_json::json!({
                "models": [
                    { "name": "qwen2.5-coder:7b" },
                    { "name": "llama3.2:3b" }
                ]
            })
            .to_string(),
        )]);
        let ollama_input = AiProbeInput {
            provider: "ollama".to_string(),
            base_url: ollama_url,
            model: String::new(),
            api_key: None,
        };
        let ollama_models = list_models(&ollama_input, None).await.unwrap();
        assert_eq!(ollama_models, vec!["llama3.2:3b", "qwen2.5-coder:7b"]);
        let captured_ollama = rx_ollama.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(!captured_ollama.headers.contains_key("authorization"));
    }

    #[tokio::test]
    async fn test_connection_checks_model_match_and_falls_back_on_404_405() {
        let (base_url, _rx) = spawn_scripted_http_server(vec![(
            200,
            "OK",
            serde_json::json!({
                "data": [{ "id": "gpt-4o-mini" }]
            })
            .to_string(),
        )]);
        let res = test_connection(
            &AiProbeInput {
                provider: "openai_compatible".to_string(),
                base_url,
                model: "gpt-4o".to_string(),
                api_key: None,
            },
            Some("sk-stored"),
        )
        .await
        .unwrap();
        assert!(res.ok);
        assert_eq!(res.models, vec!["gpt-4o-mini"]);
        assert_eq!(res.model_matched, Some(false));

        // 404 时在非空模型场景回退到 POST /chat/completions
        let (fallback_url, rx_fallback) = spawn_scripted_http_server(vec![
            (404, "Not Found", "{}".to_string()),
            (
                200,
                "OK",
                serde_json::json!({
                    "choices": [{ "message": { "content": "pong" } }]
                })
                .to_string(),
            ),
        ]);
        let fallback_res = test_connection(
            &AiProbeInput {
                provider: "openai_compatible".to_string(),
                base_url: fallback_url,
                model: "custom-model".to_string(),
                api_key: Some("sk-test".to_string()),
            },
            None,
        )
        .await
        .unwrap();
        assert!(fallback_res.ok);
        assert!(fallback_res.models.is_empty());
        assert_eq!(fallback_res.model_matched, None);

        let first = rx_fallback.recv_timeout(Duration::from_secs(3)).unwrap();
        let second = rx_fallback.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(first.request_line, "GET /v1/models HTTP/1.1");
        assert_eq!(second.request_line, "POST /v1/chat/completions HTTP/1.1");
    }

    #[tokio::test]
    async fn probe_does_not_follow_redirects() {
        let (base_url, _rx) = spawn_scripted_http_server(vec![(302, "Found", "{}".to_string())]);
        let err = list_models(
            &AiProbeInput {
                provider: "ollama".to_string(),
                base_url,
                model: String::new(),
                api_key: None,
            },
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(err, "error.ai.request_failed");
    }
}
