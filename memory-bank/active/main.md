# 当前任务（main）

**最后更新**：2026-12-29

## 目标

1. 在 `v0.9.0` 正式发版（`dff7b38`，含 Phase 0～2 与全页面 Apple macOS HIG 重构）基础上，推进 `v0.10` Top-5 重点功能落地（R1～R5）。
2. 通过真实桌面端 `cua-driver`（Computer Use）对全部核心界面、浅/深色主题、紧凑/标准密度、极限拖拽宽度与窄窗交互进行全量逐像素 QA 审查，定位并彻底修复用户反馈及审查中发现的全部样式与交互逻辑缺陷。

## 验收标准

| 阶段 | 核心范围 | 状态 |
|---|---|---|
| `v0.9.0` 正式发布 | Phase 0～2 全能力 + 6 步 Apple macOS HIG 重构，切版 `dff7b38` 并推 tag `v0.9.0` | ✅ 已发布 |
| `v0.10` R1～R5 开发 | R1 多行复制（JSON/Markdown/方言 INSERT）；R2 `CellInspector` 大 JSON/多行内联编辑写回；R3 `IN`/`NOT IN` + 单行原生 `WHERE` 快捷过滤与 `workbench_drafts.enc` 加密会话草稿恢复；R4 SSH `KeyboardInteractive` (OTP/2FA) 与语句级 `readTimeout`；R5 视图 DDL / 表级 Triggers 查看与设置 AI `/v1/models` 连通性测试 | ✅ 已实现于工作区，待提交 |
| 全量真机 CUA 页面与交互 QA | 运行真实 Tauri 桌面端（`just dev`），通过 `cua-driver` 覆盖 10 大功能域 × 浅/深色 × 紧凑/标准密度 × `1440×900` / `960×640` / 对象树 `216px～420px` 极限拖拽，逐张审阅 50+ 张真机实拍截图并完成全量问题修复与复验 | ✅ 全部修复并复验通过 |

## 本轮决策与验证指标

- **真机 CUA QA 捕获并彻底修复的 10 项核心缺陷**：
  1. **【P0 运行期崩溃】多语句「全部」执行白屏**：`crates/db-driver/src/lib.rs` `StatementOutcome` 缺少 `rename_all_fields = "camelCase"` 导致 `StatementOutcome::Ok` 序列化出 `row_set` 而非前端契约 `rowSet`（已修复并在 `src-tauri/src/commands/query.rs` 补 JSON 契约单测，真机回归通过）。
  2. **【用户原发缺陷】对象树极窄越界遮挡 `QueryActionBar` 与双线白缝**：`object-explorer.tsx` `<aside>` 补齐 `w-full min-w-0 overflow-hidden`、`EXPLORER_MIN_WIDTH` 调至 `216px`；`query-pane.tsx` 合并 `SqlEditorResizeHandle` 消除双横线白缝；`query-action-bar.tsx` 优化 `执行 ⌘↩` 实心图标与 `<kbd>` 比例（真机 `216px` / `420px` 实测拖拽复验通过）。
  3. **【v0.10 交互缺陷】表浏览筛选栏与原生 `WHERE` 互串**：`browse-view.tsx` 首次点击「筛选」不再强插空白 `id = ''` 草稿行，解决仅输原生 `WHERE` 时混入空条件、徽章误计与无法点击收起的问题（真机验证 `amount >= 300` 精准返回 `筛选 1` / 4 行）。
  4. **【跨模块数据卫生】SQLite 残留/误显 SSH 跳数与拓扑跳板**：`connection-form.tsx` 保存文件型驱动时归一化清空 SSH/SSL/网络字段，并在 `share-dialog.tsx`、`topology-graph.tsx`、`workspace-toolbar.tsx`、`window-titlebar.tsx` 统一屏蔽文件型驱动 SSH 展示。
  5. **【状态污染】单条 SQL 报错滞留顶部全局告警条**：`session-store.ts` 执行查询前清理 `errorMsg`，仅会话级断链错误上报顶栏，单条 SQL 语法/执行错误收敛至 Tab 内 `queryErrorMsg`。
  6. **【WKWebView 渲染】Segmented Tabs 焦点环残留与 Settings 侧栏切换撕裂**：`tabs.tsx` 改用 `transition-colors` 并在 `onClick` 显式同步 DOM 焦点、收敛激活胶囊细描边；`settings-dialog.tsx` 导览项移除 `transition-colors` 改为 macOS 原生瞬切。
  7. **【样式细节 4 项】**：`settings-ai-tab.tsx` 拓宽服务商下拉（`w-48`）与 Base URL 列宽（`1.45fr:1fr`）防截断；`welcome-stage.tsx` 副标题补 `text-balance` 并统一底部 `<kbd>` 快捷键排布；`connection-identity-badge.tsx` 补 `overflow-hidden` 修复 `960×640` 窄窗延迟文案微越界；`command-palette.tsx` 搜索框禁用系统自动拼写纠正消除 `Orders ×` 气泡。
- **全仓自动化门禁（`just fmt && just check`）**：
  - `cargo fmt --all --check`：通过
  - `cargo clippy --workspace --all-targets -- -D warnings`：0 warnings
  - `cargo test --workspace`：**258 passed / 0 failed**（47 ignored 为需外部 MySQL/PG 的集成测试）
  - `pnpm test`（Vitest）：**53/53 测试文件，400/400 用例通过**（0 failed）
  - `pnpm build`（Next.js 16.1.6 Turbopack + TypeScript）：静态导出 `out/` 零错误通过
  - 总计默认门禁通过 **658 项**自动化测试。
- **环境安全与清理**：全程在临时 SQLite 测试库上执行读写 QA，严禁触碰用户原有 4 条连接；收尾已彻底删除两条 `[QA-临时]` 连接、`/tmp/tiny-sql-cua-qa`、结束 `cua-driver` 会话并停止 `just dev`，截图确认左侧恢复原有 4 条连接及默认设置。

## 活跃文件

- `crates/db-driver/src/lib.rs`、`src-tauri/src/commands/query.rs`
- `src/components/workbench/{object-explorer,query-action-bar,query-pane,workspace-toolbar}.tsx`
- `src/components/{browse-view,command-palette,connection-form,settings-ai-tab,settings-dialog,share-dialog,topology-graph}.tsx`
- `src/components/shell/{welcome-stage,window-titlebar}.tsx`、`src/components/shared/connection-identity-badge.tsx`、`src/components/ui/tabs.tsx`
- `src/stores/session-store.ts`、`CHANGELOG.md`、`memory-bank/{active/main.md,journal/kurisu.md}`

## 下一步（按优先级）

1. 用户审阅本次 `v0.10` 功能与全量真机 CUA QA 修复改动后，按中文规范提交代码至 `main`。
2. 如有本地 MySQL / PostgreSQL 实例，可再跑一遍 `just test-integration` 复核后按需切版 `v0.10.0`。

## 阻塞 / 风险

- **无阻塞**：全量真机 CUA 审查、所有发现缺陷修复、环境清理与 `just check`（658 项测试）均已全绿通过。

相关：[[00-project]] · [[11-db-driver]] · [[12-tauri-shell]] · [[20-frontend]]
