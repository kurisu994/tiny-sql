# 当前任务（main）

**最后更新**：2026-12-26

## 目标

1. 按 `docs/UI_UX_DESIGN_REVIEW.md` 规范，以 6 步渐进式重塑完成 **tiny-sql 全页面 Apple macOS HIG 视觉与交互重构**（零回归交付 + 全仓源码级安全底座修复 + 实机无头浏览器视觉点检 + 文档与记忆银行同步）。
2. 在 Phase 0～2（SSH 增强 / 效率工作台 / PG 补齐 / Data Diff / Quick Chart / BYOK AI）基础上，使界面品质、无障碍对比度、键盘快捷键、多会话隔离与并发防护达到原生 macOS 桌面客户端标准，为 `v0.9.0` 正式切版做好准备。

## 验收标准

| 阶段 | 提交 SHA | 核心范围 | 状态 |
|---|---|---|---|
| Step 1 · 设计底座与安全修复 | `321cd12` | Apple HIG 浅/暗语义令牌（`.dark`-only、WCAG AA 按钮对比度）、双密度令牌、Radix 原语 + `NativeSelect`、共享底座（`OperationTarget` / `ConnectionIdentityBadge` / `shortcut-manager` / `unsaved-changes`）、FIFO `ConfirmDialog`（`z-[70]`）、`BrowseState` 连接/库/Schema 隔离、macOS Overlay 标题栏、SQL 历史密码脱敏（含 PG 转义与美元引号） | ✅ 已合入 `origin/main` |
| Step 3 · 数据网格与 DDL 设计器 | `d9fbc54` | 高密度结果表 / 可编辑表 / 浏览工具栏（`grid/*`，键盘游标焦点同步与失焦安全编辑）、Quick Chart（自包含内联 Hex SVG + 小数精度保留）、表结构与建/改/克隆表/索引/建库设计器（`ddl/*`，修复改表新增主键列误锁与克隆预览竞态） | ✅ 已合入 `origin/main` |
| Step 2 · 应用外壳与设置中心 | `7fee87f` | macOS Overlay 标题栏、可折叠调宽连接侧栏、欢迎台（`shell/*`）、双栏 System Settings 设置中心（`settings/*`，支持 `openSettingsTo` 跳转）、锁屏/TOFU/MITM 弹窗分层、连接表单（`connection/*`，单调测试序号防竞态）、Spotlight `⌘K` 面板、分享/备份/CSV/更新三段式 Sheet 与全入口未保存离开保护 | ✅ 已合入 `origin/main` |
| Step 4 · ER 画布、对比台与权限视图 | `2632bfb` | Freeform ER 关系图画布与悬浮 HUD/关系抽屉（`er/*`）、三模解耦对比工作台（结构对比 / Data Diff / 表数据拷贝，`compare/*`，确认后复校验目标会话/只读/代次与 PG Schema 就绪门禁）、主从权限管理视图（`privilege/*`，建账号预览密码遮蔽、单库禁 `*` 与切账号竞态防护） | ✅ 已合入 `origin/main` |
| Step 5 · 查询工作台与三模式拓扑条 | `5ccc87f` | `schema-browser.tsx` 拆分为 `workbench/*`（统一工具栏、Safari/Xcode 标签条、对象树与搜索、查询区、多结果集、EXPLAIN 树、弹窗宿主）、三模式 SSH 拓扑条与按倍率限界的缩放画布、SQL 编辑器、AI 内联栏、收藏与历史浮层（收藏草稿关闭确认、无原型参数字典防 `:constructor` 碰撞、`⌘S`/`⌥⌘S` 隔离） | ✅ 已合入 `origin/main` |
| Step 6 · 实机视觉 QA、微调与文档同步 | 待合入 | Headless Chrome（`1440×900` 浅/暗、`900×600` 紧凑、设置中心、新建连接、命令面板 @2x）视觉点检、暗色浅底强调蓝对比度微调（`#409CFF`）与空态排版平衡；同步 `CHANGELOG.md`、`memory-bank/20-frontend.md`、`active/main.md`、`journal/kurisu.md` | ✅ 本地验证全绿，待最终审核提交 |

> 历史参考：Phase 0～2 功能开发与 69 个 Tauri command 契约对齐已于 2026-12-25 完成；CI `macos-15` 与 Tauri `~2.12` 锁版修复已于 2026-12-26 完成（`c976555`）。

## 本轮决策与验证指标

- **全仓自动化门禁（`just check`）**：
  - `cargo fmt --all --check`：通过
  - `cargo clippy --workspace --all-targets -- -D warnings`：0 warnings
  - `cargo test --workspace`：221 passed / 0 failed（41 ignored 为需外部 MySQL/PG 的集成测试）
  - `pnpm test`（Vitest）：48/48 测试文件，363/363 用例通过（0 failed）
  - `pnpm build`（Next.js 16.1.6 Turbopack + TypeScript）：静态导出 `out/` 零错误通过
  - 总计默认门禁通过 **584 项**自动化测试（每步均经严格限定 diff 的 Codex 审校并补齐针对性回归单测）。
- **实机无头浏览器视觉点检**：
  - 覆盖 `1440×900` 浅色/暗色、`900×600` 紧凑视口浅色/暗色、设置中心（浅/暗）、新建连接 Sheet（浅/暗）及暗色 `⌘K` 命令面板（全部 `@2x`、`overflowX: false`、零 Emoji、交通灯安全区对齐）。
  - 点检发现并修复：暗色模式下 `bg-primary-subtle` 上使用深按钮底色 `text-primary`（`#006CE0`）导致图标与「深色」选中标签对比度偏低，统一补齐 `dark:text-[#409CFF]`（WCAG AA ≥ 4.5:1）与 `dark:border-primary-accent`，并给连接侧栏空态文案补 `text-balance` 消除「新 / 建」跨行断词。
- **模块化水位**：全仓核心大文件已按业务域拆至 `src/components/{shell,settings,connection,grid,ddl,er,compare,privilege,workbench,shared,ui}/`，单文件职责单一且 `memory-bank/20-frontend.md` 严格控制在 9,000 字符预算内。

## 活跃文件

- `src/app/{globals.css,layout.tsx,page.tsx}`、`public/logo.svg`
- `src/components/{ui,shared,shell,settings,connection,grid,ddl,er,compare,privilege,workbench}/*`
- `src/stores/{confirm,settings,session}-store.ts`、`src-tauri/{tauri.conf.json,capabilities/default.json,src/config/history.rs}`
- `CHANGELOG.md`、`memory-bank/{20-frontend.md,active/main.md,journal/kurisu.md}`

## 下一步（按优先级）

1. 完成 Step 6 最终代码审核、提交并推送至 `origin/main`（确保工作区与远端零未提交、零未推送差异）。
2. 在真实桌面端 Tauri 窗口中按 `docs/PLAN.md` 抽检关键交互（macOS Overlay 交通灯拖拽、真库 MySQL/PG `just test-integration`、ER 画布/对比台/权限视图/BYOK AI 与多跳 SSH 拓扑三模式切换）。
3. 桌面端手验通过后，由用户决定是否执行 `just release v0.9.0` 正式发版。

## 阻塞 / 风险

- **无阻塞**：所有 6 步 Apple HIG 重构代码、视觉点检微调与文档同步均已在本地通过 `just check`。
- **既有产品边界（非缺陷）**：连接表单高级页 `readTimeout*`/`writeTimeout*`/`compressionEnabled` 仍为「规划中」置灰态；Data Diff 严格限同方言、显式主键、非二进制列且 ≤ 1 万行表；官方备份/恢复依赖本机 `mysqldump` / `pg_dump` / `sqlite3`；Phase 3（`ssh-multihop` 独立发包 crates.io 与双语 UI）未纳入本轮范围。

相关：[[00-project]] · [[12-tauri-shell]] · [[20-frontend]]
