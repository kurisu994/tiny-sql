//! 配置持久化 —— 加密 store 与连接配置 CRUD
//!
//! - [`encryption`]：AES-256-GCM + master key / Argon2id 主密码 KDF
//! - [`store`]：连接配置整体加密落盘（connections.enc）
//! - [`history`]：SQL 历史整体加密落盘（history.enc，FR-106）
//! - [`ssh_known_hosts`]：SSH 信任库（known_hosts.json，明文，TOFU 用）
//! - [`recent_files`]：最近打开的 SQL 文件列表（recent_files.json，明文，FR-240）
//! - [`snippets`]：SQL 收藏夹整体加密落盘（snippets.enc，R3.1）
//! - [`workbench_drafts`]：查询工作台草稿按连接整体加密落盘（workbench_drafts.enc，R3）

pub mod encryption;
pub mod history;
pub mod recent_files;
pub mod snippets;
pub mod ssh_known_hosts;
pub mod store;
pub mod workbench_drafts;
