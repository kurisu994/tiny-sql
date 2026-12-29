---
title: tiny-sql 路线图
version: 0.10.0-rc1
status: pre-release
last_updated: 2026-12-29
---

# tiny-sql 路线图

> 配套文档：[REQUIREMENTS.md](./REQUIREMENTS.md) · [PLAN.md](./PLAN.md) · [ARCHITECTURE.md](./ARCHITECTURE.md)

## 路线总览

```
v0.1  ✅ 已发布（2026-08-18）── MySQL + 3 跳 SSH + 拓扑图 + macOS/Windows/Linux 打包 + 自动更新
   │
   ▼
v0.2  ✅ 已发布（2026-08-20）── PG driver + passphrase 加密 + TLS 验收/UX + Schema-aware 智能联想
   │
   ▼
v0.3  ✅ 已发布（2026-08-22）── 查询工作台 + 元数据检索 + 服务端筛选分页 + 可靠事务
   │
   ▼
v0.4–v0.7  ✅ 已打进 v0.7.0（2026-08-24）── 表格编辑 / 结构变更 / 官方备份 / 对比拷贝 / 权限 / EXPLAIN
   │
   ▼
v0.8  ✅ 已发布（2026-08-29）── 连接只读 + 环境色 + 复制新表 / 单元格与 FK / RENAME / EXPLAIN 提示 + SQLite driver + 应用设置弹窗 + ER 画布
   │
   ▼
v0.9  ✅ 已发布（2026-12-29）── Phase 0~2（autoConnect / SSH 信任主机·Config导入·Agent / 收藏夹·分组·⌘K / PG SSL·DDL / Data Diff / Quick Chart / BYOK AI）+ Apple macOS HIG 全界面重构与安全交互加固
   │
   ▼
v0.10 🚧 v0.10.0-rc1 已切出，自用体验优化落地中 ── 多行复制 / 检查器原位编辑 / IN·原生 WHERE / 加密草稿持久化 / SSH OTP·2FA 与读超时 / 视图 DDL 与触发器 / AI 模型探测 + SQL 脱敏报错诊断 / SQLite ANY / 流式 Dump 导入进度与取消 / URI 解析与取消连接 / 右键菜单 / DML 预览 / ER 虚拟关联与导出 / ⌘K 动作与 ⌘/ 速查
   │
   ▼
Phase 3（暂缓规划）── ① macOS 公证签名与 Windows WebView2 全量真机 QA；② crates/ssh-multihop 发布 crates.io；③ 中英双语 i18n 字典切换
```

时间预估按"作者业余时间 12-13 小时/周"计算。

---

## v0.1 — 已发布（2026-08-18）

详见 [REQUIREMENTS.md 3.1](./REQUIREMENTS.md#31-v01-范围5-6-周--60-75-小时) 与 [PLAN.md](./PLAN.md)。

核心卖点：

- 多级 SSH 跳板可视化拓扑（FR-015）
- 每跳错误归因（FR-013；TunnelLost/ChannelDropped/AcceptLoopDied 三个 mid-session 变体均有独立运行检测路径与去重上报，v0.2 已收口）
- 180s 内感知隧道断开（FR-014，keepalive 60s + 连续 3 次失败阈值）
- MySQL 5.7 + 8.0 浏览 / SQL 执行 / 取消 / 只读保护
- macOS / Windows / Linux x64 打包 / zh-CN only / 无 Apple Developer 代码签名
- 正式版自动更新（Tauri updater 签名包；RC 不作为更新源）

`v0.1.0` 已于 2026-08-18 正式发布。Release workflow 四个平台构建全部成功，GitHub Release 已包含 macOS arm64/x64、Windows x64、Linux x64 安装包、签名更新包与四平台 `latest.json`；从 v0.0.3 发现、下载、安装并重启到 v0.1.0 的应用内更新闭环也已实测。少量已知能力缺口作为并行待办继续跟踪，不影响已发布版本事实。

---

## v0.2 — 已发布（2026-08-20）

详细任务历史见 [progress.md](../memory-bank/archive/2026-08/progress.md)。

**发布事实**：`v0.2.0` 已于 2026-08-20 正式发布。Week 1-6 全部功能（下表）+ V2-T7.4 决策 + 文档收口完成；`just check` 全绿，双 driver integration 全过，全平台构建与应用内升级闭环验收通过。

### 功能

| ID | 功能 | 优先级 | 状态 |
|---|---|---|---|
| **FR-100** | PostgreSQL driver | P0 | ✅ 已完成（含 V2-T3.4 真实 Tauri 验收） |
| **FR-102** | 加密 passphrase 存储（用户主密码 Argon2id 派生 key） | P0 | ✅ 已完成（支持迁移回滚与锁定） |
| **FR-103** | MySQL TLS 证书选择与错误诊断（模式/证书选择器/错误分类已接线） | P1 | ✅ 已完成（含 V2-T4.3 真实 TLS 正反例验收） |
| **FR-104** | Schema-aware 智能联想（双方言补全 + 启发式 JOIN + ON） | P1 | ✅ 已完成（Week 5） |
| **FR-105** | 每跳累计 SSH 协议 RTT/超时显示 | P1 | ✅ 已完成（含真实多跳链路验收） |
| **FR-110** | 隧道断开后的幂等「重连」按钮 | P1 | ✅ 已完成（含真实断链验收） |
| **FR-111** | 结果表格列宽拖拽调整（localStorage 持久化 + 恢复默认） | P2 | ✅ 已完成（Week 6） |
| **FR-112** | schema 树列清单展示（按需展开 + 完整元信息） | P1 | ✅ 已完成（Week 5） |
| **FR-106** | SQL 历史（最近 100 条加密落盘 + 回填 + 清空） | P1 | ✅ 已完成（Week 6） |
| **FR-107** | 导出 CSV / Excel（后端流式写文件 + 区分 NULL/空串） | P2 | ✅ 已完成（Week 6） |
| **FR-108** | 大表 LRU schema cache（128 项、5 分钟 TTL 分区隔离） | P2 | ✅ 已完成（Week 5） |
| **FR-109** | 多 tab 同时执行（独立 SQL/结果/query_id/取消/dirty） | P2 | ✅ 已完成（Week 6） |

合计 P0+P1 约 5-6 周；含 P2 约 7 周。

### 工程

- **Driver 契约**：V2-T1.1 已从 `MySqlDriver` 真实调用面提取对象安全的最小契约，v0.2 内已新增 `PostgresDriver` 双实现并按反馈收窄（NFR-042）
- `AppState` 的活跃连接注册表从具体 `MySqlDriver` 扩展到可容纳多 driver；隧道生命周期仍留在 `src-tauri::OpenConnection` 组合层
- keepalive 间隔 + 失败阈值可配置，FR-014 的 60s / 连续 3 次（180s）改为默认值
- Apple Developer 代码签名 / notarization 列入后续 Phase 3（暂缓规划）

### v0.2 决策落地项（V2-T7.4）

- **KILL QUERY 四状态与 SSH 统一状态机**：V2-T7.4 决定**保留现有公共契约**，不引入额外公共状态。取消令牌 + session_id/query_id 双守卫已覆盖串线与并发场景，自动化门禁全绿；新增公共状态会扩大 IPC 契约面而无实际用户反馈依据。若真实 dogfooding 出现取消状态误报则触发重审。

### 文档（已完成）

- ✅ `README_EN.md`（英文版 README）
- ✅ `CONTRIBUTING.md`（贡献指南）
- ✅ `docs/ARCHITECTURE.md` 补多 driver 与双时代加密格式章节

---

## v0.3+ — 后续迭代版本

> 从 Navicat 日常替代能力清单中，先剔除 v0.2 已规划的 SQL 历史（FR-106）、CSV/Excel 导出（FR-107）、column 树（FR-112）和多查询 tab（FR-109）。以下只登记剩余能力，避免同一功能跨版本重复承诺。

### v0.3 — 查询与浏览效率（已发布，2026-08-22）

详细任务历史见 [progress.md](../memory-bank/archive/2026-08/progress.md)。

**发布事实**：`v0.3.0` 已于 2026-08-22 正式发布（发布提交 `0825da5`，四平台资产与 `latest.json` 上线），交付五项 FR（FR-240 ~ FR-244）。

| ID | 功能 | 优先级 | 状态 | 范围边界 |
|---|---|---|---|---|
| FR-240 | 保存 / 打开 SQL 文件与最近文件 | P1 | ✅ 已完成 | SQL 历史仍由 v0.2 FR-106 负责 |
| FR-241 | index / constraint 元数据树与数据库对象搜索 | P1 | ✅ 已完成 | column 树仍由 v0.2 FR-112 负责 |
| FR-242 | 表数据服务端筛选、排序和分页 | P0 | ✅ 已完成 | 避免先拉全表再在前端处理 |
| FR-243 | 多结果 tab 与 SQL 格式化 | P1 | ✅ 已完成 | 多查询 tab 仍由 v0.2 FR-109 负责；同一次执行可保留多个结果 |
| FR-244 | 连接绑定的独占 session 与可靠事务 | P0 | ✅ 已完成 | `BEGIN / COMMIT / ROLLBACK` 必须固定在同一物理连接；是 v0.4 安全编辑的前置能力 |

### v0.4 — 安全数据维护与对象管理（已随 v0.7.0 发布）

详细任务历史见 [progress.md v0.4 归档](../memory-bank/archive/2026-08/progress.md#v04-已交付周计划归档)。

| ID | 功能 | 优先级 | 范围边界 |
|---|---|---|---|
| FR-250 | 仅带主键单表的安全表格编辑 | P0 | 支持新增 / 修改 / 删除、dirty state、提交 / 放弃；不允许 JOIN / 聚合结果直接写回 |
| FR-251 | 结构查看、DDL 预览与新建表 | P1 | 结构查看（列 / 索引 / 约束）、建表 DDL 预览与新建表表单 |
| FR-252 | CSV 导入与 SQL dump 导入 / 导出 | P1 | CSV 导入和完整 SQL dump 流式读写工作流 |

### v0.5 — 结构变更、官方备份与连接协作（已随 v0.7.0 发布）

详细任务历史见 [progress.md v0.5 归档](../memory-bank/archive/2026-08/progress.md#v05-已交付周计划归档)。

| ID | 功能 | 优先级 | 范围边界 |
|---|---|---|---|
| FR-253 | 修改表、索引 / 约束设计器与 View 结构 | P0 | 列级 ALTER + 索引增删先预览 SQL 再执行 |
| FR-260 | 官方工具备份与恢复 | P1 | 编排 `mysqldump` / `mysql`、`pg_dump` / `pg_restore`、`sqlite3`；经现有隧道本地端口 |
| FR-221 | 加密分享连接配置 | P1 | 独立口令信封；不导出 `master.key`；默认不打包私钥；导入新 id 且不带 `known_hosts` |

### v0.6 — 结构对比、可审阅同步与关系图（已随 v0.7.0 发布）

详细任务历史见 [progress.md v0.6 归档](../memory-bank/archive/2026-08/progress.md#v06-已交付周计划归档)。

| ID | 功能 | 优先级 | 范围边界 |
|---|---|---|---|
| FR-220 | 双连接结构 diff | P0 | 两条已打开连接的库/表/列/索引/约束；跨 driver 只展示不生成脚本 |
| FR-261 | 结构同步脚本 | P1 | 由 diff 生成可审阅 SQL，确认后才执行 |
| FR-263 | 只读 ER | P1 | 现有 FK 元数据构图；不做正向工程 |

### v0.7 — 表数据搬迁、库内权限与执行计划（已发布，2026-08-24）

详细任务历史见 [progress.md v0.7 归档](../memory-bank/archive/2026-08/progress.md#v07-已交付周计划归档)。

| ID | 功能 | 优先级 | 范围边界 |
|---|---|---|---|
| FR-266 | 双连接表级数据拷贝 | P0 | 同方言、已打开连接；分页读 + `bulk_insert`；清空目标须手输表名 |
| FR-262 | MySQL 用户与权限 | P1 | 只管理数据库权限；密码哈希不进前端；PG 角色只读 |
| FR-222 | EXPLAIN 可读化 | P1 | 查询 tab 解释计划；ANALYZE 单独确认；不做监控采集 |

### v0.8 — 防连错、SQLite 与 ER 画布（已发布，2026-08-29）

详细任务历史见 [progress.md v0.8 归档](../memory-bank/archive/2026-08/progress.md#v08-已交付周计划归档)。

**发布事实**：`v0.8.0` 已于 2026-08-29 正式发布（提交 `12d3aae`，四平台正式包与 `latest.json` 上线），包含六项 FR、SQLite driver、应用设置弹窗（`⌘,`）与 ER 画布重做（`db_schema_overview` 整库拉取）。

| ID | 功能 | 优先级 | 范围边界 |
|---|---|---|---|
| FR-270 | 连接只读开关 | P0 | 应用层拒绝写；不替代 DB 账号权限 |
| FR-271 | 连接环境色 / 标签 | P1 | prod/staging/dev 展示；不按环境自动只读 |
| FR-272 | 同库复制为新表 | P1 | 预览建表 SQL；可选灌数；手输新表名 |
| FR-273 | 单元格检查器 + 外键跳转 | P1 | v0.8 只读检查器与同库 FK 跳转（v0.10 升级支持编辑态原位写回） |
| FR-274 | RENAME COLUMN 预览 | P1 | MySQL 8.0+ / PG / SQLite `RENAME COLUMN`，MySQL 5.7 `CHANGE COLUMN`；仍不换主键 |
| FR-275 | EXPLAIN 读后提示 | P1 | 标注全表扫描 / filesort / Seq Scan（忽略 `SCAN CONSTANT`）；不做监控采集 |

### v0.9 — 效率工作台、PG 补齐、安全 AI 与 Apple HIG 重构（已发布，2026-12-29）

**发布事实**：`v0.9.0` 已于 2026-12-29 正式发布（tag `v0.9.0`，提交 `dff7b38`），交付 Phase 0~2 全部功能、连接拖拽排序 / 光标单句执行 `⌘↩` / 编辑器高度拖拽 / 测试连接分段延迟，以及全页面 **Apple macOS HIG 视觉与交互重构**（详见 [UI_UX_DESIGN_REVIEW.md](./UI_UX_DESIGN_REVIEW.md)）。

| ID / 模块 | 功能 | 优先级 | 状态 | 范围边界 |
|---|---|---|---|---|
| Phase 0 | `autoConnect` 接线、拖拽排序、单句执行 `⌘↩` 与高级表单整理 | P0 | ✅ 已发布 | 遇 passphrase 或错误立即中止自动连接；`readTimeout*` 已于 v0.10 解锁，`writeTimeout*` / `compressionEnabled` 仍标注「规划中」 |
| R2.1 | SSH 信任主机管理 | P1 | ✅ 已发布 | 设置页检索与移除自有 `known_hosts.json` 指纹；移除后下次连接强制重走 TOFU |
| R2.2 | `~/.ssh/config` 只读导入 | P1 | ✅ 已发布 | 单次只读解析 `Host` 与递归 `ProxyJump`；严禁写回或监听配置文件 |
| R2.3 | `SshAuth::Agent` 认证 | P1 | ✅ 已发布 | Unix `SSH_AUTH_SOCK` / Windows named pipe & Pageant 签名握手 |
| R3.1 | 加密 SQL 收藏夹（`snippets.enc`） | P1 | ✅ 已发布 | 全局或绑定连接、`:param` 占位符填参执行、加密分享可选打包 |
| R3.2 | 连接单层分组折叠与 `⌘K` 面板 | P1 | ✅ 已发布 | 单层分组 + 组内拖拽排序；`⌘K` 匹配连接/表/收藏夹 |
| R3.3 | PostgreSQL SSL 与完整 DDL/Dump | P0 | ✅ 已发布 | 接入 `PgConnectOptions` SSL 与证书路径；DDL/复制表/Dump 纳入索引、PK/UNIQUE/CHECK/FK |
| **FR-261c** | 小表主键级单向 Data Diff | P1 | ✅ 已发布 | 同方言、显式主键、非二进制列且 ≤ 1 万行；单事务参数化同步，不支持双向冲突合并 |
| **FR-264** | 查询结果 Quick Chart | P2 | ✅ 已发布 | SQL 结果工具栏切图（折线/柱状/饼图）与 PNG 导出，不做持久化 Dashboard |
| **FR-265** | 隐私优先 BYOK AI 副驾驶 | P2 | ✅ 已发布 | 默认关闭；API Key 存 `secrets.enc`；零业务行数据访问，全模式发送前预览上下文，不自动执行 SQL |
| **HIG 重构** | Apple HIG 设计系统、双密度外观与安全交互底座 | P0 | ✅ 已发布 | 双密度（紧凑 24px / 标准 28px）、Overlay 标题栏、三模式拓扑条、FIFO 确认队列（`z-[70]`）、操作目标身份徽章、SQL 历史密码字面量脱敏、全界面零 Emoji |

### v0.10 — 网格编辑增强、SSH OTP/2FA、草稿持久化与自用体验优化（进行中：`v0.10.0-rc1` + 本轮优化）

**当前进度**：`v0.10.0-rc1` 已于 2026-12-29 切出（提交 `24f91f4`，含多行复制、检查器原位编辑、`IN`/`NOT IN` 与原生 `WHERE`、工作台草稿加密持久化、SSH `keyboard-interactive` OTP/2FA 与语句级读超时、视图 DDL 与触发器查看、设置页 AI `/v1/models` 探测与连通性测试）；当前正在同步落地本轮自用体验优化切片，合入验收通过后择机发布 `v0.10.0`。

| 模块 | 功能 | 优先级 | 状态 | 范围边界 |
|---|---|---|---|---|
| **v0.10-R1** | 网格多行复制（JSON / Markdown / 方言 INSERT） | P0 | ✅ 已落地（rc1） | 支持单击/修饰键多选/全选，`⇧⌘J` / `⇧⌘M` / `⇧⌘I` 与「复制为 ▾」菜单，严格区分 NULL 与空串 |
| **v0.10-R2** | `CellInspector` 多行与 JSON 原位编辑 | P0 | ✅ 已落地（rc1） | 编辑态支持实时 JSON 校验、一键格式化与「置为 NULL」，回写 dirty 暂存区；只读/主键/删除行锁定只读 |
| **v0.10-R3** | Browse `IN`/`NOT IN` 与单行原生 `WHERE` 过滤 | P0 | ✅ 已落地（rc1） | 参数化 `IN`/`NOT IN`（上限 1000 值）+ 词法状态机校验原生 `WHERE (...)` |
| **v0.10-R4** | 标签双击重命名与 `workbench_drafts.enc` 草稿加密持久化 | P0 | ✅ 已落地（rc1） | 按连接加密落盘（≤ 50 Tab、单草稿 256 Ki 字符），绝不写 `localStorage`，锁定时清内存并拒读写 |
| **v0.10-R5** | SSH `keyboard-interactive`（OTP/2FA）与语句级 `readTimeout` | P0 | ✅ 已落地（rc1） | 多轮交互挑战（120s 超时、`Zeroizing` 零落盘）+ 只读查询/浏览/导出语句级读超时与原生取消 |
| **v0.10-R6** | 视图定义 DDL 与表级触发器查看 | P1 | ✅ 已落地（rc1） | 对象树与结构页支持 `db_list_triggers` 与 `db_get_view_definition`（三方言） |
| **v0.10-R7** | 设置页 AI `/v1/models` 探测与连通性测试 | P1 | ✅ 已落地（rc1） | 15s 探测延迟与模型匹配状态，主密码锁定态立即拒绝，延续零行数据硬隔离 |
| **v0.10-UX1** | SQL 引擎报错脱敏诊断 `detail` 与 SQLite `ANY` | P0 | 🚧 本轮落地 | 保留稳定 i18n `key`，透传脱敏 SQL 引擎诊断（≤ 320 字符，脱敏凭据/屏蔽传输层噪声）；SQLite 空声明类型回退 `"ANY"` |
| **v0.10-UX2** | SQL Dump 流式导入进度（`dump:import-progress`）与取消 | P1 | 🚧 本轮落地 | 导入按语句数/chunk 上报实时字节与条数进度，复用 `db_query_cancel` 随时取消 |
| **v0.10-UX3** | 连接 URI 一键解析、连接中取消、自动选库与草稿守卫协同 | P0 | 🚧 本轮落地 | 粘贴 URI 自动填表；`cancelConnect` 清理迟到握手防孤儿隧道；打开连接自动选默认库/Schema；自由查询草稿自动落盘不误弹丢弃警告 |
| **v0.10-UX4** | 对象树与标签栏右键菜单、耗时状态栏与历史面板增强 | P1 | 🚧 本轮落地 | 对象树三类节点右键菜单、标签复制/批量关闭、24px 耗时/行数状态栏、历史按连接/失败筛选与一键存为收藏 |
| **v0.10-UX5** | 提交前 DML SQL 预览、页码直跳、客户端排序与列宽自适应 | P1 | 🚧 本轮落地 | 表格提交前展示按方言转义的 DML 预览（≤ 50 条截断）；分页页码直跳、只读双击提示、自由查询三态列头排序与双击列分隔线自适应宽 |
| **v0.10-UX6** | ER 命名推断虚拟关联、SVG/PNG 导出与对比台快捷直连 | P1 | 🚧 本轮落地 | 纯视图层虚线虚拟关联（默认关闭，绝不伪造物理 FK）+ SVG/2x PNG 导出；对比台显式「快捷打开连接」按钮（绝不隐式 open） |
| **v0.10-UX7** | `⌘K` 全局动作扩展与 `⌘/` 快捷键速查弹窗 | P1 | 🚧 本轮落地 | 命令面板新增全局动作（新建连接/查询、切换主题/密度/视图、设置、快捷键），新增 `⌘/` 速查弹窗（遵守模态与锁屏守卫） |

---

## Phase 3（暂缓规划）

以下三项明确归入 **Phase 3（暂缓规划）**，不在当前 v0.10 自用优化周期内实施，后续按实际需求与资源排期再启动：

| 序号 | 暂缓项 | 关联 ID | 说明与前置条件 |
|---|---|---|---|
| **①** | **macOS Apple Developer 公证签名与 Windows WebView2 全量真机 QA** | FR-200 / FR-040 | 需 Apple Developer 证书与公证流水线（降低首次打开 `xattr` 摩擦）及 Windows 真机 WebView2 回归 |
| **②** | **`crates/ssh-multihop` 独立发布至 `crates.io`** | FR-210 | crate 本身已保持 Tauri-free 独立边界；正式 publish 需补齐对外 rustdoc、examples、稳定 semver 策略与独立 CHANGELOG |
| **③** | **中英双语 i18n 字典切换** | FR-230 | 后端继续保持稳定 i18n key 契约；前端当前固定 zh-CN UI + `README_EN.md`，完整运行时字典切换与语言选择器暂缓 |

### 其余跨版本远期评估项

| ID | 类别 | 功能 | 优先级 | 备注 |
|---|---|---|---|---|
| FR-201 | 平台扩展 | Linux 安装体验打磨 | P1 | 已提供 Linux x64 AppImage；后续补发行版验证与更多包格式 |
| FR-202 | 平台扩展 | ARM Linux（树莓派等） | P2 | 看社区呼声 |
| FR-211 | crate 独立化 | `db-driver` 独立 publish | P2 | 已具 MySQL / PG / SQLite 三实现，视生态需求评估 |
| FR-223 | 高级功能 | 慢查询监控 | P2 | 非核心定位，低优先级 |
| FR-224 | 协同 | 协同编辑同一连接 | P3 | 需服务端支持，可能永不做 |
| FR-231 | 国际化 | 繁体中文 / 日文 | P2 | 依赖 Phase 3 i18n 字典切换与社区贡献 |

---

## 不做的事（明确边界）

以下功能仍不进入路线图，避免用户和贡献者反复提问：

### 数据库

- **Oracle / SQL Server / MongoDB**：小众或商业绑定，背景调研 + license 评估成本高，副业项目不背书
- **Redis / Kafka 等非关系型**：作者已有 redis-desktop-client，不重叠

### UI 功能

- **JOIN / 聚合结果直接写回**：安全编辑只允许能用显式主键唯一定位的单表结果；复杂结果继续通过 SQL 显式修改
- **无 SQL 预览的拖拽式 DDL 执行**：对象设计必须先生成并展示 SQL，再由用户确认执行

### 团队与协同

- **多人协同编辑同一 SQL**（实时光标）：tiny-sql 是单机工具
- **服务端账号**（账号系统 / 云同步连接配置）：开源信任的前提是仅本地
- **审计日志服务**：企业场景，不背书
- **tiny-sql 自身的应用角色 / 权限系统**：数据库侧 MySQL 用户与权限管理已交付（FR-262），但应用本身仍无服务端账号和 RBAC

### 监控与运维

- **数据库性能监控仪表盘**：DBA 工具范畴
- **告警与通知**：同上

### 平台

- **iOS / Android**：手机敲 SQL 反人类
- **Web 版**：SSH 多跳 + 客户端加密在浏览器里做不到（或做了很糟糕）

---

## 路线决策原则

每个 feature 进路线图前，必须能回答以下 3 个问题：

1. **作者自己会用吗？**（dogfooding 优先）
2. **这个 feature 与"把跳板机从雾中一根管子变成可观测路由器"叙事一致吗？**
3. **比同等工量的替代方案（如改一个 P0 bug）值吗？**

3 个全是 yes 才进路线图。

---

## 反馈通道

- GitHub Issues：bug / feature request
- GitHub Discussions：开放讨论与优先级确认
- V2EX / 掘金 帖子下评论

24h 内首次回应是承诺。
