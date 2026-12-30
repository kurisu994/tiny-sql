# 开发日志（Kurisu）

> 只追加，不改历史；每段结尾留一个空行（`merge=union` 靠空行分隔）。会话流水写这里，里程碑写 `archive/`。

## 2026-08-25 — SQLite driver 落地

第三个 `Driver` 实现，`db-driver` 从「双 driver」变成「三 driver」。这是第一个**非网络型** driver，动了三处一直只为网络型数据库准备的假设：连接模型（`DriverKind::is_file_based()` 短路）、取消机制（无服务端，改用 SQLite 原生 progress handler，不需要 control pool）、元数据层级（无 schema，`MetadataScope.schema` 恒为 None）。

踩到的坑：SQLite 是动态类型，`SqliteColumn::type_info()` 给的是**列声明类型**，表达式列（`COUNT(*)`、`a + b`）根本没有声明类型 → 按它分派会把非空值一律解码成 NULL。改为按 `ValueRef` 的**取值真实类型**分派。这个 bug 是 SQLite integration 测试抓出来的——也正因为 SQLite 不需要外部服务，这套测试用临时文件库、不标 `#[ignore]`，进了默认 `just test`。

顺带把 `ActiveDriver` 的通用 `Driver` 方法从「每个方法三份 match」收敛成 `inner() -> &dyn Driver` 委托。

## 2026-08-29 — v0.8.0 发布 + 三项体验优化

`just release v0.8.0`（发布提交 `12d3aae`，Release run `33230468506` 四平台全部成功，含四平台资产与已核对的 `latest.json`）。rc1 08-26、rc2 08-28。范围：FR-270–275、SQLite driver、应用设置弹窗与更新代理、ER 关系图重做为实体卡片画布 + 整库结构批量拉取。

发布后当天又落了三项 Unreleased 体验优化（`495fde2`）：连接列表拖拽排序、工作台工具栏合并、测试连接延迟。拖拽排序把 FR-003 的 `last_used_at` 自动排序换成了手动顺序——双击连接自动跳顶和手动排序无法共存，问了用户后选手动。

## 2026-08-31 — 记忆银行归档

把 `activeContext.md` / `progress.md` 里的历史挪进 `archive/2026-08/`，两个文件瘦身。**遗留问题**：`docs/PLAN.md` / `ROADMAP.md` / `REQUIREMENTS.md` 里十几个 `progress.md#vXX-已交付周计划归档` 锚点跟着悬空了，当时没扫。

## 2026-09-10 — 记忆银行迁移到四层结构

旧版 6 枢纽 → 新版四层（`00-project` / `1X-*` / `active/` / `journal/` / `archive/`）。用 `migrate_legacy.py --apply` 搬运，AI 做合并拆分：systemPatterns + techContext 拆成 `10-ssh-multihop` / `11-db-driver` / `12-tauri-shell` / `13-toolchain` / `20-frontend` 五份，各带 `paths` frontmatter。顺带把上一轮遗留的悬空锚点指向 `archive/2026-08/progress.md`。

注意：Pi 不支持路径触发注入（扩展只能走 systemPrompt / 会话级注入），hook 只对 Claude Code 生效；Pi 里按 `memory-bank/README.md` 的映射表人工查阅。

## 2026-10-05 — dogfood

按 `docs/dogfooding-task.md` 跑了一轮，记录在 gitignore 的 `docs/dogfooding-log.md`。测试 URL 这次 TCP 能通，是直连 MySQL 5.7，不是多跳。写操作放在 `tiny_sql_dogfood_*` 沙箱，测完 `DROP DATABASE`。临时测试文件已删，没有改产品代码。

踩坑：processlist 用 `LIKE '%marker%'` 会把探针自己数进去（`_` 还是通配符），第一次误判取消失败；拆开 marker 后 468ms 归零。5.7 上 `RENAME COLUMN` 是 1064，`ADD/MODIFY/DROP` 正常。

## 2026-10-05 — dogfood 修复

按日志修了四件事，没扩到未测项。5.7 改列名用 `CHANGE COLUMN`，版本来自打开连接时的 `SELECT VERSION()`，不进 SQL 历史；读不到版本也走 CHANGE。SQLite `temp` 标 `temporary`，对比默认选 `isCurrent`。`SCAN CONSTANT` 不再当全表扫描。`tauri-plugin-updater` 锁到 2.11，和 npm 对齐。

## 2026-12-25 — Phase 0～2 集中落地（SSH 增强 / 效率工作台 / PG 补齐 / Data Diff / Quick Chart / BYOK AI）

按推荐立项优先级矩阵一次性完成 Phase 0～Phase 2 全部开发与真库集成验证（排除 Phase 3 发包与双语 UI）：

- **Phase 0**：接通 `autoConnect` 启动按序连接（遇 passphrase 或报错即停、已有会话跳过），表单高级页未接入驱动的三项置灰标「规划中」；同步 `docs/`、`README*.md` 与 `CHANGELOG.md` 对齐全部 69 个 Tauri command。
- **Phase 1**：设置页新增 SSH 信任主机检索/移除（重连重走 TOFU）、`~/.ssh/config` 单次只读导入（递归 `ProxyJump`）与 `SshAuth::Agent`；新增 `snippets.enc` 加密收藏夹（含 `:param` 词法填参与分享打包）、连接单层 `group` 分组与全局 `⌘K` 面板；补齐 PostgreSQL SSL 证书映射与建表预览/复制表/SQL Dump 的完整索引、`FOREIGN KEY`（整库导出拆至尾部 `ALTER TABLE`）与 `CHECK` 约束。
- **Phase 2**：落地小表主键级单向 Data Diff（限同方言、显式主键、非二进制列且 ≤ 1 万行，补齐 PG 类型感知编辑绑定）、SQL 结果集 Quick Chart（折线/柱状/饼图与 PNG 导出）及默认关闭的 BYOK 内联 SQL 副驾驶（API Key 存 `secrets.enc`，后端 `ai.rs` 零引用 `db-driver` 硬隔离业务行数据）。
- **防膨胀拆分与门禁**：拆出 `connection-form-*`、`connection-sidebar`、`result-table`、`src/lib/api/*`、`postgres_ssl`、`postgres_edits`、`data_diff` 等独立模块；`just check` 与 `just test-integration` 全绿（总计 554 项自动化测试通过）。

## 2026-12-26 — 修复 CI 与 Release 流水线失败

排查 `v0.9.0-rc1` 发布与 `main` CI 失败定位出两个独立问题并按方案 A（升级 Rust 侧对齐前端 2.12 生态）完成修复：

- **CI 流水线 1 秒取消**：`.github/workflows/ci.yml` 仍使用已下线的 `macos-14` runner，已升级为 `macos-15` 与 `release.yml` 对齐。
- **Release 四平台 `tauri build` 版本不匹配**：11 月更新前端依赖时 `@tauri-apps/{api,cli,plugin-dialog,plugin-process}` 因 `^` 跨 minor 升级，Rust 侧 `Cargo.lock` 停在旧次版本（`tauri 2.11.5` / `dialog 2.7.2` / `process 2.3.1`）。已将 `src-tauri/Cargo.toml` 与 `package.json` 双端统一改用 `~` 锁定 `major.minor`（`tauri ~2.12` / `tauri-build ~2.7` / `dialog ~2.8` / `process ~2.4`，`updater` 维持 `2.11.0`），最小范围更新 `Cargo.lock` 与 `pnpm-lock.yaml` 并验证全仓门禁通过。

## 2026-12-26 — 全页面 Apple HIG 视觉与交互深度评审报告

以 10 年 C 端产品与 macOS 原生应用设计标准对全仓 45 个非测试前端组件（覆盖 27 个界面单元及跨组件原生/CodeMirror/临时交互层）完成逐行视觉与交互评审，并调用 `codex`（`gpt-6.3-astra` / `ultra` / `fast`）对照 `src/` 与 `src-tauri/` 源码交叉审核后，将终版零回归重设计规范落盘至 `docs/UI_UX_DESIGN_REVIEW.md`（未改动业务源码）：

- **源码核实的关键 P0 底座隐患**：表格浏览 Tab 缺 `database`/`schema` 目标绑定（`OperationTarget`）、对比台切目标未同步失效在途异步请求、`confirm-store` 单槽覆盖与手写 `Overlay` (`z-[60]`) 压制 `AlertDialog` (`z-50`) 层级风险、主密码重置提示遗漏 SQL 收藏与 AI API Key、权限页建号 SQL 含明文密码进入确认与历史、退出编辑态保留草稿后的离开保护漏口。
- **Apple HIG 重设计主线与落地顺序**：统一可访问语义 Token（主按钮深蓝 `#0064D1` 满足 WCAG AA、Alpha 极细分割线修复暗色网格隐形）、紧凑/标准双密度与 `900×600` 响应式策略、持久连接身份与 Unified Toolbar、可折叠调宽双侧栏、三模式稳定拓扑条、Freeform ER 画布、三模解耦对比台、主从权限页、System Settings 双栏设置中心及完整单测三分类守护，并按安全底座先行、视觉分层的 **Wave 0 → Wave 1A/1B → Wave 2 ~ Wave 7** 排定渐进实施路线与大文件拆分蓝图。

## 2026-12-26 — 6 步完成全页面 Apple macOS HIG 重构、实机视觉 QA 与 Codex 审校收口

按 `docs/UI_UX_DESIGN_REVIEW.md` 分 6 步完成全仓 Apple macOS HIG 视觉与交互重构，并逐批经 `just check` 与严格限定 diff 的 Codex 审校后落盘合入 `origin/main`：

- **分步落地与提交**：Step 1 底座与核心安全修复（`321cd12`，HIG 浅/暗语义令牌与双密度、Radix 原语 + `NativeSelect`、FIFO `ConfirmDialog` `z-[70]`、`BrowseState` 连接/库/Schema 强绑定、macOS Overlay 标题栏、SQL 历史密码脱敏）、Step 3 高密度数据网格/Quick Chart/DDL 设计器（`d9fbc54`）、Step 2 原生外壳/双栏设置中心/锁屏与连接协作 Sheet（`7fee87f`）、Step 4 Freeform ER 画布/三模对比台/主从权限视图（`2632bfb`）、Step 5 模块化查询工作台与三模式 SSH 拓扑条（`5ccc87f`），全仓大组件均按域拆入 `src/components/{shell,settings,connection,grid,ddl,er,compare,privilege,workbench}/`。
- **Codex 审校沉淀的关键防坑点**：
  - 跨连接/跨会话写路径绝不能信任弹窗确认前的状态：`BrowseState` 须同时绑定 `connectionId` 并核验 `connected`；结构同步/Data Diff/表拷贝在 `await confirm(...)` 返回后必须复校验实时会话 `sessionId`、只读态与代次，Data Diff 提交成功后立即清空旧快照防双提交；PostgreSQL 对比须等 `listSchemas` 完成后才放行。
  - 异步与交互边界防护：SQL 历史脱敏需覆盖 PG `E'...'` 转义串与 `$$...$$` 美元引号；FIFO 确认弹窗加双击与 250ms 晋升防误触；`submitting` 在途提交期间强制阻断离开；连接测试/CSV 预览/克隆预览/权限查询均需单调请求序号防乱序回写；收藏参数字典改用 `Object.create(null)` 避开 `:constructor` 原型碰撞；拓扑画布平移边界须按实时缩放倍率计算并随缩放重算。
- **Step 6 实机视觉 QA 与收口**：通过 Headless Chrome（`@2x`）实测 `1440×900` 浅/暗主题、`900×600` 紧凑视口及设置中心/新建连接/命令面板，确认零水平溢出、零 Emoji、Overlay 交通灯安全区与毛玻璃浮层正常；视觉检查捕获暗色模式下 `bg-primary-subtle` 上复用了按钮深蓝 `text-primary`（`#006CE0`）导致欢迎卡「新建」图标、设置中心「深色」选中文字及 Sheet 顶栏图标偏暗，统一微调为 `dark:text-[#409CFF]` 并给侧栏空态补 `text-balance` 后复拍确认通过。`just check` 全绿（Rust 221 + Vitest 48/48 文件 363 用例 = 584 通过，0 clippy warnings，Next.js 16.1.6 静态导出通过），同步更新 `CHANGELOG.md` 与记忆银行（`20-frontend.md` 7,362 字符 < 9,000 上限）。


## 2026-12-29 — v0.10 开发后全量真机 CUA（Computer Use）页面与交互审查及缺陷修复

在 `v0.9.0` 正式发版（`dff7b38`）及 `v0.10` Top-5 能力落地工作区后，针对用户反馈的 SQL 编辑器底部与 `QueryActionBar` 样式异常，实际拉起 `just dev` 原生 Tauri 窗口并通过 `cua-driver` 完成 10 大功能域、浅/深色、紧凑/标准密度及 `1440×900` / `960×640` / 对象树 `216px～420px` 全量逐像素 QA 审查，共捕获并修复 10 项真实缺陷：

- **P0 多语句执行白屏崩溃（serde 坑）**：在真实点击「全部」执行多条 SQL 时触发 `TypeError: undefined is not an object (evaluating 'current.outcome.rowSet.truncated')`。根因是 `crates/db-driver/src/lib.rs` 中 `StatementOutcome` 仅写了 `#[serde(rename_all = "camelCase", tag = "status")]`，而 Serde 对枚举结构体变体字段必须额外声明 `rename_all_fields = "camelCase"`，否则仍按 `row_set` 序列化。全仓扫描确认仅此一处受影响，已修复并在 `src-tauri/src/commands/query.rs` 补充 JSON 序列化契约单测。
- **用户反馈原发布局溢出**：`ObjectExplorer` 内层 `<aside>` 缺少 `w-full min-w-0 overflow-hidden`，在侧栏较窄时默认 `min-width: auto` 导致向右溢出遮挡右侧 `QueryActionBar` 左侧留白与蓝色 `执行` 按钮；同时 `SqlEditorResizeHandle` 独立占高形成双横线白缝。修复后经真机实测拖拽至 `216px`（最小）与 `420px`（最大）均严丝合缝零越界。
- **原生 `WHERE` 幽灵草稿行互串**：`BrowseView` 首次点击「筛选」自动调用 `handleAddDraft()` 塞入 `{ column: columns[0], op: "eq", value: "" }`，导致用户仅输入原生 `WHERE (...)` 时被悄悄拼入 `id = ''`，出现 `筛选 2` 误计及空结果/类型报错。已改为纯切换面板展开态（显式列条件走 `+ 添加条件`），真机复验 `amount >= 300` 精准返回 4 行且徽章显示 `筛选 1`。
- **WKWebView 渲染与跨模块卫生细节**：修复 macOS `WKWebView` 点击 `<button>` 不转移焦点导致 Segmented `Tabs` 残留旧焦点环、Settings 导览项 `transition-colors` 切页撕裂、SQLite 切换驱动残留 SSH 跳数/拓扑节点、单条 SQL 报错滞留顶栏全局 `errorMsg`、AI 设置下拉与 Base URL 截断、欢迎台断行与快捷键排布、窄窗 `ConnectionIdentityBadge` 越界及 `⌘K` 输入框系统自动拼写气泡。
- **收尾与验证**：全程使用独立临时 SQLite 库（未触碰用户原有 4 条连接），清理还原并截图核验后，`just fmt && just check` 全绿通过（Rust 258 + Vitest 53 文件 400 用例 = 658 通过，0 warnings，Next.js 静态导出通过）。

## 2026-12-29 — v0.10 自用体验与 SQL 诊断优化（4 路 `/swarm` 集成验收）

在 `v0.10.0-rc1`（`24f91f4`）基础上按严格独占白名单并行推进 4 个切片（`backend-diag` / `workbench-conn` / `grid-er-cmd` / `docs-sync`），经独立 `verifier` 只读审查并回炉修复 4 处真实边界缺陷后，由 `integrator` 以 `cherry-pick --no-commit` + `git reset` 合入主工作区并完成跨切片收口：

- **关键契约取舍与安全底线**：
  - **脱敏 SQL 诊断演进**：在不破坏「`DriverError::Display` 仅输出稳定 `i18n_key`」底线的前提下，新增 `db_driver::error_sanitize::sanitize_sql_diagnostic`，仅对 `QueryFailed` / `EditApplyFailed`（含多语句 `StatementOutcome::Error`）提取脱敏 `detail`（屏蔽池超时/IO/TLS 传输层原文、剥离 sqlx 前缀、脱敏 URI 账密与 `password=`/`pwd=`、截断 320 字符），兼顾自用排错效率与零凭据泄露。
  - **SQLite `ANY` 与解码隔离**：`list_columns` 对无声明类型/表达式列改回退 `"ANY"` 而非 `"BLOB"`，同时严禁触碰 `ValueRef` 的 `Some("BLOB")` 二进制解码路径。
  - **流式 Dump 导入单一事实源**：后端 `db_import_dump` 接入可选 `queryId` 取消（复用 `db_query_cancel`）与 `"dump:import-progress"` 事件；集成阶段将 `src/lib/api/dump-import.ts` 收敛为直接复用并 re-export `src/lib/tauri-api.ts` 常量、载荷类型与 `dbApi.importDump`，同步让 `clone-table-dialog.tsx` 与 `schema-sync-preview.tsx` 完整透传 `StatementOutcome::Error.detail`。
  - **草稿落盘与会话切换协同**：既然自由查询草稿已自动加密落盘 `workbench_drafts.enc`，`confirmDiscardSessionChanges` 默认改为 `includeScratchSqlTabs: false`，不再在切换连接时反复弹窗拦截自由查询草稿，而继续拦截未保存外部 `.sql` 文件、表编辑暂存/在途提交、活跃事务与运行中查询；单/批量关标签仍保留 `true`。
  - **ER 虚拟关联纯视图隔离与对比台显式打开**：命名推断 `<target>_id` 虚拟关联以独立 `ErVisualEdge` 虚线渲染且默认关闭，绝不污染 `ConstraintMeta`；对比台兼容未打开连接通过独立胶囊按钮显式触发 `open`，禁止在 `<select>` 变更中隐式建连。
- **审查捕获并当场修复的 4 处细节**：`TableStructureDialogBridge` 用 `callbacksRef` 避免 5s RTT 重渲染卸载 `AlterTable`/`IndexDesigner`；`cancelConnect` 同步清理 `openSessions` 防对比台残留已关会话；`TabStrip` 右键重命名延迟至 Radix `ContextMenuContent.onCloseAutoFocus` 阻止焦点回抢；`er-export.ts` 用 `er-clip-${nodeIndex}` 消除等长中文表名 `clipPath id` 碰撞。
- **全量门禁与文档对齐**：同步更新 `CHANGELOG.md`、`docs/`（77 命令 / 10 事件 / Phase 3 暂缓项）与 `memory-bank/`（`11-db-driver.md` 4,892、`12-tauri-shell.md` 5,882、`20-frontend.md` 8,215，均 `< 9000`）；`just fmt && just check` 全绿（Rust 267 + Vitest 59 文件 453 用例 = 720 通过，0 warnings，Next.js 16.1.6 静态导出通过），主工作区保持在 `v0.10.0-rc1` 未提交状态待用户审阅。


## 2026-12-30 — 修复 MySQL `enum(...)` / `set(...)` 在改表弹窗被误判为非法类型

- **根因**：`src/lib/ddl.ts` 原 `DATA_TYPE_PATTERN` 仅允许类型括号内出现数字精度（`\d+(,\d+)*`），导致 MySQL `information_schema.columns.column_type` 返回的 `enum('...')` / `set('...')` 被前端误判为不合法；且 `validateAlterTable` 对未改动的存量列也无条件走白名单校验，直接锁死整张表的「修改表结构」提交。
- **修复**：新增线性扫描的 `isValidEnumOrSetType`（支持 `''` 与 `\'` 转义及字符集/排序规则修饰词，零 ReDoS 风险，拒绝空列表与括号外注入），扩展 `GENERAL_DATA_TYPE_PATTERN` 覆盖 `double precision`、`interval`、PG 数组 `[]` 与 `schema.type`；`validateAlterTable` 与 `AlterTableDialog` 对完全未改动的存量列豁免前端类型拦截；`SqlPreviewTray` 按 `hint` 自动区分「待填写必填项」与「校验未通过」。`tsc --noEmit` 与 DDL 32 条单测全绿。

## 2026-12-30 — 改表与建表弹窗拖拽缩放与列上下拖拽排序

- **弹窗拖拽缩放**：新增 `src/components/ddl/use-resizable-sheet.tsx`，利用居中 Sheet 单边位移 `×2` 与鼠标 1:1 跟手算法支持左/右/下边缘与左下/右下角拖拽缩放、双击抓手复原、顶栏最大化/还原及 `localStorage`（`tiny-sql:ddl-sheet-size`）记忆；同步解除 `AlterTableDialog` 与 `CreateTableDialog` 内层表格 `max-h-64`/`max-h-60` 限制改为 `min-h-48 flex-1 overflow-auto`，缩放弹窗时可见行数与列宽实时同步扩展。
- **列拖拽排序与 MySQL `FIRST` / `AFTER` 引擎**：拆出独立子模块 `src/lib/ddl-mysql-order.ts` 控制 `ddl.ts` 体量；通过带权 LIS 将主键列权重置 10000 锚定不动（防 `MODIFY COLUMN` 误伤后端未携带的 `AUTO_INCREMENT`），仅对真正挪动列和插队新增列生成最小化 `FIRST`/`AFTER` 语句，并安全补齐 `information_schema` 枚举/字符串裸默认值的单引号与保留 `COMMENT`；UI 复用指针式 `useDragSort`（规避 Tauri WebView HTML5 拖放问题），PostgreSQL/SQLite 改表仅对新增列分组开放拖拽。

## 2026-12-30 — 数据网格枚举列下拉选择与「退出编辑」按钮优化

- **右上角按钮文案**：`BrowseView` 进入编辑态后将右上角按钮从被动状态词「编辑中」改为明确动作词「退出编辑」（配 `XIcon`，保留浅琥珀色激活态提示）。
- **枚举列下拉编辑（MySQL + PostgreSQL）**：Rust `ColumnMeta` 扩展可选 `enum_values`（PostgreSQL `list_columns` 通过 `pg_enum` 子查询返回有序枚举标签）；前端新建 `src/lib/column-enum.ts` 统一解析 `enumValues` 与 MySQL `enum(...)` 字面量；`BrowseView` 按绑定作用域读取/缓存 `ColumnMeta[]` 透传给 `EditableTable`，同时把内联单元格编辑器抽离为 `src/components/grid/inline-cell-editor.tsx`（减轻 1088 行的 `editable-table.tsx` 体量），并在 `CellInspector` 同步接入 `NativeSelect` 下拉选择。

## 2026-12-30 — SQL 编辑器支持 `Tab` 键采纳自动补全

- 通过 `pnpm add @codemirror/autocomplete@^6.20.4` 显式声明锁文件中已有的 `@codemirror/autocomplete`（复用 `basicSetup` 单一 6.20.4 实例，保证 `completionState` `StateField` 身份一致），在 `src/components/sql-code-editor.tsx` 的 `Prec.high(keymap.of(...))` 绑定 `{ key: "Tab", run: acceptCompletion }`，并在 `sql-code-editor.test.tsx` 补齐 `follow_re` → `Tab` → `follow_record` 回归测试。


## 2026-12-30 — 修复 MySQL 已选数据库执行 SQL 仍报 `1046 (3D000): No database selected`

- **根因**：连接配置未填默认 `database`（多库浏览场景如 `test1`）时 `MySqlPool` 物理连接 `DATABASE()` 为 `NULL`；即便填了默认库，侧栏切换 `selectedDb` 后池连接仍停留在旧库。此前自由 SQL 执行（`db_query` / `db_query_many` / `transaction_begin` / `transaction_query` / `db_export_query` / `db_import_dump`）均未向驱动透传 `database` 上下文，导致无库名前缀查询直接报 `1046` 且 `record_history` 丢失库名。
- **关键防坑设计**：
  - 抽离独立子模块 `crates/db-driver/src/mysql_context.rs`：先校验库名并反引号转义，切库前调用 `conn.clear_cached_statements()` 并用文本协议 `sqlx::raw_sql("USE ...")`（避开预处理协议 `1295`），切库失败即中止绝不落到旧库执行；同步把 `fetch_read_rows` 自由读查询改为 `.persistent(false)`，根除 `sqlx-mysql` 按裸 SQL 文本缓存 `statement_id` 导致的多库同名表串库隐患。
  - `MySqlDriver::query_many` 改为单条物理连接顺序执行并结束时 `RESET CONNECTION` 清理归池；`MySqlSession` 记录 `applied_context_db`，既在 `START TRANSACTION` 前切库，又仅在侧栏 `selectedDb` 变化时再切库，保留事务内手写 `USE` 语义；`MySqlDriver::list_databases` 基于连接初始 `default_database` 稳定计算 `is_current`。
  - 前端 `session-store.ts`（`resolveExecutionDatabase`）、`tauri-api.ts`、`use-workbench-actions.ts` 与各 DDL/同步弹窗同步透传目标 `database`。

