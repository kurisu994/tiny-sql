# 当前任务（main）

**最后更新**：2026-12-25

## 目标

1. 完成 **Phase 0～2** 全部开发交付（含 `v0.8.0` 之后 `[Unreleased]` 收口清理、Phase 1 效率工作台与 PG 补齐、Phase 2 Data Diff / Quick Chart / BYOK AI 副驾驶），**明确排除 Phase 3**（`ssh-multihop` 独立发布 crates.io 与中英双语 UI）。
2. 全量对齐项目文档（`docs/`、`README*.md`、`CHANGELOG.md`、`memory-bank/active/main.md`），记录待人工 GUI 点检清单，为后续门禁与切版做好准备。

## 验收标准

| 项 | 验收方式 | 状态 |
|---|---|---|
| Phase 0 收口清理 | `autoConnect` 启动自动连接（遇 passphrase/错误中止，已有会话跳过）；高级页 `readTimeout*`/`writeTimeout*`/`compressionEnabled` 置灰标「规划中」 | ⚙️ 代码与单测已完成，待 GUI 实测 |
| Phase 1A SSH 增强 | 设置页「信任主机」搜索/移除指纹（移除后重走 TOFU）；`~/.ssh/config` 单次只读导入（递归 `ProxyJump`）；`SshAuth::Agent` 握手 | ⚙️ 代码与单测已完成，待 GUI 实测 |
| Phase 1B 效率工作台 | 加密 SQL 收藏夹 `snippets.enc`（全局/绑定连接、`:param` 占位符、分享可选打包）；单层连接分组折叠与组内拖拽排序；`⌘K` 全局面板 | ⚙️ 代码与单测已完成，待 GUI 实测 |
| Phase 1C PostgreSQL 补齐 | SSL 模式与 CA/客户端证书路径接入 `PgConnectOptions`；PG 建表 DDL 预览、同库复制表与 SQL Dump 含索引/`PK`/`UNIQUE`/`CHECK`/`FK` | ⚙️ 代码与真库实现已完成，待 GUI 实测 |
| Phase 2 Data Diff（`FR-261c`） | 同方言、显式主键、非不透明列且 ≤ 1 万行表主键级单向对比与勾选单事务 DML 同步（含 PG 类型感知绑定） | ⚙️ 代码与单测已完成，待 GUI 实测 |
| Phase 2 Quick Chart（`FR-264`） | 仅 SQL 结果工具栏「图表 / 表格」切换，自动识别维度列与数值列画折线/柱状/饼图并复制/下载 PNG | ⚙️ 代码与单测已完成，待 GUI 实测 |
| Phase 2 BYOK AI（`FR-265`） | 默认关闭；API Key 加密存 `secrets.enc`；零业务行数据隔离（仅 DDL 摘要+SQL/错误/EXPLAIN），全模式发送前上下文预览，不自动执行 | ⚙️ 代码与单测已完成，待 GUI 实测 |
| 文档与契约对齐 | `docs/{ARCHITECTURE,REQUIREMENTS,PLAN,ROADMAP}.md`、`README*.md`、`CHANGELOG.md` 对齐 69 个 Tauri command 与 Phase 0–2 状态 | ✅ 已完成（69/69 command 核对一致） |

> 记忆银行已于 2026-09-10 迁到四层结构（旧 6 枢纽 → `00-project` / `1X-*` / `active/` / `journal/` / `archive/`），细节见 [[journal/kurisu]] 与 [[README]]。

## 本轮决策

- **Phase 0～2 范围边界**：明确排除 Phase 3（`ssh-multihop` crates.io 发包与双语 UI）；未接入后端驱动的高级选项（`readTimeout*` / `writeTimeout*` / `compressionEnabled`）保留序列化字段兼容旧配置，仅在 UI 置灰并标注「规划中」。
- **安全与数据隔离边界**：
  - SSH 信任主机管理继续严格隔离于自有 `known_hosts.json`，移除指纹后下次连接必重新走 TOFU 确认，不提供绕过开关；`~/.ssh/config` 导入为单次只读解析，绝不写回或监听源文件。
  - SQL 收藏夹落盘至 `snippets.enc`，纳入 `SecurityManager` 的 v1↔v2 主密码迁移/回滚/重置清单。
  - BYOK AI 默认关闭；`secrets.enc` 允许在 v1（`Disabled`）与 v2（`Unlocked`）模式加密存 AI API Key，但 SSH passphrase 仍严格保留 `error.security.master_required` 不变量；`src-tauri/src/ai.rs` 编译期不依赖 `db-driver`，严禁访问任何业务行数据。
- **防大文件膨胀拆分**：`data_diff.rs`、`postgres_ssl.rs`、`agent.rs`、`ssh_config.rs`、`src/lib/api/{ssh,snippets,data-diff,ai}.ts`、`connection-form-{ssh,ssl,advanced}.tsx`、`result-table.tsx`、`quick-chart-panel.tsx`、`ai-inline-bar.tsx`、`data-diff-view.tsx`、`command-palette.tsx` 等均已拆分为独立子模块。

## 活跃文件

### 本轮关键新增 / 修改入口

- `crates/ssh-multihop/src/{lib,agent,ssh_config}.rs`：`SshAuth::Agent`、`AgentUnavailable`、`~/.ssh/config` 只读解析与递归 `ProxyJump`。
- `crates/db-driver/src/{lib,postgres,postgres_ssl,data_diff}.rs`：PG SSL 接线、类型感知 `apply_table_edits`、小表主键级单向 Data Diff 引擎。
- `src-tauri/src/{lib,state,security,ai}.rs` & `src-tauri/src/config/{store,snippets,ssh_known_hosts}.rs`：69 个 command 注册、`snippets.enc`、连接 `group` 字段、AI API Key 存储与 HTTP 客户端。
- `src-tauri/src/commands/{ssh,snippets,share,dump,data_diff,ai,connection}.rs`：信任主机/Config 导入、收藏夹与分享打包、PG 完整 DDL/尾部外键 Dump、Data Diff 与 BYOK AI 命令。
- `src/hooks/use-auto-connect.ts`、`src/stores/{connection,session,snippet,settings}-store.ts`、`src/lib/{connection-groups,command-palette,snippet-params,quick-chart,ai-context,ddl,clone-table}.ts`、`src/lib/api/*.ts`：Phase 0–2 前端状态与纯逻辑模块。
- `src/components/{connection-form-*,connection-sidebar,command-palette,snippet-*,settings-trusted-hosts,settings-ai-tab,ssh-config-import-dialog,data-diff-view,result-table,quick-chart-panel,ai-inline-bar,compare-view,schema-browser,sql-code-editor}.tsx`：Phase 0–2 UI 组件。
- `docs/{ARCHITECTURE,REQUIREMENTS,PLAN,ROADMAP}.md`、`README.md`、`README_EN.md`、`CHANGELOG.md`：全量对齐 Phase 0–2 与 69 个 Tauri command 契约。

## 下一步（按优先级）

1. 运行全仓自动化门禁 `just check` 与真实数据库集成测试 `just test-integration`（验证 MySQL / PostgreSQL 真库回归）。
2. 按 `docs/PLAN.md` 的 Phase 0–2 GUI 手验清单在桌面端逐项点检：
   - Phase 0：`autoConnect` 顺序打开及遇 passphrase/错误中止、高级页三项「规划中」置灰、连接拖拽排序、测试分段延迟、编辑器高度拖拽与光标单句执行（`⌘↩`）。
   - Phase 1：设置页信任主机搜索/移除重弹 TOFU、SSH Config 导入与 `ProxyJump` 填充、`SSH Agent` 握手；收藏夹增删改与 `:param` 填参、分享打包收藏夹、单层分组折叠与组内拖拽、`⌘K` 面板跳转；PG SSL 连接及 DDL/复制表/Dump 索引与约束重建。
   - Phase 2：对比台「数据对比」差异预览与单事务同步（含 >1 万行与无主键表拦截）；结果工具栏「图表」切换与复制 PNG；设置页启用 BYOK AI 后 `⌘I` / 报错诊断 / EXPLAIN 优化上下文预览与仅填回不自动执行。
3. 门禁与 GUI 验收通过后，由用户决定是否执行 `just release v0.9.0` 打 tag 发版。

## 阻塞 / 风险

- **高级设置仅部分生效**：`keepAlive*`、`connectTimeout*` 与 `autoConnect` 已接线生效；`readTimeout*`、`writeTimeout*` 与 `compressionEnabled` 仍未接入驱动，UI 已置灰禁用并标注「规划中」（保留序列化字段向后兼容）。
- **Data Diff 硬边界**：严格限同方言、显式主键、非二进制/不透明列且 ≤ 1 万行表，不做双向冲突合并。
- **PostgreSQL 协议与工具边界**：PG session 客户端截断 / 取消后若连接验证失败报 `session_broken` 需重建；官方备份 / 恢复仍依赖本机 `mysqldump` / `pg_dump` / `sqlite3`。
- **已知历史检查点**：`v0.8.0` 已于 2026-08-29 正式发布；Tauri + workspace 摩擦、SSH 断链三变体归因、Query 错误稳定 i18n key 契约与正式版 updater 全链路均已关闭。

相关：[[00-project]] · [[12-tauri-shell]] · [[20-frontend]]
