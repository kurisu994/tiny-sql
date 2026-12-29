//! 查询工作台草稿持久化（R3）
//!
//! 按连接 ID 加密保存未关闭查询 Tab 的草稿内容与标题，整体落盘于 `workbench_drafts.enc`，
//! 复用 [`SecurityManager`] 的 v1（本地 master key）/ v2（主密码派生 key）加密策略。
//! 主密码锁定状态下，任何读取、保存、清理操作均直接返回 `error.security.locked`，
//! 绝不解密或暴露明文 SQL。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::security::{SecurityManager, SecurityStatus, WORKBENCH_DRAFTS_FILENAME};

/// 单连接最多保留的查询草稿 Tab 数量。
pub const MAX_DRAFTS_PER_CONNECTION: usize = 50;
/// 单个查询 Tab 草稿 SQL 的最大字符数（256 Ki chars）。
pub const MAX_DRAFT_SQL_CHARS: usize = 262_144;

/// 单个查询 Tab 的加密持久化草稿。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchTabDraft {
    pub id: String,
    pub title: String,
    pub sql_text: String,
    #[serde(default)]
    pub file_path: Option<String>,
}

/// 单个连接下的完整工作台草稿快照。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionWorkbenchDrafts {
    pub connection_id: String,
    #[serde(default)]
    pub active_tab_id: Option<String>,
    pub tabs: Vec<WorkbenchTabDraft>,
    pub updated_at: String,
}

/// 工作台草稿加密存储：按连接读写、清理，并强制上限与锁定守卫。
pub struct WorkbenchDraftStore {
    security: Arc<SecurityManager>,
    store_path: PathBuf,
    /// 串行化「读取 → 修改 → 原子落盘」，避免防抖保存并发写丢数据。
    io_lock: Mutex<()>,
}

impl WorkbenchDraftStore {
    /// 初始化工作台草稿存储实例。
    pub fn new(app_data_dir: PathBuf, security: Arc<SecurityManager>) -> Self {
        Self {
            security,
            store_path: app_data_dir.join(WORKBENCH_DRAFTS_FILENAME),
            io_lock: Mutex::new(()),
        }
    }

    /// 读取指定连接的查询草稿；锁定时返回 `error.security.locked`。
    pub fn load_for_connection(
        &self,
        connection_id: &str,
    ) -> Result<Option<ConnectionWorkbenchDrafts>, String> {
        if self.security.status() == SecurityStatus::Locked {
            return Err("error.security.locked".to_string());
        }
        let key = connection_id.trim();
        if key.is_empty() {
            return Ok(None);
        }
        let _guard = self.io_lock.lock().unwrap();
        let drafts = self.load_all_unlocked()?;
        Ok(drafts.get(key).cloned())
    }

    /// 保存指定连接的查询草稿；超过数量或长度上限时截断。锁定时返回 `error.security.locked`。
    pub fn save_for_connection(
        &self,
        connection_id: &str,
        active_tab_id: Option<String>,
        tabs: Vec<WorkbenchTabDraft>,
    ) -> Result<(), String> {
        if self.security.status() == SecurityStatus::Locked {
            return Err("error.security.locked".to_string());
        }
        let key = connection_id.trim();
        if key.is_empty() {
            return Err("error.connection.not_found".to_string());
        }

        let normalized_tabs: Vec<WorkbenchTabDraft> = tabs
            .into_iter()
            .take(MAX_DRAFTS_PER_CONNECTION)
            .map(|mut tab| {
                if tab.sql_text.chars().count() > MAX_DRAFT_SQL_CHARS {
                    tab.sql_text = tab.sql_text.chars().take(MAX_DRAFT_SQL_CHARS).collect();
                }
                tab.file_path = tab
                    .file_path
                    .map(|path| path.trim().to_string())
                    .filter(|path| !path.is_empty());
                tab
            })
            .collect();

        let _guard = self.io_lock.lock().unwrap();
        let mut drafts = self.load_all_unlocked()?;
        if normalized_tabs.is_empty() {
            if drafts.remove(key).is_some() {
                self.save_all_unlocked(&drafts)?;
            }
            return Ok(());
        }

        let normalized_active = active_tab_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty() && normalized_tabs.iter().any(|tab| tab.id == *id));

        drafts.insert(
            key.to_string(),
            ConnectionWorkbenchDrafts {
                connection_id: key.to_string(),
                active_tab_id: normalized_active,
                tabs: normalized_tabs,
                updated_at: chrono::Utc::now().to_rfc3339(),
            },
        );
        self.save_all_unlocked(&drafts)
    }

    /// 清除指定连接的查询草稿；锁定时返回 `error.security.locked`。
    pub fn clear_for_connection(&self, connection_id: &str) -> Result<(), String> {
        if self.security.status() == SecurityStatus::Locked {
            return Err("error.security.locked".to_string());
        }
        let key = connection_id.trim();
        if key.is_empty() {
            return Ok(());
        }
        let _guard = self.io_lock.lock().unwrap();
        if !self.store_path.exists() {
            return Ok(());
        }
        let mut drafts = self.load_all_unlocked()?;
        if drafts.remove(key).is_some() {
            self.save_all_unlocked(&drafts)?;
        }
        Ok(())
    }

    fn load_all_unlocked(&self) -> Result<HashMap<String, ConnectionWorkbenchDrafts>, String> {
        if self.security.status() == SecurityStatus::Locked {
            return Err("error.security.locked".to_string());
        }
        if !self.store_path.exists() {
            return Ok(HashMap::new());
        }
        let blob = std::fs::read_to_string(&self.store_path).map_err(|e| e.to_string())?;
        if blob.trim().is_empty() {
            return Ok(HashMap::new());
        }
        let json = self.security.read_cipher(&blob)?.decrypt(&blob)?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    }

    fn save_all_unlocked(
        &self,
        drafts: &HashMap<String, ConnectionWorkbenchDrafts>,
    ) -> Result<(), String> {
        let json = serde_json::to_string(drafts).map_err(|e| e.to_string())?;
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
    use crate::config::encryption;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tiny-sql-drafts-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_store() -> (PathBuf, Arc<SecurityManager>, WorkbenchDraftStore) {
        let dir = temp_dir();
        let security = Arc::new(SecurityManager::new(dir.clone()).unwrap());
        let store = WorkbenchDraftStore::new(dir.clone(), security.clone());
        (dir, security, store)
    }

    fn tab(id: &str, title: &str, sql_text: &str) -> WorkbenchTabDraft {
        WorkbenchTabDraft {
            id: id.to_string(),
            title: title.to_string(),
            sql_text: sql_text.to_string(),
            file_path: None,
        }
    }

    #[test]
    fn crud_roundtrip_and_clear_work() {
        let (dir, _security, store) = temp_store();
        assert_eq!(store.load_for_connection("c1").unwrap(), None);

        store
            .save_for_connection(
                "c1",
                Some("t2".to_string()),
                vec![
                    tab("t1", "查询 1", "SELECT 1;"),
                    WorkbenchTabDraft {
                        id: "t2".to_string(),
                        title: "报表.sql".to_string(),
                        sql_text: "SELECT * FROM orders;".to_string(),
                        file_path: Some(" /tmp/report.sql ".to_string()),
                    },
                ],
            )
            .unwrap();
        store
            .save_for_connection(
                "c2",
                Some("t3".to_string()),
                vec![tab("t3", "查询 1", "SELECT 2;")],
            )
            .unwrap();

        let loaded = store.load_for_connection("c1").unwrap().unwrap();
        assert_eq!(loaded.connection_id, "c1");
        assert_eq!(loaded.active_tab_id.as_deref(), Some("t2"));
        assert_eq!(loaded.tabs.len(), 2);
        assert_eq!(loaded.tabs[1].file_path.as_deref(), Some("/tmp/report.sql"));

        store.clear_for_connection("c1").unwrap();
        assert_eq!(store.load_for_connection("c1").unwrap(), None);
        assert!(store.load_for_connection("c2").unwrap().is_some());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn enforces_max_tabs_and_max_sql_chars_bounds() {
        let (dir, _security, store) = temp_store();
        let oversized_sql = "a".repeat(MAX_DRAFT_SQL_CHARS + 100);
        let tabs: Vec<WorkbenchTabDraft> = (0..=MAX_DRAFTS_PER_CONNECTION + 5)
            .map(|idx| {
                if idx == 0 {
                    tab("t0", "超长", &oversized_sql)
                } else {
                    tab(&format!("t{idx}"), &format!("查询 {idx}"), "SELECT 1;")
                }
            })
            .collect();

        store
            .save_for_connection("c1", Some("t999".to_string()), tabs)
            .unwrap();

        let loaded = store.load_for_connection("c1").unwrap().unwrap();
        assert_eq!(loaded.tabs.len(), MAX_DRAFTS_PER_CONNECTION);
        assert_eq!(loaded.tabs[0].sql_text.chars().count(), MAX_DRAFT_SQL_CHARS);
        // 超出截断集合或不存在的 activeTabId 会回落为 None
        assert_eq!(loaded.active_tab_id, None);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn drafts_file_contains_no_plaintext_sql() {
        let (dir, _security, store) = temp_store();
        store
            .save_for_connection(
                "c1",
                Some("t1".to_string()),
                vec![tab(
                    "t1",
                    "机密查询标题",
                    "SELECT super_secret_salary FROM payroll;",
                )],
            )
            .unwrap();

        let raw = std::fs::read_to_string(dir.join(WORKBENCH_DRAFTS_FILENAME)).unwrap();
        assert!(!raw.contains("机密查询标题"));
        assert!(!raw.contains("super_secret_salary"));
        assert!(!raw.contains("payroll"));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn locked_store_rejects_load_save_clear_and_survives_v1_v2_roundtrip() {
        let (dir, security, store) = temp_store();
        store
            .save_for_connection(
                "c1",
                Some("t1".to_string()),
                vec![tab("t1", "草稿", "SELECT 42;")],
            )
            .unwrap();

        security.setup_master_password("pw-1").unwrap();
        let migrated = std::fs::read_to_string(dir.join(WORKBENCH_DRAFTS_FILENAME)).unwrap();
        assert!(encryption::is_v2_envelope(&migrated));
        assert!(!migrated.contains("SELECT 42"));

        security.lock();
        assert_eq!(
            store.load_for_connection("c1").unwrap_err(),
            "error.security.locked"
        );
        assert_eq!(
            store
                .save_for_connection("c1", None, vec![tab("t2", "x", "SELECT 1;")])
                .unwrap_err(),
            "error.security.locked"
        );
        assert_eq!(
            store.clear_for_connection("c1").unwrap_err(),
            "error.security.locked"
        );

        security.unlock("pw-1").unwrap();
        let after_unlock = store.load_for_connection("c1").unwrap().unwrap();
        assert_eq!(after_unlock.tabs[0].sql_text, "SELECT 42;");

        security.disable_master_password("pw-1").unwrap();
        let downgraded = std::fs::read_to_string(dir.join(WORKBENCH_DRAFTS_FILENAME)).unwrap();
        assert!(!encryption::is_v2_envelope(&downgraded));
        assert!(!downgraded.contains("SELECT 42"));
        assert_eq!(
            store.load_for_connection("c1").unwrap().unwrap().tabs[0].sql_text,
            "SELECT 42;"
        );

        std::fs::remove_dir_all(&dir).ok();
    }
}
