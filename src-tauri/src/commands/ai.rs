//! BYOK AI 副驾驶 Tauri 命令（FR-265）
//!
//! 严格数据隔离边界：
//! - 本模块**严禁**引入或访问 `db_driver`、`Driver`、`RowSet` 或任何连接查询方法；
//! - API Key 仅通过 `SecurityManager` 加密存放在 `secrets.enc` 中，绝不回传明文给前端。

use tauri::State;

use crate::ai::{
    list_models, request_assist, test_connection, AiAssistInput, AiAssistResult,
    AiConnectionTestResult, AiProbeInput,
};
use crate::commands::query::QueryCommandError;
use crate::security::{SecurityManager, SecurityStatus};
use crate::state::AppState;

/// 校验探测命令执行前的主密码解锁状态（锁定时立即拒绝，绝不读取密文或发起网络请求）。
pub(crate) fn ensure_ai_probe_unlocked(status: SecurityStatus) -> Result<(), QueryCommandError> {
    if status == SecurityStatus::Locked {
        Err(QueryCommandError::from_key("error.security.locked"))
    } else {
        Ok(())
    }
}

async fn list_models_with_security(
    security: &SecurityManager,
    input: &AiProbeInput,
) -> Result<Vec<String>, QueryCommandError> {
    ensure_ai_probe_unlocked(security.status())?;
    let api_key = security
        .get_ai_api_key()
        .map_err(QueryCommandError::from_key)?;
    list_models(input, api_key.as_deref())
        .await
        .map_err(QueryCommandError::from_key)
}

async fn test_connection_with_security(
    security: &SecurityManager,
    input: &AiProbeInput,
) -> Result<AiConnectionTestResult, QueryCommandError> {
    ensure_ai_probe_unlocked(security.status())?;
    let api_key = security
        .get_ai_api_key()
        .map_err(QueryCommandError::from_key)?;
    test_connection(input, api_key.as_deref())
        .await
        .map_err(QueryCommandError::from_key)
}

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

/// 拉取配置服务端点下的可用模型列表（支持设置页保存前使用临时 Key 探测）。
///
/// 即使主密码锁定状态下也必须优先拒绝请求，绝不读取密文或在锁定时发起出站探测。
#[tauri::command]
pub async fn ai_list_models(
    state: State<'_, AppState>,
    input: AiProbeInput,
) -> Result<Vec<String>, QueryCommandError> {
    list_models_with_security(&state.security, &input).await
}

/// 测试 AI 服务端点连通性、鉴权状态及目标模型匹配情况（允许在启用副驾驶前先测通）。
#[tauri::command]
pub async fn ai_test_connection(
    state: State<'_, AppState>,
    input: AiProbeInput,
) -> Result<AiConnectionTestResult, QueryCommandError> {
    test_connection_with_security(&state.security, &input).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::path::PathBuf;
    use uuid::Uuid;

    fn error_key(err: QueryCommandError) -> String {
        serde_json::to_value(err).unwrap()["key"]
            .as_str()
            .unwrap()
            .to_string()
    }

    fn temp_security_dir() -> PathBuf {
        std::env::temp_dir().join(format!("tiny-sql-ai-cmd-test-{}", Uuid::new_v4()))
    }

    #[test]
    fn ensure_ai_probe_unlocked_rejects_locked_and_allows_other_states() {
        assert_eq!(
            error_key(ensure_ai_probe_unlocked(SecurityStatus::Locked).unwrap_err()),
            "error.security.locked"
        );
        assert!(ensure_ai_probe_unlocked(SecurityStatus::Disabled).is_ok());
        assert!(ensure_ai_probe_unlocked(SecurityStatus::Unlocked).is_ok());
    }

    #[tokio::test]
    async fn locked_security_manager_blocks_probe_commands_without_network_call() {
        let dir = temp_security_dir();
        let manager = SecurityManager::new(dir.clone()).unwrap();
        manager.setup_master_password("pw").unwrap();
        manager.lock();
        assert_eq!(manager.status(), SecurityStatus::Locked);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();

        let ollama_input = AiProbeInput {
            provider: "ollama".to_string(),
            base_url: format!("http://127.0.0.1:{port}"),
            model: "qwen2.5-coder:7b".to_string(),
            api_key: None,
        };
        let inline_key_input = AiProbeInput {
            provider: "openai_compatible".to_string(),
            base_url: format!("http://127.0.0.1:{port}/v1"),
            model: "gpt-4o-mini".to_string(),
            api_key: Some("sk-inline".to_string()),
        };

        assert_eq!(
            error_key(
                list_models_with_security(&manager, &ollama_input)
                    .await
                    .unwrap_err()
            ),
            "error.security.locked"
        );
        assert_eq!(
            error_key(
                test_connection_with_security(&manager, &inline_key_input)
                    .await
                    .unwrap_err()
            ),
            "error.security.locked"
        );

        // 锁定状态下绝不允许发起任何 TCP 探测连接
        assert!(listener.accept().is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
