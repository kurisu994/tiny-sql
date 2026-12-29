---
name: 20-frontend
description: Next.js 前端约定 —— Apple HIG 设计系统、状态与生命周期、UI 原语、模块化组件布局
paths:
  - "src/**"
---

# 前端（20-frontend）

> 改 `src/**` 前读这份。技术栈见 [[13-toolchain]]，IPC 契约见 [[12-tauri-shell]]。

## 基本形态

- Next.js App Router + 静态导出到 `out/`，组件一律 `"use client"`。
- 调后端用 `invoke<T>()`（`src/lib/tauri-api.ts` 与域拆分目录 `src/lib/api/{ssh,snippets,data-diff,ai,workbench-drafts,dump-import}.ts`；`dump-import.ts` 复用 `tauri-api.ts` 导出的 `DUMP_IMPORT_PROGRESS_EVENT`、`DumpImportProgressPayload` 与 `dbApi.importDump`），事件用 `listen(event)`。
- 纯逻辑工具按域独立在 `src/lib/`（含 `connection-uri.ts`、`session-ux-helpers.ts`、`edit-sql-preview.ts`、`er-virtual-relations.ts`、`er-export.ts`、`command-palette.ts`、`grid-copy.ts`）。
- 状态用 zustand（`src/stores/`：`connection-store` / `session-store` / `security-store` / `snippet-store` / `settings-store`，以及 FIFO 队列化的全局 `confirm-store`）。
- 结果表格用 `react-virtuoso` 虚拟滚动（`result-table.tsx` + `editable-table.tsx` + `browse-view.tsx`，查询结果附 `quick-chart-panel.tsx` 一键切折线/柱状/饼图并导出自包含内联 Hex SVG/PNG）；拓扑图 / ER 画布用**纯 CSS / SVG 静态布局 + 画布式平移缩放**（不引 `@xyflow/react`）。

## Apple HIG 设计令牌与双密度外观

- 令牌定义在 `src/app/globals.css`，启动防闪烁脚本在 `src/app/layout.tsx`（`APP_BOOTSTRAP_SCRIPT` 复用 `THEME_BOOTSTRAP_SCRIPT` 并同步 `<html data-density>`）。
- **暗色仅由 `<html class="dark">` + `@custom-variant dark` 控制**，严禁使用 `@media (prefers-color-scheme: dark)` 覆写颜色变量。
- **WCAG AA 对比度约定**：浅色主色 `--primary: #0064D1`（白字 5.61:1）；暗色实心按钮加深为 `--primary: #006CE0`（4.97:1）与 `--destructive: #D7261E`（5.02:1），图标/焦点使用 `--primary-accent: #0A84FF`，暗色浅底（如 `bg-primary-subtle`）上的强调文字/图标使用高对比蓝（`#409CFF`）或各语义 `*-foreground` 令牌。
- **材质与网格线**：1px Alpha 描边 `--border` / `--grid-border`、短时浮层毛玻璃 `--surface-frosted`；自动响应 `prefers-reduced-transparency`、`prefers-contrast`、`prefers-reduced-motion` 系统偏好。
- **双密度模式**：`[data-density="compact"]`（默认，24px 行高/树行、36px 工具栏）与 `[data-density="standard"]`（28px 行高/树行、40px 工具栏）。
- **图标与排版**：全界面禁用 Emoji，统一使用 Lucide 线性图标；延迟 RTT、行数、页码与缩放比使用 `tabular-nums`。

## UI 原语与模态层级（`src/components/ui/`）

- 基于 Radix UI（`radix-ui`）封装 shadcn/ui 风格组件，用 `cn()` 合并 className。
- **`NativeSelect`**（`select.tsx`）：包裹原生 `<select>` + `appearance-none` + Lucide `ChevronDownIcon`，保持既有 `<select>` / `<option>` 与 `fireEvent.change` 单测 100% 兼容。
- **弹窗分层与尺寸**：`DialogContent` 支持 `size`（`sm`/`md`/`lg`/`xl`/`sheet`）与 `tier`（`dialog` `z-50` / `security` `z-[60]` / `lock` `z-[65]`），三段式 Sheet 正文用 `DialogBody` 独立滚动；`AlertDialog` 与 `ConfirmDialog` 固定 `z-[70]`，恒高于一切业务与安全弹窗。
- **FIFO 确认队列**：`confirm-store` 为 FIFO 队列（唯一 `id` 防并发覆盖）；`ConfirmDialog` 支持双击与 250ms 晋升防误触保护、等宽滚动 SQL 预览块及 `danger` 默认聚焦「取消」。

## 跨模块共享底座（`src/components/shared/`）

- `operation-target.ts`：`OperationTarget` 契约与目标路径格式化，统一传递给破坏性确认、备份/导入、表浏览与对比写操作。
- `connection-identity-badge.tsx`：苹果风持久连接身份徽章（`header` / `sheet` / `compact` 变体，展示环境、库/Schema、只读与 SSH 跳数/RTT）。
- `shortcut-manager.ts`：`APP_SHORTCUTS`（含 `⌘K` 全局面板与 `⌘/` 速查）与 `matchesShortcut`（严格校验 4 修饰键 + IME 守卫 + macOS Option 物理 `code` 兜底）及 `hasActiveModalLayer()`；弹窗或锁屏时不穿透底层快捷键。
- `unsaved-changes.ts`：`summarizeUnsavedTabs` / `confirmDiscardTabChanges` / `confirmDiscardSessionChanges` 统一守护离开操作；切换会话默认 `includeScratchSqlTabs: false`（忽略自动加密落盘的自由查询草稿，仅拦截未保存外部 `.sql` 文件、表编辑暂存、活跃事务与运行中查询），单/批量关标签保持 `true`；表格编辑 `submitting` 时强制阻断离开返回 `false`。

## 模块化组件布局（`src/components/`）

生产源码文件原则控制在 ~500 行内，按业务域拆分为子目录：

- `shell/`：macOS Overlay 标题栏（`window-titlebar.tsx`，`pl-[78px]` 安全区）、欢迎台（`welcome-stage.tsx`，按 `lastUsedAt` 展示 MRU 前 4 条）与连接侧栏条目（`connection-sidebar-item.tsx`）；主壳 `page.tsx` 与 `connection-sidebar.tsx` 集成侧栏折叠/调宽、单层分组折叠拖拽、`⌘K` 全局动作（`command-palette.tsx`）、`⌘/` 快捷键速查（`shortcut-help-dialog.tsx`）与 `use-auto-connect.ts`。
- `settings/`：双栏 macOS System Settings 设置中心（`settings-dialog.tsx` + `settings/{settings-general-tab,security-panel,settings-primitives}.tsx` + `settings-trusted-hosts.tsx` + `settings-ai-tab.tsx`），由 `settings-store.openSettingsTo(SettingsTabId)` 瞬态桥接跨模块直达指定页签。
- `connection/`：三段式连接表单（`connection-form.tsx` + `connection/connection-form-general.tsx` + `connection-form-{ssh,ssl,advanced}.tsx` + `ssh-config-import-dialog.tsx`），支持粘贴 MySQL/PG/SQLite/JDBC URI 自动解析与新建聚焦名称，测试连接通过单调序号防竞态。
- `grid/`：高密度数据网格（`result-table.tsx` / `editable-table.tsx` / `browse-view.tsx` + `grid/{browse-bars,browse-filter-bar,cell-inspector,cell-value,copy-selection-menu}.tsx`）与 `quick-chart-panel.tsx`；支持提交前 DML 预览、页码直跳、只读双击编辑引导、结果表轻量三态客户端排序及表头双击自适应列宽（`useColumnWidths.autoFitColumn`）。
- `ddl/`：表结构与设计器（`table-structure-view.tsx`、`create/alter/clone-table-dialog.tsx`、`index-designer-dialog.tsx`、`create-database-dialog.tsx` + `ddl/{column-types,sql-preview-tray,structure-cards}.tsx`）。
- `er/`：Freeform ER 画布（`er-view.tsx` + `er/{er-canvas-overlays,er-edge-line,er-entity-card,er-relations-drawer,use-er-viewport}.tsx/.ts`），折叠真实卸载列节点；支持默认关闭的纯视图层 `<target>_id` 虚拟关联（`ErVisualEdge` 虚线展示，**绝不伪造 `ConstraintMeta`**）及自包含 SVG / 2x PNG 导出。
- `compare/`：三模解耦对比台（`compare-view.tsx` + `data-diff-view.tsx` + `compare/{compare-target-picker,compare-quick-open-bar,compare-types,schema-diff-view,schema-sync-preview,data-diff-*,table-copy-*}.tsx/.ts`），未打开兼容连接走显式胶囊按钮（`<select>` 禁隐式 `connection_open`），确认后经 `validateWriteTargetAfterConfirm` 复校验目标会话、只读态与代次。
- `privilege/`：主从权限管理视图（`privilege-view.tsx` + `privilege/{account-list-sidebar,create-user-dialog,grant-matrix-panel}.tsx`），建账号预览遮蔽密码明文、单库授权禁输 `*`。
- `workbench/`：`schema-browser.tsx` 薄层编排 `workspace-toolbar`（含连接中「取消连接」）、`tab-strip`（含右键重命名/复制/批量关闭）、`object-explorer` / `object-tree-nodes` / `object-context-menu`、`query-pane`（状态栏 `tabular-nums` 耗时与流式 Dump 进度/取消）、`query-action-bar`、`multi-result-view`、`explain-panel`、`topology-canvas`、`dialogs-host`（含 `AlterTable`/`IndexDesigner` 稳定回调桥接）、`use-workbench-actions`；搭配 `sql-code-editor`、`ai-inline-bar`、`snippet-panel`、`snippet-param-dialog` 与 `history-panel`（连接/失败筛选与一键存收藏）。`session-store` 支持默认选库/PG 默认 Schema 展开与 `cancelConnect()` 迟到握手销毁。

## 错误展示

- `translateError` 翻译稳定 `ERROR_ZH` key + 可选行号/变更序号，并在 SQL 执行/编辑报错时附加经后端脱敏清洗的 `detail`（完整 i18next 留到双语 UI 阶段）。
- **禁止**向用户展示后端原始 Rust / sqlx / 传输层错误。

## 缓存、目标绑定与生命周期（最容易踩的坑）

- schema metadata cache 只能是**进程内 LRU**，key 必须包含 connection / driver / database / schema / resource / table 完整边界；重连、建库、成功 DDL 和手动刷新必须失效，**异步旧响应不得覆盖当前命名空间**。
- metadata 异步返回除核对 connection / database / schema / table 外，**必须核对单调 request epoch**，防住 A→B→A 的 ABA 覆盖。
- 同一 `connection_id` 的 open / close / reconnect 与 query 注册必须共用生命周期锁；每次打开生成 `session_id`，旧 `query_id` 结果和旧 session 事件不得写回。
- **`BrowseState` 目标隔离**：每个表浏览标签强绑定 `connectionId` / `database` / `schema`，刷新、编辑与提交必须核验 `status === "connected" && browse.connectionId === openId`，禁止回退读取实时 `selectedDb`。

## CodeMirror 与 BYOK AI

- 按连接 driver 使用 MySQL / PostgreSQL / SQLite 方言；column / alias 复用原生 schema completion；JOIN 候选仅基于已加载列的保守命名启发式，**不得伪造 FOREIGN KEY 关系**。
- BYOK AI 默认 `aiEnabled: false`（`tiny-sql:settings` 仅存开关/provider/baseUrl/model，API Key 绝不进前端或 `localStorage`，统一存后端 `secrets.enc`）；`ai-context.ts` + `ai-inline-bar.tsx` 仅组装 DDL 摘要与 SQL/错误/EXPLAIN 并在发送前预览，返回 SQL 只填回不自动执行。

## 拖拽排序（`src/hooks/use-drag-sort.ts`）

- 用 pointer 事件 + `data-drag-id` 读 rect 算插入位，**故意不用 HTML5 draggable**（Tauri 窗口默认接管文件拖放，WebView 里 `dragstart` / `drop` 不可靠）。
- 位移超 4px 才算拖拽，只接左键，拖完吞掉补发 click，贴容器边缘 28px 时 rAF 自动滚动；`reorder` 做乐观更新，失败回滚。

## 应用偏好（localStorage）

键 `tiny-sql:settings`，纯 UI 偏好：`autoCheckUpdate` / `updateProxy` / `confirmWrite` / `defaultPageSize` / `editorFontSize` / `editorHeight` / `theme` / `density` / `topologyMode` / `sidebarCollapsed` / `sidebarWidth` / `aiEnabled` / `aiProvider` / `aiBaseUrl` / `aiModel`；损坏或越界**逐字段**回落默认，不随连接分享。更新代理点 ✓ 才校验并保存，支持 `http`/`https`/`socks4`/`socks4a`/`socks5`/`socks5h`，留空直连。

## 其他前端约定

- 列宽拖拽持久化在 `src/lib/column-widths.ts` + `src/hooks/use-column-widths.ts`；前端单测用 vitest（`just test-web` / `just check`）；`formatMs` 对 `<10ms` 保留一位小数。

## 负向约束（❌ 不要做）

- ❌ **不再依赖 `prefers-color-scheme` 媒体查询切暗色** —— 暗色变量全部在 `.dark` 下定义。
- ❌ **不绕过 `confirm-store` 用 `window.confirm`**，也不在业务组件中写压过 `z-[70]` 确认层的浮层。
- ❌ **不把业务表行数据发给 AI**，也不把 AI API Key / 连接密码写进 `localStorage`。
- ❌ **不在前端重写后端已定的 SQL 分类 / 只读规则** —— 前后端同一套白名单，前端只是 UI 侧护栏。
- ❌ **不让异步 metadata / 对比 / 权限 / 测试响应覆盖新状态** —— 必须用单调代次（epoch/gen）校验。
- ❌ **不在界面使用 Emoji** —— 统一 Lucide 图标；不展示未脱敏的后端原始 Rust/sqlx/传输层错误。

相关：[[12-tauri-shell]] · [[13-toolchain]] · [[11-db-driver]]
