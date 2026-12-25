//! SQL 收藏夹命令（R3.1）
//!
//! 提供收藏 SQL 片段的加密列表、校验后新增/更新与删除能力。

use serde::Deserialize;
use tauri::State;
use uuid::Uuid;

use crate::config::snippets::{SnippetStore, SqlSnippet};
use crate::state::AppState;

/// 前端传入的 SQL 收藏夹编辑载荷。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    pub sql: String,
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub description: String,
}

fn upsert_with_store(store: &SnippetStore, input: SnippetInput) -> Result<SqlSnippet, String> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("error.snippet.empty_title".to_string());
    }
    if input.sql.trim().is_empty() {
        return Err("error.snippet.empty_sql".to_string());
    }
    let id = input
        .id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let connection_id = input
        .connection_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let snippet = SqlSnippet {
        id,
        title,
        sql: input.sql,
        connection_id,
        description: input.description.trim().to_string(),
        updated_at: chrono::Utc::now().to_rfc3339(),
    };
    store.upsert(snippet)
}

/// 列出全部 SQL 收藏片段（按最近更新时间倒序）。
#[tauri::command]
pub fn snippet_list(state: State<'_, AppState>) -> Result<Vec<SqlSnippet>, String> {
    let mut snippets = state.snippets.load()?;
    snippets.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(snippets)
}

/// 新增或更新一条 SQL 收藏片段。空标题返回 `error.snippet.empty_title`，空 SQL 返回 `error.snippet.empty_sql`。
#[tauri::command]
pub fn snippet_upsert(
    state: State<'_, AppState>,
    input: SnippetInput,
) -> Result<SqlSnippet, String> {
    upsert_with_store(&state.snippets, input)
}

/// 删除指定 id 的 SQL 收藏片段。
#[tauri::command]
pub fn snippet_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.snippets.delete(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::SecurityManager;
    use std::path::PathBuf;
    use std::sync::Arc;

    fn temp_store() -> (PathBuf, SnippetStore) {
        let dir = std::env::temp_dir().join(format!("tiny-sql-cmd-snip-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let security = Arc::new(SecurityManager::new(dir.clone()).unwrap());
        let store = SnippetStore::new(dir.clone(), security);
        (dir, store)
    }

    #[test]
    fn rejects_empty_title_and_empty_sql() {
        let (dir, store) = temp_store();
        let empty_title = upsert_with_store(
            &store,
            SnippetInput {
                id: None,
                title: "   ".to_string(),
                sql: "SELECT 1".to_string(),
                connection_id: None,
                description: String::new(),
            },
        )
        .unwrap_err();
        assert_eq!(empty_title, "error.snippet.empty_title");

        let empty_sql = upsert_with_store(
            &store,
            SnippetInput {
                id: None,
                title: "测试".to_string(),
                sql: " \n\t ".to_string(),
                connection_id: None,
                description: String::new(),
            },
        )
        .unwrap_err();
        assert_eq!(empty_sql, "error.snippet.empty_sql");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn upsert_generates_id_and_updates_existing() {
        let (dir, store) = temp_store();
        let created = upsert_with_store(
            &store,
            SnippetInput {
                id: None,
                title: " 查询用户 ".to_string(),
                sql: "SELECT * FROM users WHERE id = :user_id".to_string(),
                connection_id: Some("  ".to_string()),
                description: " 按主键查 ".to_string(),
            },
        )
        .unwrap();
        assert!(!created.id.is_empty());
        assert_eq!(created.title, "查询用户");
        assert_eq!(created.connection_id, None);
        assert_eq!(created.description, "按主键查");

        let updated = upsert_with_store(
            &store,
            SnippetInput {
                id: Some(created.id.clone()),
                title: "查询用户 v2".to_string(),
                sql: "SELECT id, name FROM users".to_string(),
                connection_id: Some("conn-1".to_string()),
                description: String::new(),
            },
        )
        .unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.connection_id.as_deref(), Some("conn-1"));
        assert_eq!(store.load().unwrap().len(), 1);

        std::fs::remove_dir_all(&dir).ok();
    }
}
