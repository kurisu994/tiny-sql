//! tauri command 层 —— 把前端 IPC 调用转给 config / db-driver / ssh-multihop
//!
//! 错误统一返回稳定 i18n key 字符串，前端按 key 翻译（不泄露后端语言）。

pub mod ai;
pub mod backup;
pub mod connection;
pub mod copy;
pub mod data_diff;
pub mod dump;
pub mod export;
pub mod history;
pub mod import;
pub mod privilege;
pub mod query;
pub mod security;
pub mod share;
pub mod snippets;
pub mod sql_file;
pub mod ssh;
pub mod ssh_tofu;
pub mod transaction;
pub mod workbench_drafts;
