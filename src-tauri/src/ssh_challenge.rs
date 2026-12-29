//! SSH keyboard-interactive（OTP / 2FA）交互式挑战通道（R4）
//!
//! 镜像 [`crate::tofu::SshTofuManager`] 的请求-挂起-唤醒模型：
//! - 遇到多轮 `InfoRequest` 时，生成唯一 UUID `challenge_id`，emit
//!   `ssh:keyboard-interactive-request` 事件给前端弹窗并挂起等待（最多 120s）；
//! - 前端通过 `ssh_keyboard_interactive_response` 回传答案（或 `None` 取消），
//!   回答在内存中仅以 `Zeroizing<String>` 持有并直接唤醒对应等待，绝不落盘或打印日志；
//! - 连接关闭或重连时按 `connection_id` 清理全部挂起中的挑战，防止残留等待。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use ssh_multihop::{KeyboardInteractiveRequest, KeyboardInteractiveResponse};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
use uuid::Uuid;

/// 交互式认证等待超时：超过即视为取消（防止弹窗关闭或用户离开导致永久挂起）。
pub const CHALLENGE_TIMEOUT: Duration = Duration::from_secs(120);

/// 后端下发 SSH 交互式认证挑战的事件名（与前端 `SSH_KEYBOARD_INTERACTIVE_EVENT` 对齐）。
pub const SSH_KEYBOARD_INTERACTIVE_EVENT: &str = "ssh:keyboard-interactive-request";

/// emit 给前端的单条交互提示载荷。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardInteractivePromptPayload {
    pub prompt: String,
    pub echo: bool,
}

/// emit 给前端的交互式认证请求载荷（与前端 `KeyboardInteractiveRequestPayload` 完全一致）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardInteractiveRequestPayload {
    pub challenge_id: String,
    pub connection_id: String,
    pub hop_index: usize,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub name: String,
    pub instructions: String,
    pub prompts: Vec<KeyboardInteractivePromptPayload>,
}

struct PendingChallenge {
    connection_id: String,
    sender: oneshot::Sender<KeyboardInteractiveResponse>,
}

/// SSH keyboard-interactive 挑战管理器 —— 维护等待中的 OTP/2FA 挑战与内存一次性回调通道。
///
/// 零持久化：仅在内存中维护 `challenge_id -> (connection_id, oneshot::Sender)`，
/// 答案始终封装于 [`zeroize::Zeroizing<String>`]。
#[derive(Default)]
pub struct SshChallengeManager {
    pending: Mutex<HashMap<String, PendingChallenge>>,
}

impl SshChallengeManager {
    /// 发起一次交互式挑战：emit 事件给前端并挂起等待（最多 120s）。
    /// 返回 `Some(answers)` 表示用户输入完成；`None` 表示取消、连接关闭或超时。
    pub async fn request(
        &self,
        app: &AppHandle,
        connection_id: &str,
        req: KeyboardInteractiveRequest,
    ) -> KeyboardInteractiveResponse {
        let challenge_id = Uuid::new_v4().to_string();
        let rx = self.register_pending(challenge_id.clone(), connection_id.to_string());

        let payload = build_payload(&challenge_id, connection_id, req);
        if app.emit(SSH_KEYBOARD_INTERACTIVE_EVENT, payload).is_err() {
            self.pending.lock().unwrap().remove(&challenge_id);
            return None;
        }

        self.await_response(&challenge_id, rx, CHALLENGE_TIMEOUT)
            .await
    }

    /// 前端回传交互挑战答案（或 `None` 取消）；无匹配等待（已超时/已取消）时静默忽略。
    pub fn resolve(&self, challenge_id: &str, answers: KeyboardInteractiveResponse) -> bool {
        let pending = self.pending.lock().unwrap().remove(challenge_id);
        match pending {
            Some(entry) => {
                let _ = entry.sender.send(answers);
                true
            }
            None => false,
        }
    }

    /// 取消指定连接下全部挂起中的交互式挑战（连接关闭 / 重连时调用）。
    pub fn cancel_connection(&self, connection_id: &str) -> usize {
        let mut guard = self.pending.lock().unwrap();
        let target_ids: Vec<String> = guard
            .iter()
            .filter(|(_, entry)| entry.connection_id == connection_id)
            .map(|(id, _)| id.clone())
            .collect();
        let count = target_ids.len();
        for id in target_ids {
            if let Some(entry) = guard.remove(&id) {
                let _ = entry.sender.send(None);
            }
        }
        count
    }

    fn register_pending(
        &self,
        challenge_id: String,
        connection_id: String,
    ) -> oneshot::Receiver<KeyboardInteractiveResponse> {
        let (sender, receiver) = oneshot::channel();
        self.pending.lock().unwrap().insert(
            challenge_id,
            PendingChallenge {
                connection_id,
                sender,
            },
        );
        receiver
    }

    async fn await_response(
        &self,
        challenge_id: &str,
        rx: oneshot::Receiver<KeyboardInteractiveResponse>,
        timeout: Duration,
    ) -> KeyboardInteractiveResponse {
        let answer = match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(response)) => response,
            _ => None,
        };
        self.pending.lock().unwrap().remove(challenge_id);
        answer
    }
}

fn build_payload(
    challenge_id: &str,
    connection_id: &str,
    req: KeyboardInteractiveRequest,
) -> KeyboardInteractiveRequestPayload {
    KeyboardInteractiveRequestPayload {
        challenge_id: challenge_id.to_string(),
        connection_id: connection_id.to_string(),
        hop_index: req.hop_index,
        host: req.host,
        port: req.port,
        username: req.username,
        name: req.name,
        instructions: req.instructions,
        prompts: req
            .prompts
            .into_iter()
            .map(|item| KeyboardInteractivePromptPayload {
                prompt: item.prompt,
                echo: item.echo,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssh_multihop::KeyboardInteractivePrompt;
    use zeroize::Zeroizing;

    #[test]
    fn payload_serializes_exact_camel_case_contract() {
        let payload = build_payload(
            "chal-1",
            "conn-1",
            KeyboardInteractiveRequest {
                hop_index: 1,
                host: "bastion.internal".to_string(),
                port: 2222,
                username: "ops".to_string(),
                name: "Duo MFA".to_string(),
                instructions: "Enter TOTP".to_string(),
                prompts: vec![KeyboardInteractivePrompt {
                    prompt: "Verification code: ".to_string(),
                    echo: false,
                }],
            },
        );

        let value = serde_json::to_value(payload).unwrap();
        assert_eq!(
            SSH_KEYBOARD_INTERACTIVE_EVENT,
            "ssh:keyboard-interactive-request"
        );
        assert_eq!(value["challengeId"], "chal-1");
        assert_eq!(value["connectionId"], "conn-1");
        assert_eq!(value["hopIndex"], 1);
        assert_eq!(value["host"], "bastion.internal");
        assert_eq!(value["port"], 2222);
        assert_eq!(value["username"], "ops");
        assert_eq!(value["name"], "Duo MFA");
        assert_eq!(value["instructions"], "Enter TOTP");
        assert_eq!(value["prompts"][0]["prompt"], "Verification code: ");
        assert_eq!(value["prompts"][0]["echo"], false);
    }

    #[tokio::test]
    async fn resolve_delivers_zeroized_answers_and_cleans_up_pending() {
        let manager = SshChallengeManager::default();
        let challenge_id = Uuid::new_v4().to_string();
        let rx = manager.register_pending(challenge_id.clone(), "conn-1".to_string());

        let expected = vec![Zeroizing::new("654321".to_string())];
        assert!(manager.resolve(&challenge_id, Some(expected)));
        assert!(!manager.resolve(&challenge_id, None));

        let received = manager
            .await_response(&challenge_id, rx, Duration::from_secs(5))
            .await
            .expect("resolve 应唤醒并返回回答");
        assert_eq!(received.len(), 1);
        assert_eq!(received[0].as_str(), "654321");
        assert!(manager.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancel_connection_only_cancels_matching_connection_challenges() {
        let manager = SshChallengeManager::default();
        let rx1 = manager.register_pending("c1-a".to_string(), "conn-1".to_string());
        let rx2 = manager.register_pending("c1-b".to_string(), "conn-1".to_string());
        let rx_other = manager.register_pending("c2-a".to_string(), "conn-2".to_string());

        assert_eq!(manager.cancel_connection("conn-1"), 2);
        assert!(manager
            .await_response("c1-a", rx1, Duration::from_secs(1))
            .await
            .is_none());
        assert!(manager
            .await_response("c1-b", rx2, Duration::from_secs(1))
            .await
            .is_none());

        assert!(manager.resolve("c2-a", Some(vec![Zeroizing::new("999999".to_string())])));
        let other = manager
            .await_response("c2-a", rx_other, Duration::from_secs(1))
            .await
            .expect("其他连接的挑战不应被误取消");
        assert_eq!(other[0].as_str(), "999999");
        assert!(manager.pending.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn timeout_returns_none_and_removes_pending_entry() {
        let manager = SshChallengeManager::default();
        let rx = manager.register_pending("c-timeout".to_string(), "conn-1".to_string());

        let result = manager
            .await_response("c-timeout", rx, Duration::from_millis(20))
            .await;
        assert!(result.is_none());
        assert!(manager.pending.lock().unwrap().is_empty());
        assert!(!manager.resolve(
            "c-timeout",
            Some(vec![Zeroizing::new("123456".to_string())])
        ));
    }
}
