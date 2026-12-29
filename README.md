# tiny-sql

> 多级跳板机友好的 MySQL / PostgreSQL / SQLite 桌面客户端 —— 把 SSH 跳板从「雾中一根管子」变成「可观测的路由器」。

[![CI](https://github.com/kurisu994/tiny-sql/actions/workflows/ci.yml/badge.svg)](https://github.com/kurisu994/tiny-sql/actions/workflows/ci.yml)

**状态：当前最新稳定版为 [v0.9.0](https://github.com/kurisu994/tiny-sql/releases/tag/v0.9.0)（含 Apple macOS HIG 全界面重构、双密度外观、命令面板 `⌘K`、FIFO 确认队列、操作目标身份徽章、SSH 信任主机 / `~/.ssh/config` 只读导入 / SSH Agent、加密 SQL 收藏夹、PG SSL 与完整 DDL/Dump、Data Diff、Quick Chart、隐私优先 BYOK AI 副驾驶与启动自动连接等）；当前开发版本为 `v0.10`（已切出 `v0.10.0-rc1` 并同步推进自用体验优化：多行复制、检查器原位编辑、`IN`/`NOT IN` 与原生 `WHERE`、加密查询草稿持久化、SSH `keyboard-interactive` OTP/2FA、语句级读超时、视图 DDL 与触发器查看、AI 模型列表与连通性探测、SQL 脱敏报错诊断、流式 Dump 导入进度与取消、连接 URI 一键解析与连接中取消、对象树/标签栏右键菜单、提交前 DML SQL 预览、ER 虚拟关联与 SVG/PNG 导出、`⌘K` 全局动作与 `⌘/` 快捷键速查）。**

GitHub Actions 为 macOS（Apple Silicon / Intel）、Windows x64、Linux x64 产出安装包与签名更新包；正式版附四平台 `latest.json`。历史与计划见 [CHANGELOG.md](./CHANGELOG.md) 与 [docs/ROADMAP.md](./docs/ROADMAP.md)。

## 为什么又造一个 SQL 客户端

市面上的 SQL 桌面客户端（DBeaver / TablePlus / Navicat / DataGrip）几乎都把 SSH 隧道当「雾中一根管子」处理——**单跳、黑盒，出错不知道哪一跳挂了**。但生产环境里多级跳板机（堡垒机 → 内网堡垒 → 业务跳板 → MySQL）是常态。

tiny-sql 把每一跳都当成 UI 上的一等公民：

- **原生多跳 SSH**，不用手动 `ssh -L` 拼链路、改 `~/.ssh/config`
- **可视化跳板拓扑**，连接失败时高亮断点的那一跳
- **keepalive 感知断开**，隧道任意一跳挂掉 180s 内推送到 UI
- 纯 Rust 异步 SSH（russh），跨平台无需系统 `ssh` / `sshpass`

自用 + 同事可用 + 开源。不收费、无遥测、业务数据仅本地；自动更新只访问 GitHub Release 的正式版清单。

## 当前能力

**连接与 SSH**

- **N 跳 SSH**：支持密码 / 私钥 / SSH Agent / `keyboard-interactive`（OTP / 2FA 多轮挑战，答案仅 `Zeroizing` 内存驻留不落盘）认证；支持 passphrase 会话缓存（启用主密码后可选加密持久化）、TOFU host key 校验与指纹变更硬拒绝；设置页可管理自有 `known_hosts.json`「信任主机」，SSH 页支持从 `~/.ssh/config` 单次只读导入 `ProxyJump` 链路。
- **高效连接体验**：支持连接 URI 一键解析填充（`mysql://` / `postgres://` / `postgresql://` / `sqlite://`）、测试连接分段耗时（隧道 / 握手 / `SELECT 1` / 总计）、连接中主动取消（清理迟到握手防孤儿隧道）、启动自动连接（`autoConnect`）、侧栏单层分组折叠与拖拽排序，以及打开连接后自动选中默认库 / SQLite `main` / PostgreSQL 默认 Schema。
- **可视化三模式拓扑**：本机 → N 跳 → 数据库，支持「自动紧凑 / 始终展开 / 手动紧凑」三模式，展示每跳 `pending / connected / failed / lost` 状态与累计协议 RTT；keepalive 默认 180s 内感知断开，支持手动幂等重连。

**数据库与浏览**

- **三 driver**：MySQL（5.7 / 8.0 / 8.4）、PostgreSQL（15+）、SQLite（本地 `.db` 文件，不经 SSH/SSL，无声明类型列清晰显示为 `ANY`）。PostgreSQL 支持 SSL 模式与 CA / 客户端证书配置，建表 DDL 预览、同库复制表与 SQL Dump 完整包含索引、`PRIMARY KEY`、`UNIQUE`、`CHECK` 与 `FOREIGN KEY`。
- **元数据树与对象查看**：database / schema / table / view / column / index / constraint / trigger 按需展开 + 对象搜索 + 对象树右键菜单（库/Schema、表/视图、按列筛选浏览、改表/索引设计、复制表/名称）；支持查看表级触发器与服务端视图定义 DDL（MySQL `SHOW CREATE VIEW`、PostgreSQL `pg_get_viewdef`、SQLite `sqlite_master.sql`）。
- **服务端数据浏览**：支持多列筛选（含 `IN` / `NOT IN` 逗号/换行多值参数化绑定）、单行原生 `WHERE (...)` 快捷过滤（后端词法状态机校验防注入）、排序、分页与页码直跳，单次结果硬上限 10 万行。

**SQL 编辑器与工作台**

- **CodeMirror 6 三方言编辑**：MySQL / PostgreSQL / SQLite 高亮、schema-aware 补全、启发式 JOIN 候选、多语句拆分执行与格式化；「执行」/ `⌘↩` 默认执行光标所在语句或选区，「全部」顺序执行整段脚本；编辑器高度可拖拽调整并记住。
- **诊断、超时与安全护栏**：写操作首 token 白名单二次确认、应用层只读开关、FIFO 确认弹窗队列（`z-[70]` 最高层级）与操作目标身份徽章；语句级读取超时（`readTimeout`）与网络型独立 control pool 取消（MySQL `KILL QUERY` / PostgreSQL `pg_cancel_backend` / SQLite `progress_handler`）；SQL 引擎报错在保持稳定 i18n key 的同时透传脱敏诊断信息（剔除连接串账密与传输层噪声）。
- **多标签、草稿持久化与历史**：支持可靠事务（独占 session 上 `BEGIN` / `COMMIT` / `ROLLBACK`）、标签双击内联重命名、标签栏右键菜单（重命名/复制/关闭其他/关闭右侧）、底部查询耗时与行数状态栏；未关闭查询草稿按连接加密持久化至 `workbench_drafts.enc` 并与离开守卫协同；SQL 文件打开/保存/最近文件；SQL 历史（最近 100 条加密落盘，写入前自动脱敏密码字面量，支持按连接/失败筛选与一键存为收藏）；加密 SQL 收藏夹（`snippets.enc`，支持 `:param` 命名参数填参执行及随连接加密分享）。
- **快捷检索与 BYOK AI 副驾驶**：`⌘K` 全局命令面板支持连接、表、收藏 SQL 与全局动作直达，`⌘/` 打开快捷键速查弹窗；隐私优先 BYOK AI 副驾驶（默认关闭）支持 OpenAI 兼容接口或本地 Ollama，提供设置页 `/v1/models` 模型拉取与连通性测试，编译期严禁接触业务表行数据，仅发送 DDL 摘要与 SQL / 报错 / EXPLAIN 文本且全模式发送前先预览上下文，返回 SQL 仅填回不自动执行。

**数据工作流与桌面体验**

- **网格与检查器**：结果集与编辑表支持多行选中并通过「复制为 ▾」菜单或快捷键导出 JSON（`⇧⌘J`）/ GFM Markdown（`⇧⌘M`）/ 方言 `INSERT INTO`（`⇧⌘I`）；自由查询结果支持轻量客户端三态列头排序与双击列分隔线自适应列宽；右侧单元格检查器支持外键穿透跳转，编辑模式下支持多行长文本与 JSON 原位编辑、实时校验、一键格式化及「置为 NULL」。
- **安全编辑与 DDL**：仅带显式主键单表可进入编辑模式，dirty 暂存 + 提交前按方言生成 DML SQL 预览 + 单事务原子提交；支持结构查看、DDL 预览、新建表、修改表（含 MySQL 5.7 `CHANGE COLUMN` / 8.0+·PG·SQLite `RENAME COLUMN`）与索引设计。
- **导入导出、对比与 ER 图**：查询结果后端流式导出 CSV / Excel；SQL 结果工具栏支持 Quick Chart（折线 / 柱状 / 饼图）与 PNG 导出；CSV 导入与 SQL dump 流式导出/导入（支持导入进度条 `dump:import-progress` 与中途取消）；官方 `mysqldump` / `pg_dump` / `sqlite3` 备份恢复；加密分享连接；双连接结构对比、可审阅同步 SQL、小表主键级单向 Data Diff（≤ 1 万行）与同方言表数据拷贝（对比台支持显式「快捷打开连接」）；Freeform ER 关系图支持可选命名推断虚拟关联（纯视图层虚线展示）与 SVG / PNG 导出；MySQL 权限管理（PG 角色只读）与 EXPLAIN 计划树。
- **Apple macOS HIG 桌面体验**：浅色 / 深色语义色彩、双密度界面（「紧凑」24px / 「标准」28px）、原生 macOS Overlay 标题栏、全界面零 Emoji 线性图标与双栏设置中心（`⌘,`）。

**安全与分发**

- 连接配置、SQL 历史、SQL 收藏夹、工作台草稿与敏感密钥（`connections.enc` / `history.enc` / `snippets.enc` / `workbench_drafts.enc` / `secrets.enc`）统一由 AES-GCM 加密落盘；可选主密码（Argon2id）加护，锁定时清空内存明文并拒绝所有加密存储读写。
- 跨平台打包 + 正式版自动更新（支持 HTTP / HTTPS / SOCKS 更新代理；RC / beta / alpha 不作为更新源）。
- **Phase 3（暂缓规划）**：① macOS Apple Developer 公证签名与 Windows WebView2 全量真机 QA；② `crates/ssh-multihop` 独立发布至 `crates.io`；③ 中英双语 i18n 字典切换。

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面框架 | Tauri 2.x（`~2.12`） |
| 前端 | Next.js 16 (Turbopack) + React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui + Lucide |
| 后端 | Rust (Edition 2021, MSRV 1.77.2) + Tokio |
| SSH 隧道 | russh 0.54（N 跳，纯 Rust 异步） |
| 数据库 | sqlx 0.8（MySQL + PostgreSQL + SQLite 三 driver，SQLite 静态内建） |

完整变更历史见 [CHANGELOG.md](./CHANGELOG.md)。

## 开发环境准备

### 前置依赖

- [Node.js](https://nodejs.org/) (LTS)
- [pnpm](https://pnpm.io/) 11+
- [Rust](https://rustup.rs/) (MSRV 1.77.2)
- [just](https://github.com/casey/just)（命令运行器）
- Tauri 2 系统依赖（参考 [Tauri 官方文档](https://v2.tauri.app/start/prerequisites/)）

### 安装与开发

```bash
just install      # pnpm install + cargo fetch
just dev          # 启动 Tauri 完整开发环境（前后端热重载）
just dev-web      # 仅启动 Next.js 前端（localhost:3000）
```

### 构建

```bash
just build        # 生产构建（桌面应用，出 .dmg / .app）
just build-web    # 仅构建前端（静态导出到 out/）
```

## 常用命令

| 命令 | 说明 |
|---|---|
| `just dev` | 启动 Tauri 开发模式（前后端热重载） |
| `just dev-web` | 仅启动 Next.js 前端 |
| `just build` | 生产构建桌面应用 |
| `just build-web` | 仅构建前端资源 |
| `just build-debug` | 构建 Debug 版本（含调试符号） |
| `just check` | 提交前一键自检（fmt 检查 + clippy + 测试 + 前端 build，对齐 CI） |
| `just lint` | 完整代码检查（tsc + Clippy） |
| `just lint-rust` | 仅 Rust 检查（Clippy） |
| `just lint-web` | 仅前端类型检查（tsc） |
| `just fmt` | 格式化 Rust 代码 |
| `just fmt-check` | 仅检查格式不修改（CI 用） |
| `just test` | Rust workspace + 前端 Vitest 单元测试 |
| `just test-integration` | integration 测试（连本地 MySQL / PostgreSQL，需 `.env` 设 `TINY_SQL_TEST_MYSQL_URL` 与 `TINY_SQL_TEST_POSTGRES_URL`，见 `.env.example`；SQLite 用临时文件库，已并入 `just test`） |
| `just version <ver>` | 同步更新各配置版本号（如 `just version 0.10.0`） |
| `just release <tag>` | 🚀 一键发布：更新版本号 + Commit + 打 Tag + 推送触发云端构建（如 `just release v0.10.0`） |
| `just clean` | 清理构建产物 |

## 项目结构

```
crates/                     # Rust workspace 成员（与 Tauri 解耦，未来可独立 publish）
├── ssh-multihop/           # N 跳 SSH 隧道（russh，Tauri-free，含 Agent / ssh_config / OTP）
└── db-driver/              # 数据库 driver（对象安全 Driver 契约 + MySQL/PG/SQLite 三实现 + 筛选/对比/错误清洗）

src-tauri/                  # Tauri 壳
├── src/
│   ├── lib.rs              # Tauri 入口 + 全部 77 个 #[tauri::command] 注册
│   ├── commands/           # 按领域拆分的 IPC command 层
│   ├── config/             # AES-GCM 加密 store（连接 / 历史 / 收藏夹 / 草稿 / known_hosts / 最近文件）
│   ├── ai.rs               # BYOK AI 客户端与 /v1/models 探测（与 db-driver 零依赖硬隔离）
│   ├── security.rs         # Argon2id 主密码状态机与 secrets.enc 管理
│   ├── ssh_challenge.rs    # SSH keyboard-interactive OTP/2FA 挑战通道
│   ├── tofu.rs             # SSH TOFU 决策通道
│   └── state.rs            # AppState 活跃连接 / 查询 / 事务注册表
├── capabilities/           # 权限配置
└── tauri.conf.json

src/                        # 前端源码（Next.js App Router）
├── app/                    # layout / page / globals.css（Apple HIG 语义令牌与双密度样式）
├── components/             # 按领域拆分的业务组件（workbench / grid / ddl / er / compare / settings / shell / shared / connection）
├── lib/                    # tauri-api / api/* / ddl / grid-copy / connection-uri / edit-sql-preview / er-* / quick-chart / ai-context 等
├── stores/                 # zustand（connection / security / session / snippet / settings / confirm）
└── hooks/                  # use-auto-connect / use-drag-sort / use-update-checker / use-column-widths

docs/                       # 项目文档
├── REQUIREMENTS.md         # 需求文档
├── PLAN.md                 # 待办与验收计划
├── ARCHITECTURE.md         # 架构设计（含 77 个 command 与事件契约）
├── ROADMAP.md              # 路线图
├── RELEASE_CHECKLIST.md    # 发布检查清单
└── UI_UX_DESIGN_REVIEW.md  # Apple HIG 视觉与交互评审

CHANGELOG.md                # 变更日志
justfile                    # 项目命令入口
```

## 安装

> 从 [v0.9.0 Release](https://github.com/kurisu994/tiny-sql/releases/tag/v0.9.0) 下载当前最新稳定版；如需抢先体验 `v0.10` 新特性，可查看 [v0.10.0-rc1 预发布](https://github.com/kurisu994/tiny-sql/releases/tag/v0.10.0-rc1) 或从源码自行构建。

正式版提供 **macOS（Apple Silicon + Intel）** `.dmg`、**Windows x64** `.exe` 和 **Linux x64** `.AppImage`，并在 GitHub Release 中附带 `latest.json` 与签名更新包。应用内自动更新只跟随 GitHub 的 latest 正式版，`v*-rc*`、beta、alpha 预发布版本需手动下载验证。

### macOS 首次打开

macOS Apple Developer 公证签名当前列入 **Phase 3（暂缓规划）**。安装 `.dmg` 后首次打开时，优先在 Finder 中对 `tiny-sql.app` 右键选择「打开」，再在系统弹窗中确认打开。

如果仍提示**"已损坏，无法打开"**，在终端执行：

```bash
xattr -cr /Applications/tiny-sql.app
```

然后重新打开即可。

## v0.1 验收范围（历史）

以下场景记录了 v0.1 的日常多跳 MySQL 查询回归场景（已随 v0.1 发布完成验收）。

### 必验场景

- 真实 3 跳 SSH + MySQL 连接：连接成功后能列出 database / table。
- TOFU：首次未知 host 弹窗；已信任 host 静默；指纹变更硬拒绝。
- passphrase：私钥首次输入后同一会话内复用，退出应用后重新要求输入。
- 表浏览：点表后展示前 1000 行，滚动不卡顿。
- SQL 执行：覆盖 SELECT / JOIN / 聚合 / 大表无 LIMIT 截断提示。
- SQL 取消：`SELECT SLEEP(60)` 执行中取消，UI 停止等待，`SHOW PROCESSLIST` 中 query 消失。
- 拓扑状态：故意断中间跳后，180s 内对应 hop 变为 `lost`。
- MySQL 5.7：至少一位同事在 5.7 环境完成连接与 SELECT 验证。

试用记录不要写入公开仓库。仓库提供 [dogfooding 日志模板](./docs/dogfooding-log.template.md)，实际记录文件 `docs/dogfooding-log.md` 已被 `.gitignore` 忽略。

## 文档

- [English README](./README_EN.md)
- [贡献指南](./CONTRIBUTING.md)
- [需求文档](./docs/REQUIREMENTS.md)
- [开发计划](./docs/PLAN.md)
- [架构设计](./docs/ARCHITECTURE.md)
- [路线图](./docs/ROADMAP.md)
- [发布检查清单](./docs/RELEASE_CHECKLIST.md)

## License

MIT
