//! BYOK AI 副驾驶 Tauri 命令（FR-265）
//!
//! 严格数据隔离边界：
//! - 本模块**严禁**引入或访问 `db_driver`、`Driver`、`RowSet` 或任何连接查询方法；
//! - API Key 仅通过 `SecurityManager` 加密存放在 `secrets.enc` 中，绝不回传明文给前端。

use tauri::State;

use crate::ai::{request_assist, AiAssistInput, AiAssistResult};
use crate::commands::query::QueryCommandError;
use crate::state::AppState;

/// 查询是否已配置 BYOK AI API Key（仅返回布尔状态，绝不回传明文）。
#[tauri::command]
pub fn ai_get_key_status(state: State<'_, AppState>) -> Result<bool, String> {
    state.security.get_ai_api_key().map(|key| key.is_some())
}

/// 保存或清除 BYOK AI API Key（传入空串视为清除）。
#[tauri::command]
pub fn ai_set_api_key(state: State<'_, AppState>, api_key: String) -> Result<(), String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        state.security.clear_ai_api_key()
    } else {
        state.security.save_ai_api_key(trimmed)
    }
}

/// 调用 BYOK AI 副驾驶（生成 SQL / 报错诊断 / EXPLAIN 索引优化）。
///
/// 仅接受 DDL 摘要与 SQL/报错/EXPLAIN 文本；当 `input.enabled == false` 时
/// 立即返回 `error.ai.disabled`，不读取密钥也不发起任何网络请求。
#[tauri::command]
pub async fn ai_assist(
    state: State<'_, AppState>,
    input: AiAssistInput,
) -> Result<AiAssistResult, QueryCommandError> {
    if !input.enabled {
        return Err(QueryCommandError::from_key("error.ai.disabled"));
    }
    let api_key = state
        .security
        .get_ai_api_key()
        .map_err(QueryCommandError::from_key)?;
    request_assist(&input, api_key.as_deref())
        .await
        .map_err(QueryCommandError::from_key)
}
