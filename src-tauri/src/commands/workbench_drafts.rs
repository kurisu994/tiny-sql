//! 查询工作台草稿命令（R3）
//!
//! 按连接 ID 读取、保存与清理未关闭查询 Tab 的加密草稿。

use serde::Deserialize;
use tauri::State;

use crate::config::workbench_drafts::{ConnectionWorkbenchDrafts, WorkbenchTabDraft};
use crate::state::AppState;

/// 前端传入的工作台草稿保存载荷（camelCase 与 TS `SaveWorkbenchDraftsInput` 对齐）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveWorkbenchDraftsInput {
    pub connection_id: String,
    #[serde(default)]
    pub active_tab_id: Option<String>,
    pub tabs: Vec<WorkbenchTabDraft>,
}

/// 读取指定连接的查询工作台草稿。主密码锁定状态下返回 `error.security.locked`。
#[tauri::command]
pub fn workbench_drafts_load(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<Option<ConnectionWorkbenchDrafts>, String> {
    state.workbench_drafts.load_for_connection(&connection_id)
}

/// 保存指定连接的查询工作台草稿。主密码锁定状态下返回 `error.security.locked`。
#[tauri::command]
pub fn workbench_drafts_save(
    state: State<'_, AppState>,
    input: SaveWorkbenchDraftsInput,
) -> Result<(), String> {
    state.workbench_drafts.save_for_connection(
        &input.connection_id,
        input.active_tab_id,
        input.tabs,
    )
}

/// 清理指定连接的查询工作台草稿。主密码锁定状态下返回 `error.security.locked`。
#[tauri::command]
pub fn workbench_drafts_clear(
    state: State<'_, AppState>,
    connection_id: String,
) -> Result<(), String> {
    state.workbench_drafts.clear_for_connection(&connection_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_input_deserializes_camel_case_payload() {
        let json = serde_json::json!({
            "connectionId": "conn-1",
            "activeTabId": "tab-2",
            "tabs": [
                {
                    "id": "tab-1",
                    "title": "查询 1",
                    "sqlText": "SELECT 1;",
                    "filePath": null
                },
                {
                    "id": "tab-2",
                    "title": "report.sql",
                    "sqlText": "SELECT * FROM orders;",
                    "filePath": "/tmp/report.sql"
                }
            ]
        });

        let parsed: SaveWorkbenchDraftsInput = serde_json::from_value(json).unwrap();
        assert_eq!(parsed.connection_id, "conn-1");
        assert_eq!(parsed.active_tab_id.as_deref(), Some("tab-2"));
        assert_eq!(parsed.tabs.len(), 2);
        assert_eq!(parsed.tabs[1].file_path.as_deref(), Some("/tmp/report.sql"));
    }
}
