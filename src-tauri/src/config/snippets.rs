//! SQL 收藏夹持久化（FR-260 / R3.1）
//!
//! 收藏的 SQL 片段整体加密落盘 `snippets.enc`，加密器与连接配置同一套
//! [`SecurityManager`]（未启用主密码时用 v1 本地 key，启用后用 v2 派生 key）。
//! 锁定状态下收藏夹不可读写，返回 `error.security.locked`。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::security::{SecurityManager, SNIPPETS_FILENAME};

/// 单条加密落盘的 SQL 收藏片段。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SqlSnippet {
    pub id: String,
    pub title: String,
    pub sql: String,
    /// `None` 表示全局通用；`Some(id)` 表示绑定到特定连接。
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub description: String,
    /// ISO 8601 最近更新时间。
    pub updated_at: String,
}

/// SQL 收藏夹存储：加载 / 新增或更新 / 批量写入 / 删除。
pub struct SnippetStore {
    security: Arc<SecurityManager>,
    store_path: PathBuf,
    /// 串行化「读取 → 修改 → 原子落盘」，避免并发请求交错丢数据。
    io_lock: Mutex<()>,
}

impl SnippetStore {
    /// 初始化收藏夹存储实例。
    pub fn new(app_data_dir: PathBuf, security: Arc<SecurityManager>) -> Self {
        Self {
            security,
            store_path: app_data_dir.join(SNIPPETS_FILENAME),
            io_lock: Mutex::new(()),
        }
    }

    /// 读取全部 SQL 收藏片段。文件不存在返回空列表；主密码锁定中返回 `error.security.locked`。
    pub fn load(&self) -> Result<Vec<SqlSnippet>, String> {
        let _guard = self.io_lock.lock().unwrap();
        self.load_unlocked()
    }

    /// 新增或更新一条 SQL 收藏片段（按 `id` 判定）。
    pub fn upsert(&self, snippet: SqlSnippet) -> Result<SqlSnippet, String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut snippets = self.load_unlocked()?;
        if let Some(pos) = snippets.iter().position(|item| item.id == snippet.id) {
            snippets[pos] = snippet.clone();
        } else {
            snippets.push(snippet.clone());
        }
        self.save_unlocked(&snippets)?;
        Ok(snippet)
    }

    /// 批量新增或更新多条 SQL 收藏片段（单次加载 + 原子落盘）。
    pub fn upsert_many(&self, incoming: Vec<SqlSnippet>) -> Result<(), String> {
        if incoming.is_empty() {
            return Ok(());
        }
        let _guard = self.io_lock.lock().unwrap();
        let mut snippets = self.load_unlocked()?;
        for snippet in incoming {
            if let Some(pos) = snippets.iter().position(|item| item.id == snippet.id) {
                snippets[pos] = snippet;
            } else {
                snippets.push(snippet);
            }
        }
        self.save_unlocked(&snippets)
    }

    /// 删除指定 `id` 的 SQL 收藏片段。
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut snippets = self.load_unlocked()?;
        snippets.retain(|item| item.id != id);
        self.save_unlocked(&snippets)
    }

    fn load_unlocked(&self) -> Result<Vec<SqlSnippet>, String> {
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

    fn save_unlocked(&self, snippets: &[SqlSnippet]) -> Result<(), String> {
        let json = serde_json::to_string(snippets).map_err(|e| e.to_string())?;
        let blob = self.security.write_cipher()?.encrypt(&json)?;
        if let Some(parent) = self.store_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // 临时文件 + rename 原子写入，避免异常中断导致密文损坏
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
        let dir = std::env::temp_dir().join(format!("tiny-sql-snippets-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_store() -> (PathBuf, Arc<SecurityManager>, SnippetStore) {
        let dir = temp_dir();
        let security = Arc::new(SecurityManager::new(dir.clone()).unwrap());
        let store = SnippetStore::new(dir.clone(), security.clone());
        (dir, security, store)
    }

    fn sample(id: &str, title: &str, sql: &str, connection_id: Option<&str>) -> SqlSnippet {
        SqlSnippet {
            id: id.to_string(),
            title: title.to_string(),
            sql: sql.to_string(),
            connection_id: connection_id.map(str::to_string),
            description: "查询说明".to_string(),
            updated_at: "2026-12-25T09:00:00Z".to_string(),
        }
    }

    #[test]
    fn crud_roundtrip_works() {
        let (dir, _security, store) = temp_store();
        assert!(store.load().unwrap().is_empty());

        store
            .upsert(sample(
                "s1",
                "订单统计",
                "SELECT * FROM orders WHERE id = :order_id",
                Some("conn-1"),
            ))
            .unwrap();
        store
            .upsert(sample("s2", "全局探活", "SELECT 1", None))
            .unwrap();

        let loaded = store.load().unwrap();
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].title, "订单统计");
        assert_eq!(loaded[0].connection_id.as_deref(), Some("conn-1"));
        assert_eq!(loaded[1].connection_id, None);

        // 更新已有 id
        let mut updated = loaded[0].clone();
        updated.title = "订单统计 v2".to_string();
        updated.sql = "SELECT count(*) FROM orders".to_string();
        store.upsert(updated).unwrap();

        let after_update = store.load().unwrap();
        assert_eq!(after_update.len(), 2);
        assert_eq!(after_update[0].title, "订单统计 v2");
        assert_eq!(after_update[0].sql, "SELECT count(*) FROM orders");

        // 删除
        store.delete("s1").unwrap();
        let after_delete = store.load().unwrap();
        assert_eq!(after_delete.len(), 1);
        assert_eq!(after_delete[0].id, "s2");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn snippets_file_contains_no_plaintext() {
        let (dir, _security, store) = temp_store();
        store
            .upsert(sample(
                "s1",
                "secret-snippet-title",
                "SELECT secret_token FROM top_secret_users",
                None,
            ))
            .unwrap();

        let raw = std::fs::read_to_string(dir.join(SNIPPETS_FILENAME)).unwrap();
        assert!(
            !raw.contains("secret-snippet-title"),
            "收藏标题明文泄露: {raw}"
        );
        assert!(
            !raw.contains("top_secret_users"),
            "收藏 SQL 明文泄露: {raw}"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn locked_store_returns_locked_error_and_v1_to_v2_migration_preserves_snippets() {
        let (dir, security, store) = temp_store();
        store
            .upsert(sample("s1", "迁移测试", "SELECT 42", Some("c1")))
            .unwrap();

        security.setup_master_password("pw-strong").unwrap();
        let migrated_raw = std::fs::read_to_string(dir.join(SNIPPETS_FILENAME)).unwrap();
        assert!(
            encryption::is_v2_envelope(&migrated_raw),
            "启用主密码后 snippets.enc 应迁移为 v2 格式"
        );
        assert!(!migrated_raw.contains("SELECT 42"));

        security.lock();
        assert_eq!(store.load().unwrap_err(), "error.security.locked");
        assert_eq!(
            store
                .upsert(sample("s2", "锁定写入", "SELECT 1", None))
                .unwrap_err(),
            "error.security.locked"
        );
        assert_eq!(store.delete("s1").unwrap_err(), "error.security.locked");

        // 模拟重启后解锁
        let security2 = Arc::new(SecurityManager::new(dir.clone()).unwrap());
        let store2 = SnippetStore::new(dir.clone(), security2.clone());
        assert_eq!(store2.load().unwrap_err(), "error.security.locked");

        security2.unlock("pw-strong").unwrap();
        let loaded = store2.load().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].title, "迁移测试");
        assert_eq!(loaded[0].sql, "SELECT 42");
        assert_eq!(loaded[0].connection_id.as_deref(), Some("c1"));

        // 关闭主密码降级回 v1 后同样保留片段
        security2.disable_master_password("pw-strong").unwrap();
        let downgraded_raw = std::fs::read_to_string(dir.join(SNIPPETS_FILENAME)).unwrap();
        assert!(!encryption::is_v2_envelope(&downgraded_raw));
        let after_disable = store2.load().unwrap();
        assert_eq!(after_disable.len(), 1);
        assert_eq!(after_disable[0].sql, "SELECT 42");

        std::fs::remove_dir_all(&dir).ok();
    }
}
