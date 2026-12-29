# 当前任务（main）

**最后更新**：2026-12-29

## 目标

1. 在 `v0.10.0-rc1`（`24f91f4`，含 R1～R5 能力及真机 CUA QA 10 项修复）基础上，以 4 路并行 `/swarm` 完成 `v0.10` 自用体验与 SQL 诊断优化并集成至主工作区。
2. 保证全部跨切片契约、安全底线、项目文档、`CHANGELOG.md`、`memory-bank` 体量预算与全量 CI 门禁（`just fmt && just check`）零警告、零失败。

## 验收标准

| 阶段 | 核心范围 | 状态 |
|---|---|---|
| `v0.9.0` 正式发布 | Phase 0～2 全能力 + 6 步 Apple macOS HIG 重构，切版 `dff7b38` 并推 tag `v0.9.0` | ✅ 已发布 |
| `v0.10.0-rc1` 交付 | R1～R5 落地 + 真机 CUA 10 项缺陷修复，打 tag `v0.10.0-rc1`（`24f91f4`） | ✅ 已切版 |
| `v0.10` 自用体验与 SQL 诊断优化（`/swarm` 4 切片） | `backend-diag`（脱敏 SQL 诊断 / SQLite `ANY` / 流式 Dump 导入进度与取消）、`workbench-conn`（默认选库与 Schema / 草稿守卫协同 / 连接 URI 与取消连接 / 对象树与标签右键 / 状态栏耗时与导入进度 / 历史筛选收藏）、`grid-er-cmd`（DML 预览 / 分页直跳 / 只读双击提示 / 复制菜单与客户端排序 / 自适应列宽 / ER 虚拟关联与 SVG/PNG 导出 / 对比台快捷直连 / `⌘K` 全局动作与 `⌘/` 速查）、`docs-sync`（77 命令 / 10 事件 / Phase 3 暂缓标注） | ✅ 已审查合入工作区并全量门禁通过，待用户审阅提交 |

## 本轮决策与验证指标

- **合入切片（`cherry-pick --no-commit` + `git reset`，保留 `HEAD` 在 `v0.10.0-rc1`）**：
  1. `swarm/backend-diag`（`286af68`）：新增 `error_sanitize.rs`（屏蔽传输层原文、脱敏 URI/`password=`、限 320 字符），`DriverError::Display` 仅输出稳定 `i18n_key`，贯通 `QueryCommandError.detail` / `StatementOutcome::Error.detail`；SQLite 无声明类型列元数据改回退 `"ANY"`；`db_import_dump` 支持可选 `queryId` 取消与 `dump:import-progress` 流式进度。
  2. `swarm/workbench-conn`（`c9d6ce4`）：连接打开自动选默认库与 PG 默认 Schema；会话切换默认 `includeScratchSqlTabs: false` 协同自动落盘草稿（仅拦截未保存外部 `.sql` 文件、表编辑暂存、活跃事务与运行中查询）；新增连接 URI 解析与 `cancelConnect()`（同步清理 `openSessions` 并回收迟到握手隧道）；补齐对象树/标签栏右键菜单（含 `TableStructureDialogBridge` 稳定回调引用与 Radix `onCloseAutoFocus` 聚焦保护）、状态栏执行耗时与流式导入进度、历史筛选与一键存收藏。
  3. `swarm/grid-er-cmd`（`da9a9eb`）：表编辑提交前生成方言转义 DML 预览；分页直跳与只读双击编辑引导；结果表/编辑表「复制选中」菜单、结果表客户端三态排序与双击表头自适应列宽；ER 画布新增默认关闭的纯视图层命名推断虚拟关联（零伪造 `ConstraintMeta`）及唯一 `clipPath` 的 SVG/2x PNG 导出；对比台显式快捷打开胶囊（禁 `<select>` 隐式 `connection_open`）；`⌘K` 全局动作与 `⌘/` 快捷键速查。
  4. `swarm/docs-sync`（`31895a7`）：对齐 `README.md` 与 `docs/{ROADMAP,PLAN,REQUIREMENTS,ARCHITECTURE}.md`，更新 77 个注册命令与 10 个活跃事件，明确标注 Phase 3 三项暂缓规划。
- **跨切片集成收口**：
  - `src/lib/api/dump-import.ts` 改为直接复用并 re-export `src/lib/tauri-api.ts` 的 `DUMP_IMPORT_PROGRESS_EVENT`、`DumpImportProgressPayload` 与 `dbApi.importDump`，消除重复定义。
  - `clone-table-dialog.tsx` 与 `schema-sync-preview.tsx` 同步改为向 `translateError` 透传完整 `StatementOutcome::Error`（保留脱敏 `detail`）。
  - `shell-modals.test.tsx` 既有 `makeDirtySqlTab` 夹具适配外部 `.sql` 文件路径以匹配新的草稿落盘守卫契约；`tauri-api.test.ts` 补齐 `detail` 清洗与 `importDump(..., queryId)` 断言。
- **全仓自动化门禁（`just fmt && just check`）**：
  - `cargo fmt --all --check`：通过
  - `cargo clippy --workspace --all-targets -- -D warnings`：0 warnings
  - `cargo test --workspace`：**267 passed / 0 failed**（`db-driver` 75 + `sqlite_integration` 34 + `ssh-multihop` 27 + `src-tauri` 131；47 ignored 为需外部 MySQL/PG 的集成测试）
  - `pnpm test`（Vitest）：**59/59 测试文件，453/453 用例通过**（0 failed）
  - `pnpm build`（Next.js 16.1.6 Turbopack + TypeScript）：静态导出 `out/` 0 error / 0 warning 通过
  - 总计默认门禁通过 **720 项**自动化测试。
- **Memory Bank 字符预算校验（`wc -m < 9000`）**：`11-db-driver.md`（4,892）、`12-tauri-shell.md`（5,882）、`20-frontend.md`（8,215）。

## 活跃文件

- 后端：`crates/db-driver/src/{error_sanitize.rs,lib.rs,sqlite.rs}`、`crates/db-driver/tests/sqlite_integration.rs`、`src-tauri/src/commands/{query.rs,dump.rs}`
- 前端核心与工具：`src/lib/{tauri-api.ts,tauri-api.test.ts,api/dump-import.ts,connection-uri.ts,session-ux-helpers.ts,edit-sql-preview.ts,er-virtual-relations.ts,er-export.ts,command-palette.ts}`、`src/hooks/use-column-widths.ts`、`src/stores/session-store.ts`、`src/components/shared/{shortcut-manager.ts,unsaved-changes.ts}`
- 前端组件与单测：`src/app/page.tsx`、`src/components/{browse-view,result-table,editable-table,er-view,compare-view,command-palette,shortcut-help-dialog,connection-form*,history-panel,schema-browser,clone-table-dialog}.tsx`、`src/components/{workbench,grid,er,compare,ddl,connection,shell}/*`
- 文档与记忆：`README.md`、`CHANGELOG.md`、`docs/{ARCHITECTURE,PLAN,REQUIREMENTS,ROADMAP}.md`、`memory-bank/{active/main.md,journal/kurisu.md,11-db-driver.md,12-tauri-shell.md,20-frontend.md}`

## 下一步（按优先级）

1. 用户审阅主工作区中未提交的本轮 `v0.10` 自用体验优化与文档改动，确认后按中文提交规范提交至 `main`。
2. 如有本地 MySQL / PostgreSQL 实例，可按需运行 `just test-integration` 复核外部库集成测试后决定切版 `v0.10.0`。

## 阻塞 / 风险

- **无阻塞**：4 个开发切片审查通过、跨切片接线收口完毕、记忆银行与文档同步对齐，`just fmt && just check`（720 项自动化测试）全绿通过，主工作区保持在 `v0.10.0-rc1` 未提交状态待用户审阅。

相关：[[00-project]] · [[11-db-driver]] · [[12-tauri-shell]] · [[20-frontend]]
