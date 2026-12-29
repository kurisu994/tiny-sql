//! SSH 信任主机管理与 `~/.ssh/config` 只读导入命令

use serde::Serialize;
use ssh_multihop::ssh_config::{
    list_hosts_from_default, resolve_host_from_default, ImportedSshHop, SshConfigImportResult,
};
use tauri::State;

use crate::config::ssh_known_hosts::KnownHostEntry;
use crate::config::store;
use crate::state::AppState;

/// `~/.ssh/config` 解析响应，供前端一键填充多跳 SSH 表单
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigImportResponse {
    pub alias: String,
    pub hops: Vec<store::SshHop>,
    pub warnings: Vec<String>,
}

impl From<ImportedSshHop> for store::SshHop {
    fn from(hop: ImportedSshHop) -> Self {
        Self {
            host: hop.host,
            port: hop.port,
            username: hop.username,
            auth_type: hop.auth_type,
            password: None,
            private_key_path: hop.private_key_path,
        }
    }
}

impl From<SshConfigImportResult> for SshConfigImportResponse {
    fn from(result: SshConfigImportResult) -> Self {
        Self {
            alias: result.alias,
            hops: result.hops.into_iter().map(Into::into).collect(),
            warnings: result.warnings,
        }
    }
}

/// 列出已记录的 SSH 信任主机指纹列表（自有 `known_hosts.json`）。
#[tauri::command]
pub fn ssh_known_hosts_list(state: State<'_, AppState>) -> Result<Vec<KnownHostEntry>, String> {
    Ok(state.known_hosts.list())
}

/// 从自有 `known_hosts.json` 移除指定 `host:port` 的指纹。
/// 移除后下次连接该主机将重新触发标准 TOFU 弹窗确认。
#[tauri::command]
pub fn ssh_known_hosts_remove(
    state: State<'_, AppState>,
    host_port: String,
) -> Result<bool, String> {
    state.known_hosts.remove(&host_port)
}

/// 单次只读列出 `~/.ssh/config` 中所有具名 Host 别名（排除通配符与否定模式）。
#[tauri::command]
pub fn ssh_config_list_hosts() -> Result<Vec<String>, String> {
    list_hosts_from_default().map_err(|e| e.i18n_key().to_string())
}

/// 单次只读解析 `~/.ssh/config` 中的目标 Host 及其递归 `ProxyJump` 多跳链路。
#[tauri::command]
pub fn ssh_config_resolve_host(alias: String) -> Result<SshConfigImportResponse, String> {
    resolve_host_from_default(&alias)
        .map(Into::into)
        .map_err(|e| e.i18n_key().to_string())
}

/// 前端回传 SSH keyboard-interactive（OTP / 2FA）交互挑战答案；取消时传 `None`。
/// 回答仅以 `Zeroizing<String>` 驻留内存，无匹配等待（已超时/已取消）时静默成功。
#[tauri::command]
pub async fn ssh_keyboard_interactive_response(
    state: State<'_, AppState>,
    challenge_id: String,
    answers: Option<Vec<String>>,
) -> Result<(), String> {
    let zeroized = answers.map(|list| list.into_iter().map(zeroize::Zeroizing::new).collect());
    state.ssh_challenge.resolve(&challenge_id, zeroized);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_result_converts_to_camel_case_response() {
        let result = SshConfigImportResult {
            alias: "prod-db".to_string(),
            hops: vec![
                ImportedSshHop {
                    host: "bastion.example.com".to_string(),
                    port: 2222,
                    username: "ops".to_string(),
                    auth_type: "agent".to_string(),
                    private_key_path: None,
                },
                ImportedSshHop {
                    host: "10.0.0.10".to_string(),
                    port: 22,
                    username: "dba".to_string(),
                    auth_type: "privateKey".to_string(),
                    private_key_path: Some("~/.ssh/id_ed25519".to_string()),
                },
            ],
            warnings: vec!["Include warning".to_string()],
        };

        let response: SshConfigImportResponse = result.into();
        let json = serde_json::to_value(&response).unwrap();
        assert_eq!(json["alias"], "prod-db");
        assert_eq!(json["hops"][0]["authType"], "agent");
        assert_eq!(json["hops"][1]["authType"], "privateKey");
        assert_eq!(json["hops"][1]["privateKeyPath"], "~/.ssh/id_ed25519");
        assert_eq!(json["warnings"][0], "Include warning");
    }
}
