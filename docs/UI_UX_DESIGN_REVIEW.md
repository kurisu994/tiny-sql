---
title: tiny-sql 全页面视觉与交互评审及 Apple 风格重设计报告
version: 0.9.0-rc2
status: reviewed
last_updated: 2026-12-26
---

# tiny-sql 全页面视觉与交互评审及 Apple 风格重设计报告

> **评审范围**：基于 `tiny-sql` 仓库当前真实源码（`v0.9.0-rc2`，`main` 分支，覆盖 `src/app/`、`src/components/` 全部 45 个非测试前端组件、`src/stores/`、`src/hooks/`、`src/lib/`、`public/logo.svg` 与 `src-tauri/` 69 个 Tauri IPC 命令及权限配置）。
>
> **设计定位**：以 **10 年 C 端产品与 macOS 原生应用（Apple HIG / TablePlus / Things 3 / Linear / Freeform / Kaleidoscope / 1Password 8）** 的严格标准，结合 **Codex（`gpt-6.3-astra` / `ultra` / `fast`）跨模型源码深度复核**，对每一个页面、工作台子视图、浮动面板、模态弹窗与原生系统交互层进行全量诊断，输出一份**可直接指导工程落地的零回归设计规范**。
>
> **第一设计原则**：对于数据库桌面客户端，最高优先级的设计品质并非视觉装饰，而是**让用户在同时面对多个生产库、几十个 Tab、多级 SSH 链路和海量数据时，始终准确知道自己连接在哪里、正在操作什么、操作会造成什么后果，以及怎样安全退出**。
>
> **零缩水铁律**：所有重设计严格不缩水任何业务能力与安全护栏（TOFU / MITM 硬拒绝、应用只读保护、写操作与高危确认、`secrets.enc` 隔离、BYOK AI 零行数据隔离、手输确认令牌、Data Diff 1 万行与显式主键边界、官方备份零回退、Quick Chart 纯内联 SVG 导出契约）。

---

## §1 执行摘要与核心问题清单（Executive Summary）

### 1.1 产品灵魂与现状落差

`tiny-sql` 拥有极具差异化的产品灵魂——**将多级 SSH 跳板机从传统客户端里的「雾中一根管子」变成「可观测的路由器」**，并在安全工程与专业能力上达到极高完整度（N 跳拓扑 RTT、自有 `known_hosts.json` TOFU、Argon2id 主密码加密、MySQL / PostgreSQL / SQLite 三方言、主键级安全编辑、Data Diff、Quick Chart 与隐私优先 BYOK AI）。

对照真实源码深度走查后，现状存在两类需要分层治理的核心问题：

1. **视觉与空间体验的四大全局症结**
   - **纵向栏位层层叠加**：在 `1280×800` 默认窗口下，原生厚标题栏 + 连接顶栏（`schema-browser.tsx:602`）+ 常驻 `96px` 拓扑画布（`topology-graph.tsx:62,158`）+ 全宽 `size-6` 无字工作区图标栏（`schema-browser.tsx:688`）+ 文件夹卡舌 Tab 栏（`schema-browser.tsx:979`），再叠加 SQL 编辑器 11 按钮动作栏（或表浏览模式的筛选栏与分页栏，两者按 `activeTab.browse` 互斥渲染），视觉边框密集切分屏幕，违背 Apple HIG **Deference（界面退让，内容优先）**。
   - **横向双固定侧栏刚性锁死**：`ConnectionSidebar` 写死 `w-72`（`288px`），对象树写死 `w-80`（`320px`），合计 `608px` 不可折叠不可调宽；在默认 `1280px` 窗口下主画布名义仅剩 `672px`，在最小窗口 `900×600` 下仅剩 **`292px`**。
   - **设计系统与控件碎片化**：`src/app/globals.css` 已配置完整 shadcn/ui OKLCH 语义变量，但大量业务组件直接硬编码 `neutral-*`、`blue-600`、`amber-500`、`emerald-600`；`src/components/ui/` 仅 5 个基础组件，缺少共享 `Input` / `Select` / `Switch` / `Badge` / `Popover`，导致分段切换器分裂出 4 种样式（甚至 `result-table.tsx:74-101` 同一切换器左灰右蓝）、方框 Checkbox 冒充 `role="switch"`、手搓 CSS 渐变方块图标（`schema-browser.tsx:1766-1799`）与 `lucide-react` 图标、手写 `icons.tsx` SVG 及裸字符 `▾ / ▸ / ● / ✕ / ⤼` 混杂。
   - **暗色模式材质断层**：`globals.css:117` 将暗色 `--background` 设为暖炭黑 `#181818`，但 `result-table.tsx` / `editable-table.tsx` 暗色行底线用 `dark:border-neutral-900`（`#171717`）导致网格线近乎隐形；`src/lib/quick-chart.ts:620-626` 暗色 SVG 背景硬编码冷蓝黑 `#0f172a` 撞色；`public/logo.svg` 主底块 `#111827` 在暗色侧栏失焦。

2. **空间重构示意（名义布局结构对比，具体像素收益以实机窗口测量为准）**

```mermaid
flowchart LR
  subgraph Before["现状布局 (固定双侧栏 + 多重边框堆叠)"]
    B1["系统标题栏 + 连接顶栏 + 96px 拓扑 + 全宽图标栏"]
    B2["固定 288px 连接侧栏 + 固定 320px 对象树 (共 608px)"]
    B3["1280px 下主区 672px / 900px 下主区仅 292px"]
    B1 --> B2 --> B3
  end
  subgraph After["Apple HIG 重设计布局 (Split View + Unified Toolbar)"]
    A1["Overlay 统一顶栏 (固定交通灯安全区 + 持久连接身份 + 居中工作区)"]
    A2["34px 拓扑紧凑脉冲条 (支持自动紧凑/始终展开/手动紧凑)"]
    A3["可折叠/可调宽双侧栏 + 紧凑/标准双密度模式"]
    A4["按主区最小宽度自适应收纳与覆盖抽屉 (900x600 全可达)"]
    A1 --> A2 --> A3 --> A4
  end
```

### 1.2 必须优先治理的 P0 级架构与安全缺陷（含源码级核验）

经设计与 Codex 跨模型源码交叉复核，以下 **6 项 P0 级问题** 必须在视觉全面铺开之前优先修稳（防止美观外壳掩盖数据误写、并发错位或敏感信息泄露）：

| 编号 | 级别 | 问题简称 | 真实源码证据 | 必须落实的根治要求 |
|---|---|---|---|---|
| **P0-01** | P0 | **表格 Tab 与全局库/Schema 未强绑定** | `session-store.ts:109` (`BrowseState` 缺 `database`/`schema`)、`L1384` (仅按表名去重)、`L1754` (提交读全局 `selectedDb`/`selectedSchema`)、`query.rs:267` | 建立 `OperationTarget { connectionId, runtimeSessionId, driver, database, schema, table }`；表格 Tab 按完整目标去重与提交，分离“SQL 实际执行环境 / 对象树选中项 / 待切库提示”，目标变化后旧预览与确认自动失效 |
| **P0-02** | P0 | **对比台异步在途请求未随目标切换失效** | `data-diff-view.tsx:217,284,331`、`compare-view.tsx:126,591` | 任意连接/库/Schema/表/方向/模式变更（含一键 `A ⇄ B` 互换）必须**递增请求代次作废在途结果**、清空差异/选择/预览/手输令牌、重算目标只读态；执行期锁定目标，禁止相同源表与目标表，结果与同步共用同一已确认快照 |
| **P0-03** | P0 | **模态层级冲突与单一确认槽位覆盖风险** | `connection-dialogs.tsx:225` (`z-[60]`)、`ui/alert-dialog.tsx:39` (`z-50`)、`security-dialogs.tsx:34,135`、`confirm-store.ts:19` | 废弃手写 `Overlay`；建立**统一模态宿主 + FIFO 确认队列**（含请求 ID 防重复回填与失效取消），解决 `z-[60]` 遮挡 `z-50` 确认框隐患及并发确认覆盖悬空 Promise 问题，并完善焦点循环与关闭归还 |
| **P0-04** | P0 | **主密码重置说明遗漏实际删除项 & 锁屏遮蔽不足** | `src-tauri/src/security.rs:419` (`reset_all` 删连接/`secrets.enc`/历史/收藏/元信息)、`commands/security.rs:60` | 重置确认明确告知永久删除：**已保存连接、SSH 口令、SQL 收藏、SQL 执行历史与 AI API Key**（且明确说明已打开会话行为）；区分“立即锁定 / 关闭主密码（删 SSH passphrase 但保留 AI Key）/ 重置 / 恢复默认设置”；锁屏使用**不透明隐私背景**并彻底阻断背景焦点与快捷键 |
| **P0-05** | P0 | **权限页建号 SQL 含明文密码进确认框与执行历史** | `src/lib/privilege.ts:24`、`privilege-view.tsx:80`、`commands/query.rs:316`、`history-panel.tsx:86` | 凭证类 SQL（含 `IDENTIFIED BY` 等）在确认框采用**密码脱敏预览**（如 `IDENTIFIED BY '********'`），执行历史对敏感语句做排除或脱敏，严禁密码进 Toast/报错/可复制诊断信息 |
| **P0-06** | P0 | **未提交编辑与脏状态离开保护存在遗漏路径** | `browse-view.tsx:143,166,242`（退出编辑态保留草稿后 `confirmIfDirty` 直接放行；筛选框 `Enter` 绕过确认） | 建立统一离开前脏数据守卫（以真实未提交修改/未保存 SQL/运行中查询/未提交事务为依据，而非仅看 `editMode` 开关），覆盖翻页、排序、Enter 筛选、刷新、切库/Schema、关 Tab、切/断/删连接、改只读、关闭窗口与更新重启 |

### 1.3 源码核查出的 P1 级视觉与交互缺陷

| 级别 | 缺陷简称 | 真实源码证据 | 修正方案 |
|---|---|---|---|
| **P1** | 确认框吞掉 `\n` 换行且无长 SQL 滚动区 | `confirm-dialog.tsx:32`、`ui/alert-dialog.tsx:146`、`backup-dialog.tsx:102,150` | 改为“固定目标摘要 + `whitespace-pre-line` 独立可滚动 SQL/详情区 + 固定底栏”，默认聚焦取消按钮 |
| **P1** | CSV 宽表映射撑破视口 & 刷新职责分散 | `import-csv-dialog.tsx:143,184`、`browse-view.tsx:582` | 列映射表加 `max-h-[42vh] overflow-y-auto` + 吸顶表头；**注意 `import-csv-dialog.tsx:143` 已主动调 `browseRefresh(activeTabId)`**，不可再在 `browse-view` 重复刷新，应将刷新职责收口一处并绑定发起导入的原始 `tabId` |
| **P1** | 手搓浮层点击外部 / `Esc` 不关闭 | `schema-browser.tsx:1060-1148` | `文件` / `收藏` / `历史` 全面接入 Radix `DropdownMenu` / `Popover` |
| **P1** | 跨栏报错错位 & 搜索推挤布局抖动 | `schema-browser.tsx:432,800,816,1470` | 常驻 24px 底部状态栏就近承接反馈；对象搜索升级为绝对定位浮层 |
| **P1** | 改表误锁已有非主键列改名 | `alter-table-dialog.tsx:265-275` (`disabled={existing \|\| saving}`) | 修正为 `disabled={saving \|\| (existing && primary)}`（避免新增列输入同名时被 `isPrimary()` 误锁），同步保留 MySQL 8+ `RENAME COLUMN` / 5.7 `CHANGE COLUMN` 逻辑 |
| **P1** | 浏览切「结构」仍留筛选分页 & 冻结列断色 | `browse-view.tsx:209,516`、`editable-table.tsx:160` | 结构视图隐藏数据筛选与分页器；修正编辑表格冻结序号列背景继承与单元格脏标 |
| **P1** | 权限页无选中高亮 & 跨方言穿帮 | `privilege-view.tsx:62,114-130` | 补齐左侧选中高亮态；修复 PG 模式下右侧穿帮显示「选择账号查看 SHOW GRANTS」；为 SQLite 补齐专属嵌入式空状态（现有已走 `translateError`，非裸底层错误） |

---

## §2 Apple HIG × tiny-sql 设计系统规范重构（Design System Foundations）

### 2.1 窗口外壳、持久连接身份与响应式密度

#### A. macOS Overlay 标题栏实施规范（严格按 Tauri v2 能力与 Apple HIG 落地）
1. **权限与降级前置**：启用 `titleBarStyle: "Overlay"` 与 `hiddenTitle: true`（同步修正 `src/app/layout.tsx:9` 旧描述覆盖 MySQL / PostgreSQL / SQLite）前，须核对 `src-tauri/capabilities/default.json` 权限（当前仅含 `core:default`，需按 Tauri v2 官方窗口定制规范补齐显式 `core:window:allow-start-dragging` 等窗口拖拽能力）；并在遇到平台异常或交通灯偏移时提供恢复系统原生标题栏的降级开关。
2. **独立于侧栏的窗口级交通灯安全区**：红黄绿按钮安全区（约 `76px`）必须绑定在**最顶层窗口壳层**，而非连接侧栏内部——确保无论连接侧栏收起、欢迎页还是锁屏态，任何交互胶囊都不会撞入交通灯热区。
3. **纯净拖拽留白与系统行为尊重**：所有按钮、分段控件、输入框、Tab 与分隔线必须排除 `data-tauri-drag-region`；**严禁自行硬编码标题栏双击最大化**，尊重 macOS 系统设置（缩放 / 填充 / 最小化 / 无动作）；Windows / Linux 自动沿用标准窗口装饰。

```text
┌────────────────────────────────────────────────────────────────────┐
│ ● ● ● │ 折叠 │ 连接身份胶囊 (生产 · payment-prod · 只读) │ 拖拽留白 │ 浏览|关系|对比|权限 │ 重连 断开 │
├────────────────────────────────────────────────────────────────────┤
│  本机 ── 12ms ── 第1跳 ── 48ms ── 第2跳 ── 69ms ── PostgreSQL     [展开] │
├──────────────┬──────────────┬──────────────────────────────────────┤
│  连接列表     │  数据库对象   │  SQL Tab / Table Tab                 │
│  (可折叠调宽) │  (可折叠调宽) │          核心数据与代码工作区          │
├──────────────┴──────────────┴──────────────────────────────────────┤
│  实际会话目标: payment-prod / finance.public.orders    任务状态 · 统计 │
└────────────────────────────────────────────────────────────────────┘
```

#### B. 全局持久连接身份（Persistent Connection Identity）
将 `tiny-sql` 最核心的多跳连接与防连错心智提升为全局一致的身份头组件，贯穿 Unified Toolbar、结构对比、Data Diff、备份恢复、DDL 与权限确认弹窗（即使双侧栏全部收起，依然清晰可见）：
- 构成：`[生产/预发/开发 完整文字胶囊]` + `连接名` + `驱动 · 当前实际库/Schema` + `[应用只读 文字徽章]` + `SSH×N` + 实时延迟（`tabular-nums`）；
- **安全规范**：生产环境**永远保留「生产」完整文字**，不得缩成单个红点；「应用只读」明确提示为客户端写保护，绝不误导为数据库账号本身具备只读权限。

#### C. 生产力密度双模式与最小窗口（`900×600`）响应式预算

经过名义宽度精确核算，单靠双侧栏从 `608px` 缩窄至 `512px`，在 `1280px` 默认窗下主区名义宽度从 `672px` 增至 `768px`（**约 +14.3%**）；而在最小窗口 `900×600` 下若同时开启双侧栏与 `320px` 右侧内联 Inspector，主区会暴跌至 `68px`！因此必须建立明确的**双密度与主区响应式规则**：

| 维度 | 紧凑模式（推荐高密度默认） | 标准模式（舒适留白） |
|---|---:|---:|
| 表格行高 / 对象树行高 | `24px`（保住高密度同屏行数） | `28px` |
| 工具栏 / 表单控件高度 | `26~28px` | `30~32px` |
| 数据表格字号 | `12px` | `13px` |
| 拓扑默认模式 | 自动紧凑（`34px`） | 自动紧凑（支持一键固定展开） |

**主工作区最小可用宽度响应式策略（初始设计参数，待实机验证微调）**：
- 主区宽 `< 560px`：优先将低频工具按钮（导出、导入、格式化等）收纳进溢出菜单；
- 主区宽 `< 480px`：右侧 `CellInspector` 自动切换为**浮动覆盖式抽屉**（Overlay Drawer），不再挤占表格列宽；
- 窗宽 `< 1040px`（含 `900×600` 最小窗口）：默认优先自动收起一级连接侧栏（顶栏保留持久连接身份切换入口），设置窗采用 `max-h-[min(540px,86vh)]` 弹性上限；
- **永不收纳清单**：生产环境标、应用只读标、事务进行中状态、查询运行中的「取消」按钮在任何窗宽下绝对保持常驻可见。

### 2.2 克制材质、可访问色彩（WCAG AA）与 Alpha Hairline Token

沿用 `<html class="dark">` + `@custom-variant dark`（严禁回退 `prefers-color-scheme` 媒体查询），**克制使用毛玻璃与动效**——数据网格、SQL 编辑器、DDL 代码预览一律采用纯净不透明底色，毛玻璃（`backdrop-blur-xl`）仅用于短暂浮层（`⌘K`、Popover、浮动胶囊），且主密码锁屏必须采用**不透明背景**确保彻底隐私遮蔽。

| 语义角色 | CSS Token | 浅色模式（Light） | 深色模式（Dark） | 对比度与使用铁律 |
|---|---|---|---|---|
| **侧栏层** | `--sidebar` | `#F5F5F7` | `#1E1E20` | 连接侧栏、对象树、设置左栏，柔和区分主画布 |
| **主画布层** | `--background` | `#FFFFFF` | `#161618` | SQL 编辑器、数据表、对比/ER 不透明内容基底 |
| **卡片层** | `--card` | `#FFFFFF` | `#232326` | 分组表单卡片、ER 卡片、结构卡片 |
| **浮层毛玻璃** | `--popover` | `rgba(255,255,255,0.90)` | `rgba(36,36,39,0.92)` | 仅用于短时浮层，支持系统「减少透明度」时自动退回实心不透明 |
| **全局极细线** | `--border` | `rgba(0,0,0,0.08)` | `rgba(255,255,255,0.09)` | 统一 Alpha Hairline，替代硬编码 `neutral-200/800` |
| **表格网格线** | `--grid-border` | `rgba(0,0,0,0.05)` | `rgba(255,255,255,0.06)` | 根治 `#181818` vs `#171717` 暗色表格线隐形问题 |
| **主按钮强调色** | `--primary` | **`#0064D1`** | **`#0A84FF`** | **WCAG AA 修正**：浅色 `#007AFF` 配白字仅 4.02:1（低于 4.5:1），主按钮底色加深至 `#0064D1`（~5.61:1）；图标与高亮描边可用 `#007AFF` |
| **状态语义色** | `--env-prod` / `staging` / `dev` / `success` | `#D70015` / `#B25000` / `#0071A4` / `#248A3D` | `#FF453A` / `#FF9F0A` / `#64D2FF` / `#30D158` | 搭配 10%~15% 微透底色与完整文字语义；正常在线用静态绿点，**仅连接中/执行中用轻量动效**，故障态用稳定醒目标识避免刺眼持续闪烁 |

### 2.3 排版、Lucide 图标与精准控件职责体系

- **字体与数字**：系统无衬线 `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif`，等宽 `"SF Mono", ui-monospace, Menlo, Consolas, monospace`。所有延迟 RTT、行数、页码、缩放比、行号与时间戳强制 `tabular-nums`。
- **Lucide 图标统一与零 Emoji 铁律**：全站 100% 使用 `lucide-react`（描边 `1.75`），**界面全程严禁出现任何 Emoji**；清理 `src/components/icons.tsx` 重复手写 SVG 与 `schema-browser.tsx:1766-1799` 手搓 CSS 渐变方块；映射对象图标为 `DatabaseIcon`、`LayersIcon`、`Table2Icon`、`EyeIcon`（View）、`Columns3Icon`、`KeyRoundIcon`、`ListTreeIcon`、`Link2Icon`、`ChevronRightIcon`。
- **拒绝“万物皆胶囊”：建立清晰控件语义分工**（共享样式系统，但绝不强行改变原有语义 DOM 角色以免破坏无障碍与单测）：

| 控件类型 | 适用场景 | 严禁滥用场景 |
|---|---|---|
| **Segmented Control** | 2~4 个同级互斥视图切换（工作区、数据/结构、对比三模式、连接四分页） | 严禁用作多文档 Tab 或多选开关 |
| **Tabs** | 独立持久化文档上下文（多 SQL/表浏览 Tab） | 严禁用作 3 行静态 SQL 的短表单分页 |
| **Switch** | 立即生效的独立布尔偏好（自动检查更新、AI 总开关、写操作确认、应用只读） | 严禁用于需要多选批量勾选的列表 |
| **Checkbox** | 多项批量勾选（连接分享多选、Data Diff 同步勾选、Quick Chart 多指标列、表格可空/主键） | 严禁冒充设置页 `role="switch"` 开关 |
| **Badge（静态）** | 不可点击的状态身份（`生产`、`应用只读`、`TX`、`VIEW`、`PK`） | 不可点击徽章不得配悬停按钮底色误导点击 |
| **Menu / Popover** | 低频动作、空间不足时溢出命令、文件/收藏/历史浮层 | 高频核心动作（执行、取消、提交）不可藏入二级菜单 |

### 2.4 统一模态宿主、全局确认队列与快捷键分发体系

1. **统一模态宿主与 FIFO 确认队列（根治 P0-03）**
   - 废弃 `connection-dialogs.tsx:225` 手写 `Overlay`，全站模态统一交由 `ModalHost` 协调 Radix Portal、焦点陷阱、焦点的保存与归还：
     - 常规业务 Sheet（`z-50`）→ 连接期安全队列 `TofuDialog` / `PassphraseDialog`（`z-[60]`，暂停底层 Sheet 焦点管理）→ 不透明全屏主密码锁屏 `UnlockDialog`（`z-[65]`，阻断一切底层工作区与弹窗输入）→ 全局最高优先级 `ConfirmDialog`（`z-[70]`，锁屏内仅允许重置确认显示在其上）。
   - 改造 `src/stores/confirm-store.ts`：由单槽 `current` 升级为 **FIFO 确认队列 + 请求唯一 ID**，防止并发确认覆盖前序 Promise 导致永久挂起；确认关闭按 ID 仅结算一次，失效上下文（如连接关闭）自动结算 `false`。
   - **Apple HIG 危险确认规范**：破坏性确认默认聚焦「取消」（绝不直接绑定裸 `Return` 触发销毁），固定展示目标连接/环境/库/Schema/表摘要、独立可滚动的 `whitespace-pre-line` SQL/详情区（超长 DML 支持折叠展开）、底栏明确后果动词（如 `同步 168 行` / `永久删除并重置`）。

2. **全局统一快捷键分发器（根治快捷键冲突）**
   建立统一 `shortcut-manager`（统一处理 `event.isComposing` 中文输入法合成、`defaultPrevented`、`repeat` 与**精确修饰键组合**），按严格优先级逐级分发：
   `锁屏与安全确认 > 当前模态弹窗 > Popover/IME/CodeMirror 补全 > 当前聚焦组件 > 当前工作区 > 应用级命令`。

   | 快捷键 | 历史/潜在冲突 | 最终规范方案 |
   |---|---|---|
   | **侧栏折叠** | 初稿拟用 `⌃⌘S` 会命中 `schema-browser.tsx:256` 宽松的 `metaKey \|\| ctrlKey && key === "s"` 保存 SQL！ | ① 修复 `⌘S` / `⌘O` 精确校验 `!event.ctrlKey && !event.altKey`（macOS）；② 侧栏折叠推荐 **`⌥⌘S`（一级连接侧栏）** 与 **`⌥⌘B` / `⌘\`（二级对象树）**，彻底避开 `⌘S` 保存与 `⌘0` WebView/画布缩放惯例 |
   | **`⌘K` / `Ctrl+K`** | `Ctrl+K` 在 macOS CodeMirror 默认删至行尾 | 明确产品取舍：延续当前捕获阶段 `⌘K` 打开快速切换（macOS 优先绑定 `metaKey` 保留编辑器 `Ctrl+K` 删行，Windows/Linux 用 `ctrlKey`），锁屏或模态阻塞时禁用 |
   | **`⌘I` / `⌘↩`** | CodeMirror 内置绑定竞争 | 保持 `Prec.high` 优先级：`⌘↩` 执行光标语句/选区；AI 禁用时 `⌘I` 放行不做无响应吞键 |
   | **`⌘W` / `⌘,`** | macOS 原生关闭窗口 vs 设置/Tab | `⌘,` 在锁屏或安全弹窗期间禁止抢焦点；`⌘W` 优先关闭当前可关闭弹窗或活跃 Tab（触发未保存保护） |
   | **`⌘C`** | 单元格复制 vs 文本选中 | 仅当数据网格获焦且 `window.getSelection()?.isCollapsed` 为真时接管复制当前单元格原值 |
   | **`Esc`** | 多组件同时响应 | 严格消费最高层浮层（IME → 补全/Popover → 代理草稿回滚 → 当前弹窗/拒绝 TOFU），逐层向上不穿透 |

### 2.5 无障碍可访问性（a11y / VoiceOver / WCAG）与交互热区规范

补齐桌面专业应用的无障碍基线（遵循 Apple HIG Accessibility 与 WCAG 2.2 AA）：
- **可访问名称与语义角色**：所有纯图标按钮提供准确 `aria-label` 与 Tooltip；命令面板实现 `combobox` / `listbox` / `aria-activedescendant` 与结果数播报；对象树实现 `tree` / `treeitem` 方向键展开收起与 `Enter` 激活；拖拽分隔条标明 `role="separator"`、`aria-orientation` 与键盘调宽；通知与报错区分 `aria-live="polite"`（成功/状态）与 `aria-live="assertive"`（错误/断链）。
- **数据网格与图形视图键盘可达**：数据表格提供单一主要 Tab 入口 + 方向键游标移动 + `Enter` / `F2` 触发编辑（编辑中键盘支持置 `NULL`、取消与撤销）；Quick Chart 提供系列数据摘要及“切换回表格视图”无障碍等价入口；ER 画布提供键盘可达的表与外键关系清单替代视图。
- **点击命中热区（Hit Target）**：遵照 Apple HIG macOS 建议（常规 `28×28pt`、最小 `20×20pt`，实机按 WKWebView CSS 像素验收），`18px` Switch、表展开箭头、`4px` 分隔线等允许视觉精巧，但必须通过透明外扩 Padding / 伪元素保证实际命中热区不小于 `24×24px`（分隔线隐形热区 ≥ `10px`）。
- **系统辅助偏好响应**：全面尊重 `prefers-reduced-motion: reduce`（关闭过渡与脉冲动画）、`prefers-reduced-transparency: reduce`（毛玻璃自动退回实心高对比底色）与 `prefers-contrast: more`（加强边框与文字对比度）。

---

## §3 逐页面、逐视图、逐弹窗深度评审与重设计方案

全量覆盖 **6 大模块、27 个界面单元（45 个组件文件）+ 第 7 节系统交互层与临时浮层全态规范**。

---

### 模块一：应用外壳、连接侧栏与全局快速导航

#### 1.1 主窗口外壳与未连接 Onboarding 欢迎台（`src/app/page.tsx`）

- **现状与痛点**：`page.tsx:194-286` 为固定两栏，未连接时右侧仅有一行灰字（L278），缺乏首次引导、初始化态、自动连接失败态及打断自动连接的状态表达。
- **Apple 风格重设计方案**：
  - 全状态覆盖欢迎台：区分 **初始化加载骨架**、**无保存连接首次引导**（品牌标 + 3 枚轻卡片：`PlusIcon 新建连接`、`FileInputIcon 从 ~/.ssh/config 导入`、`SearchIcon 快速切换 ⌘K`）、**有连接未打开态**（展示排首/常用 3 条连接卡片供快捷直连）与 **自动连接进度/中断提示条**（清晰展示正在自动连接哪一条及支持一键停止）。
- **零缩水核对点**：保留 `securityStatus === "locked"` 时禁止拉取连接/收藏与拦截 `⌘K`、保留 `useAutoConnect()` 顺序打开及遇 passphrase/报错即停逻辑。

#### 1.2 左侧连接管理侧栏（`src/components/connection-sidebar.tsx` + `public/logo.svg`）

- **现状与痛点**：固定 `w-72` 不可折不可调；顶栏挤入 Logo 与 4 按钮；`logo.svg` `#111827` 主块在暗色底失焦；列表行满宽加横线，难以清晰区分「单机选中」「当前激活会话」「后台已打开会话（供对比台使用）」「连接中」「断开」五种状态。
- **Apple 风格重设计方案**：
  - 采用 `bg-sidebar` 材质，支持可折叠与拖拽调宽；暗色自适应改造 `logo.svg`（加柔和描边或双色适配）；
  - 顶栏精简为品牌标识 + `PlusIcon 新建`，下方置精致 `SearchIcon 快速跳转… ⌘K` 触发框；底部固定 `h-9` 工具条收纳「主密码安全状态」「加密分享」「应用设置 `SettingsIcon`」；
  - 列表行改为 Finder 圆角悬浮胶囊（`mx-2 my-0.5 rounded-lg`），精准区分 5 种会话视觉态（后台已打开会话以柔和翠绿空心/微点标识，当前活跃会话为实心绿点 + 侧栏选中底色，连接中带微 Spinner，断开/失败带清晰提示）；保留长连接名省略与完整 Tooltip、空分组友好态、拖拽失败乐观回滚报错提示；
  - 右键菜单完整保留现有 **8 项**操作（连接 / 断开连接 / 重连 / 进入命令列界面 / 新建数据库 / 编辑连接 / 复制连接 / 删除连接），统一补齐 `lucide-react` 左侧微图标与分组分隔线。
- **零缩水核对点**：**严守 `useDragSort` pointer 事件机制与 `data-drag-id` / `data-drag-group`**（防 Tauri HTML5 文件拖放冲突），保留单层分组折叠持久化与组内拖拽排序。

#### 1.3 全局快速切换面板 `⌘K`（`src/components/command-palette.tsx`）

- **现状与痛点**：垂直居中导致结果行数增减时窗口上下跳动；缺少搜索图标、类型分组头与键盘提示；未覆盖「未连接时搜索收藏」「结果变少时焦点越界」「打开 `SnippetParamDialog` 后焦点归还」等边界态。
- **Apple 风格重设计方案**：
  - Spotlight / Raycast 悬浮舱，固定锚定 `top-[16vh]`、`sm:max-w-xl rounded-2xl backdrop-blur-2xl`；顶部 `48px` 搜索框配 `SearchIcon` 与 `Esc` 键帽；
  - 列表清晰分出 `连接` / `当前库表` / `SQL 收藏` 分组（同步维护 `activeIndex` 越界钳位与 `aria-activedescendant`），未连接时挑选收藏自动提示需先打开连接；底部 `32px` 快捷键指引栏；唤起填参弹窗关闭后焦点正确归还。
- **零缩水核对点**：保留捕获阶段拦截与锁定态禁用、保留 `searchPaletteItems` 匹配与 `:param` 填参联动。

---

### 模块二：会话 Unified Toolbar 与多跳 SSH 拓扑可观测栏

#### 2.1 会话 Unified Toolbar 与告警横幅（`src/components/schema-browser.tsx` L601-796）

- **现状与痛点**：连接顶栏与全宽 `size-6` 无字图标栏上下分离；未区分“当前 SQL 实际执行库”与“对象树选中库”；多个异常（如断链 + PG 待切库）并存时堆叠混乱。
- **Apple 风格重设计方案**：
  - **统一顶栏（与 Overlay 交通灯安全区协同）**：左侧呈现「全局持久连接身份胶囊」（完整环境文字 + 连接名 + 驱动/当前实际库 + 只读文字标 + 静态在线点/连接中微动效）；居中为图标+中文双显 Apple Segmented Control `浏览 | 关系图 | 对比 | 权限`（热区 ≥ `28px`）；右侧为拓扑展开开关 + `RotateCwIcon 重连` + `UnplugIcon 断开`；
  - **统一告警堆叠区**：`lostHops`、`errorMsg`、`pendingDbSwitch` 采用紧凑柔和 Callout 条有序展示（支持并发存在时不挤压崩溃）；触发 `error.ssh.host_key_mismatch` 时，提供「前往设置 → 信任主机」只读跳转按钮，**严禁提供任何一键忽略或覆盖按钮**。
- **零缩水核对点**：保留 `connecting` 态按钮禁用、`lostHops` 跳号（`h + 1`）精确提示与 `立即重连` 按钮文案（兼容单测）、保留 PG `switchDatabase()` 切库流。

#### 2.2 多跳 SSH 拓扑可观测栏（`src/components/topology-graph.tsx`）

- **现状与痛点**：常驻 `96px` 占用垂直空间；错误归因仅藏在原生 `title` 悬停延迟里；直连、SQLite、RTT 未测量、不可用、**连接正常但 RTT 超时**、无法归因跳点等状态层次不够鲜明。
- **Apple 风格重设计方案（稳定优先的三模式渐进展示）**：
  - **提供三种明确模式**：`自动紧凑`（默认）、`始终展开`、`手动紧凑`（**严禁鼠标悬停自动展开画布**，防止鼠标划过顶部导致下方编辑器和表格突然下移！）；
  - **紧凑模式（`34px` 单行链路条）**：清晰呈现 `[LaptopIcon 本机] ── 12ms ── [第1跳] ── 48ms ── [DatabaseIcon MySQL]`；直连仅展示 `本机 → DB`，SQLite 展示 `本机 → 本地文件`；精准区分 4 种观测态：**SSH 跳累计 RTT**、**DB `SELECT 1` 累计 RTT**、**连接正常但 RTT 超时（琥珀微标「超时」）** 与 **节点断开/失败（绯红标）**；
  - **展开诊断画布**：点击展开或在首次连接/出现断链报错时自动展开一次（且尊重用户主动收起偏好）；故障节点直接以稳定清晰的中文错误归因卡片呈现（绝不在事件尚未绑定到具体跳点前把未知连接失败错标到数据库节点！）。
- **零缩水与单测迁移说明**：独立 `<TopologyGraph />` 组件仍完整保留纯 CSS 布局、`data-testid="topology-canvas"` / `topology-canvas-content`、pointer/wheel 平移与延迟 `title` 契约；引入折叠外层容器时同步为外层补齐展开/折叠/自动展开单测，不破坏原有单测断言。

---

### 模块三：对象树、多 Tab SQL 查询工作台与 AI / 收藏 / 历史套件

#### 3.1 数据库对象树与浮层化即时搜索（`src/components/schema-browser.tsx` L799-974, L1519-1799）

- **现状与痛点**：写死 `w-80`；5 个对象操作散落在外部全宽栏；搜索结果 `max-h-56` 在文档流内猛推整棵树；`12px` 裸箭头难点击；未明确覆盖元数据加载失败重试、缓存过期、重名表与无权限状态；单击展开库 vs 双击切库易混淆。
- **Apple 风格重设计方案**：
  - **侧栏专属两行紧凑顶栏**（适配收窄到 `220px` 时绝不溢出）：第一行全宽搜索框（输入后以绝对定位毛玻璃浮层展示匹配，零推挤树结构，标注「仅搜索已加载范围」）；第二行精巧收纳 5 个对象操作（`PlusIcon` 新建表、`CopyIcon` 复制表、`UploadIcon` 导入 SQL、`DatabaseBackupIcon` 官方备份、`RefreshCwIcon` 刷新，均保留原 `aria-label` 与 Tooltip，窄宽时后两项可折叠进 `⋯`）；
  - **语义清晰的 Finder 树**：全部替换为 Lucide 线性图标（同时保留列主键 `PRI` 文字标记满足单测与直觉）；表展开箭头扩大交互热区至 `24×24px` 配旋转 `ChevronRightIcon`；**激活库 / Schema 与当前树展开项清晰区隔**（激活项带左侧主色竖条与微底色，悬停其他库显露「切换为当前」微按钮，完整保留单击展开 / 双击切库）；元数据加载失败时就地提供错误说明与「重试」按钮。
- **零缩水核对点**：保留 `db.temporary`、PG `db.isCurrent`、`schema.isDefault`、`VIEW` 徽章、列/索引/约束全部元数据展示与按钮禁用护栏。

#### 3.2 多查询 Tab 栏与文件/收藏/历史 Popover（`src/components/schema-browser.tsx` L979-1149）

- **现状与痛点**：三面描边老式卡舌；手搓浮层点外部与 `Esc` 不关；缺乏重复打开同文件去重、多脏 Tab 切换提醒及关闭窗口保护。
- **Apple 风格重设计方案**：
  - `36px` 扁平胶囊 Tab 条，激活卡片微阴影，关闭按钮悬停/激活淡入；三态标识精简清晰（运行中蓝色微动效、未保存琥珀点、事务进行中独立 `TX` 紫标）；表浏览 Tab 悬停 Tooltip 显示完整 `OperationTarget`（`database.[schema.]table`），杜绝跨库同名表混淆；
  - `文件`（`FolderOpenIcon`）、`收藏`（`BookmarkIcon`）、`历史`（`HistoryIcon`）全面接入 Radix `DropdownMenu` / `Popover`，并建立**统一防覆盖规则**（回填 SQL 时若当前为表浏览 Tab 自动定位/新建 SQL Tab；若当前 SQL 未保存提供「新建 Tab」或「覆盖当前」安全选择；异步操作返回绝不抢占用户已切走的新 Tab）。
- **零缩水核对点**：保留单 Tab 关闭四重确认，并向上补齐至连接断开、重连、删连接、窗口关闭与更新重启的全生命周期保护（P0-06）。

#### 3.3 SQL 编辑器、拖拽分隔条与渐进式动作栏（`sql-code-editor.tsx` + `schema-browser.tsx` L1151-1381）

- **现状与痛点**：`p-3` 盒中盒浪费空间；行号灰底硬实线；11 个矩形文字框线按钮平铺；底部状态栏条件渲染跳高；错误提示 `dumpMsg` 跨栏刷到左树顶部；忽略了 CodeMirror 自带搜索替换面板、Lint 诊断浮层与中文 IME 的视觉和键盘协调。
- **Apple 风格重设计方案**：
  - **Edge-to-Edge 无框编辑器**：去盒中盒外框，透明融合行号区（`tabular-nums`）；统一美化 CodeMirror 全部自有浮层——`.cm-tooltip-autocomplete` 补全列表、`.cm-panel.cm-search` 搜索替换条、`.cm-tooltip-lint` 诊断提示框均对齐全局圆角卡片与焦点样式，且与 Radix 弹窗层级不互抢；
  - **三组清晰动作栏（`38px`）**：
    1. 左主执行组：`[PlayIcon 执行 ⌘↩]`（运行中平滑切换为醒目 `[SquareIcon 取消]` + 微指示器，同时展示「取消中…」过渡态）+ `[PlayIcon 全部]`；
    2. 中辅助组：`[WandSparklesIcon 格式化]`、`[RouteIcon 解释]`、`[GaugeIcon ANALYZE]`、`[SparklesIcon AI 助手 ⌘I]`（仅 `aiEnabled` 渲染）；
    3. 右事务与导出组：`[ShieldIcon 开始事务]`（开启后变形为醒目 `[● 事务进行中  提交 | 回滚]`，在应用只读态下前端同步禁用与后端对齐）+ `[DownloadIcon 导出 ▾]` 下拉菜单（CSV / Excel，清晰说明导出会按 10 万行上限重新执行查询）；
  - **常驻 `24px` 底部状态栏**：左侧固定展示当前可信上下文（实际会话库/Schema/表），右侧就近展示文件保存、导出进度与只读拦截提示，根除 `dumpMsg` 跨栏错位与切换抖动。
- **零缩水核对点**：保留 `Mod-Enter` 光标单句/选区、三方言自动补全与保守启发式 JOIN 补全、多语句写确认后端补弹重试、ANALYZE 强制危险确认、编辑器高度拖拽持久化与双击复位。

#### 3.4 多结果集子视图与 EXPLAIN 执行计划树（`schema-browser.tsx` L1406-1431, L1802-1893）

- **现状与痛点**：裸字符 `✕`、`⤼` 粗糙；EXPLAIN 缩进树缺少连接引导线，且未覆盖无法解析执行计划、无行结果、切 Tab 结果归属隔离等细节。
- **Apple 风格重设计方案**：多结果子 Tab 采用紧凑状态徽章（`CheckCircle2Icon` / `XCircleIcon` / `SkipForwardIcon` + 明确文字 Tooltip，支持 0 行成功态与部分跳过说明），底部子 SQL 支持一键复制；EXPLAIN 面板带柔和树形缩进线，危险节点（`全表扫描 / 额外排序 / 临时表 / 顺序扫描`）以琥珀微透徽章高亮，保留右上角 `SparklesIcon AI 索引优化建议` 与折叠控制。

#### 3.5 BYOK AI 内联副驾驶指令舱（`src/components/ai-inline-bar.tsx`）

- **现状与痛点**：整块蓝底框套三重白/灰框；原生输入框高度与 shadcn `Button size="sm"`（`28px`）错位；原提示“仅发送 DDL 与 SQL”不够严谨（实际 `ai-context.ts:152` 还包含需求描述、错误信息与 EXPLAIN 摘要）；缺少请求中切 Tab、修改上下文后旧预览自动失效的防错提示。
- **Apple 风格重设计方案**：
  - 升级为清爽克制的圆角卡片（`rounded-xl border bg-card shadow-md`），消除三层边框套娃；控件统一 `28px`（紧凑）/`32px`（标准）齐平；
  - 顶部显式呈现当前生效的 **`Provider · Model · Endpoint`** 胶囊与准确隐私说明：**「本功能不会自动发送查询结果行。发送内容可能包含当前 SQL、需求描述、报错信息、执行计划和表结构摘要，请在发送前检查其中的敏感信息」**；
  - 保留三模式切换、两步安全确认及原有精确按钮文案 **`预览发送上下文`** → **`确认发送`** → **`填入编辑器`**（直接兼容 `ai-context.test.ts` 单测且语义精确）；当切换 Tab、编辑 SQL 或切换模型时自动使旧上下文预览和旧结果失效。
- **零缩水核对点**：保留 `data-testid="ai-inline-bar"` / `ai-context-preview` / `ai-result-card`、默认关闭、零自动执行与未配置 Base URL/Model 提醒。

#### 3.6 SQL 收藏面板、参数填参弹窗与执行历史面板（`snippet-panel.tsx` + `snippet-param-dialog.tsx` + `history-panel.tsx`）

- **现状与痛点**：收藏面板用原生 `<select>` 切 3 个范围，每行 6 个元素挤在一起易误触编辑/删除；参数弹窗单引号规则藏在 placeholder；历史面板高仅 `288px` 且 100 条记录无搜索框。
- **Apple 风格重设计方案**：
  - **收藏面板（Radix Popover）**：三段切换器 `全部 | 当前连接 | 全局` 替代原生 `<select>`；默认展示标题、微标签与清晰 **`PlayIcon 运行`** 动作，低频 `编辑` / `删除` 改为悬停与键盘聚焦显现（拉开间距防误触）；表单草稿取消时若有修改加轻提醒；
  - **参数填参弹窗**：顶部常驻语法微提示（`InfoIcon 原样代入 SQL 文本，字符串请加单引号如 'abc'`），缺失参数时清晰提示，明确区分次级按钮 `填入编辑器` 与主按钮 `立即执行`（含只读与写确认护栏）；
  - **执行历史面板（Radix Popover）**：新增纯前端即时搜索框（过滤已拉取记录，零后端改动）；状态采用**语义圆点 + 清晰可见状态文字「成功 / 失败」**（既满足色盲无障碍，又 100% 兼容 `history-panel.test.tsx` 断言！），时间采用 `tabular-nums`；落实 P0-05 排除或脱敏凭证类 SQL；回填编辑器遵守防覆盖保护。

---

### 模块四：数据浏览网格、原位表格编辑、快速看图与表结构 DDL 设计器

#### 4.1 表数据浏览视图与流式 Filter Token Bar（`src/components/browse-view.tsx`）

- **现状与痛点**：全手写裸原生控件；单行顶栏同时出现蓝/橙/灰/绿 4 种高饱和实心块；切「结构」子视图仍显示筛选与分页；**存在 P0-01 跨库目标未绑定与 P0-06 退出编辑保留草稿后翻页/排序/Enter 筛选绕过 dirty 确认两大隐患**；`ImportCsvDialog` 内部已主动刷新，不可重复叠加刷新。
- **Apple 风格重设计方案**：
  - `36px` 三段式顶栏：左为 Apple 分段器 `数据 | 结构`；中（仅 `数据` 视图）为 `FilterIcon 筛选` 胶囊 + `RefreshCwIcon 刷新`，有草稿或活跃条件时展开**流式 Filter Token Bar**，仅草稿有变更时高亮 `应用 ↵`；右（仅 `数据` 视图）为柔和琥珀玻璃态编辑开关 + `[UploadIcon 导入/导出 ▾]` 收纳菜单；
  - **浮动毛玻璃 Dirty Action Pill**：有未提交编辑时在表格底中浮起，显示 `+X / ~Y / -Z`、`放弃`、`CheckIcon 提交变更`；即使退出编辑模式保留草稿，仍保持紧凑的「存在 N 条未提交草稿 · 继续编辑 / 放弃」提示条，彻底闭环 P0-06；
  - **结构子视图洁净态**：隐藏数据筛选栏与底部分页器（分页器完整保留未知总数降级态 `（总行数未知）`）；CSV 导入刷新收口至单一发起 `tabId` 回调，杜绝重复刷新或刷错 Tab。
- **零缩水核对点**：保留 10 种服务端 `OP_OPTIONS`、三态列头排序、单事务提交汇总确认与提交后退出编辑、完整绑定 `OperationTarget`。

#### 4.2 虚拟滚动数据表格与右侧单元格检查器抽屉（`src/components/result-table.tsx`）

- **现状与痛点**：暗色网格线 `dark:border-neutral-900` 隐形且无列间竖线；`表格/图表` 同一切换器左灰右蓝；无单击焦点与复制；空串无视觉区分；底部 `max-h-56` 检查器压缩表格行数且无复制按钮。
- **Apple 风格重设计方案**：
  - **双密度黄金网格（默认紧凑 `24px` / 标准 `28px`）**：引入 Alpha 极细纵横网格线（`--grid-border`）与极淡偶数行斑马纹，悬停柔和点亮；
  - **键盘游标焦点 + 无冲突 `⌘C`**：单击或方向键选中单元格呈内嵌主色焦点框，无文本选区时 `⌘C` 复制原值；清晰渲染 `NULL`、空字符串 `EMPTY` 幽灵标与不透明值提示；
  - **响应式右侧 Inspector 抽屉**：宽屏内联滑出 `w-80`、窄主区（`< 480px`）自动改为覆盖式抽屉，顶部含字段名、值类型徽章、**`CopyIcon 复制`** 与 `XIcon` 关闭，中部等宽滚动预览（支持 JSON 格式化），底部外键穿透卡片（支持单列与复合外键，外键目标表不存在或无权时优雅提示）；切行时同步更新检查器内容；
  - **统一「表格 / 图表」样式并守护单测角色**：统一视觉外观为精致分段器，但**保留 `role="button"` 与 `aria-label="图表视图"` / `"表格视图"`**，100% 兼容 `quick-chart.test.ts:343`。
- **零缩水核对点**：保留 `react-virtuoso` + `customScrollParent` 双轴 sticky、列宽拖拽 `64~640px` 持久化与「恢复默认列宽」、截断提醒。

#### 4.3 带主键单表原位编辑表格（`src/components/editable-table.tsx`）

- **现状与痛点**：冻结序号列硬编码 `bg-background` 与脏行断色；48px 序号列塞垃圾桶挤压行号；编辑框有外边框致微抖；修改单元格无独立标记；且 `session-store.ts:453` 构造新增行会过滤 `null` 值，导致 `DEFAULT` 与显式 `NULL` 语义需先明确区分。
- **Apple 风格重设计方案**：
  - **零抖动贴合编辑框 & 清晰三态语义（`DEFAULT` / `NULL` / `""`）**：绝对贴合单元格无像素跳动；在先厘清 `session-store` 新增行 `DEFAULT` vs 显式 `NULL`（及原始 `NULL` 未修改失焦不误转空串）契约基础上，在编辑框提供**鼠标与键盘双可达**的快捷置 `NULL` 控件（确保单次操作仅提交一次）；
  - **精准三级 Dirty 视觉**：序号列增宽至 `60px`（hover 时操作按钮优雅替位，**保留 `aria-label="删除行"` / `"撤销删除"` 与底部 `+ 新增行` 文字**兼容 `editable-table.test.tsx`），修正冻结列底色继承并加左侧 `3px` 状态色条；仅对实际改动的单元格加深微底色与右上角 `5px` 琥珀角标；主键列表头配 `LockIcon` 只读提示；删除行撤销后完整恢复原修改值。

#### 4.4 查询结果快速图表（`src/components/quick-chart-panel.tsx` + `src/lib/quick-chart.ts`）

- **现状与痛点**：多数值列平铺原生控件易折多行；暗色 SVG 背景 `#0f172a` 撞色 `#181818`；柱图硬直角、无 Hover 数值反馈。
- **Apple 风格重设计方案**：
  - **严守纯内联自包含 SVG 与单测字符串契约**：
    - 浅色实心背景**继续保留小写 `#ffffff`**（兼容 `quick-chart.test.ts:285` 精确断言！），暗色实心背景对齐宿主为 `#1c1c1e`；全内联 Hex + 系统字体，严禁 CSS 变量与 `class`，保留 XML 非法控制字符剥离与特殊字符转义；
    - 升级为 **Apple Charts 八色板**（纯小写 Hex），折线加内联 `<linearGradient>` 微透明面积填充，柱图顶部 `rx="3.5"`，饼图升级为**环形图（Donut，中心标注「当前展示数据合计」，避免误导为全库汇总）**；
    - 界面内通过 SVG `viewBox` 自适应容器宽度，**PNG 导出仍锁定高清 `2x` 标准尺寸**（`1520×680`）；外层叠加仅限交互层的轻量 HTML Hover Tooltip（绝不写入导出 SVG）；支持「跟随系统」外观动态变化实时重绘；
  - **保留 Checkbox 语义的彩色胶囊指标器**：数值列 `≤ 4` 时用带序列色点的样式化标签包裹真实 `<input type="checkbox|radio">`（保留 `role="checkbox"` 与 `id (#2)` / `id (#3)` 重复列标识，100% 兼容 `quick-chart.test.ts:194`！）；`> 4` 列收纳进多选 Popover。
- **零缩水核对点**：仅 SQL 查询结果与成功的多结果子集开启（表浏览禁开）、200 点采样截断、饼图非负与前 11+「其他」合并、同步 `ClipboardItem({ "image/png": pngPromise })` 与失败自动降级下载 PNG。

#### 4.5 表结构与 DDL 检视页（`src/components/table-structure-view.tsx`）

- **现状与痛点**：4 段裸表未卡片化、列宽不齐；无一键复制 DDL；L303 删除约束未同步判断 `!readOnly`；缺少元数据加载失败重试与 SQLite 隐式索引说明。
- **Apple 风格重设计方案**：macOS Grouped Inset Cards 分组卡片（首列对齐 `w-[24%]`），`PK` 配 `KeyRoundIcon` 金色胶囊，`NOT NULL` / `UNIQUE` 胶囊化；只读连接与视图统一禁用改表/索引/删除约束；**DDL 卡片右上角增设 `CopyIcon 复制 DDL`（1.5s 反馈 `已复制`）**，PG 重建提示以柔和内嵌 Callout 呈现；元数据加载失败提供「重试」按钮。

#### 4.6 新建表、修改表与索引设计器三大 Sheet（`create-table-dialog.tsx` + `alter-table-dialog.tsx` + `index-designer-dialog.tsx`）

- **现状与痛点**：建表/改表切 Tab 看 SQL 引发弹窗跳高；`alter-table-dialog.tsx:265-275` 误写 `disabled={existing || saving}` 锁死非主键改名；删列即消失无视觉回溯；索引设计器多选框看不出复合索引列序；部分语句执行失败的恢复状态提示偏弱。
- **Apple 风格重设计方案**：
  - **同屏「列编辑网格 + Live SQL Preview Tray」**：上半部固定滚动列网格，下半部常驻实时 DDL 预览托盘（危险语句醒目徽章标注），告别切 Tab 跳高；
  - **改表精准修复与 Diff 标识**：列名输入框改为 **`disabled={saving || (existing && primary)}`**（释放非主键改名预览，兼容 MySQL 8+ `RENAME COLUMN` 与 5.7/未知版本 `CHANGE COLUMN`）；新增行标翠绿 `+`、修改行标琥珀 `~`、待删除行标删除线并支持一键恢复（不再误删即消失！）；部分语句执行失败时明确标出已生效与失败序号并保留表单；
  - **索引设计器有序编号胶囊**：点击选列按顺序标 **`1 colA`**、**`2 colB`**（底层保留可访问勾选语义），直观呈现联合索引左前缀顺序。
- **零缩水核对点**：保留三方言类型白名单与 `<datalist>`、SQLite `INTEGER PRIMARY KEY AUTOINCREMENT` 与不支持改旧列拦截、主键保护、DDL 执行前强制确认。

#### 4.7 复制为新表与新建数据库弹窗（`clone-table-dialog.tsx` + `create-database-dialog.tsx`）

- **现状与痛点**：`CloneTableDialog` 行内 `ml-1` 排版简陋、漏写亮色边框、建表成功但拷贝失败时的部分成功状态提示不够突出；`CreateDatabaseDialog`（仅 MySQL 入口）用 `sm:max-w-2xl` 过宽、按钮生硬直译「好」、缺少高风险环境下的独立确认感知。
- **Apple 风格重设计方案**：
  - **复制为新表（`sm:max-w-lg`）**：顶部 `源表 → 新表` 流向头 + 当前连接环境标；垂直对齐标准表单；「建完后拷贝数据（追加）」Switch 行；目标令牌胶囊 `<code>{expected}</code>` + 实时匹配状态指示；若建表成功但后续拷贝失败，清晰展示「新表已创建，但数据拷贝失败」部分成功态并引导刷新查看；
  - **新建数据库（`sm:max-w-md` 448px）**：紧凑精致表单，去掉英文冒号，底部内联 3 行实时 `CREATE DATABASE` 预览，主按钮统一为 **`创建数据库`**，在生产环境连接下清晰标注目标环境并可按需走统一确认保护。

---

### 模块五：高级多维工作台（ER 画布、结构/数据对比与库内权限）

#### 5.1 只读 ER 关系图画布（`src/components/er-view.tsx`）

- **现状与痛点**：上下夹心栏与点击连线长出底栏引起 `ResizeObserver` 视口跳动；未选库仅一行裸字；暗色连线失调、激活标签压线模糊；缺乏键盘可达的表与关系列表；卡片高度与 `schema-er.ts` 常量强耦合（含 `ER_HEADER_HEIGHT = 30`、`ER_ROW_HEIGHT = 22`、**`ER_NODE_PADDING = 4`**）。
- **Apple 风格重设计方案（Apple Freeform 范式）**：
  - **无边际微点阵画布 + 三枚毛玻璃悬浮胶囊**：左上（搜索框 + 仅关系表切换 + 当前库/Schema 徽章 + 可访问「关系清单」抽屉入口）、右下（刷新 / 折叠展开 / 缩放 / 适应 / 复位）、底部居中悬浮外键详情胶囊（保留 `data-testid="er-edge-detail"`，绝不再挤压画布 flex 高度）；
  - **常量驱动的精雕实体卡片**：**表头、列行、底留白严格从 `ER_HEADER_HEIGHT`、`ER_ROW_HEIGHT`、`ER_NODE_PADDING` 同步派生**，新增 `NOT NULL` 微标与主键柔和底色绝不改变单行像素高度，保证 `portY` 像素级精准对准；选中卡片提供显式 `ArrowUpRightIcon 查看表数据` 跳转；激活连线标签加圆角底衬防模糊；折叠时**必须真正卸载列 DOM**（兼容 `er-view.test.tsx:111` 断言）；未选库/无搜索结果展示居中空状态；
  - **性能规范**：延续 `viewRef` + `rAF` 避免高频平移缩放触发 React 重渲染与 120ms debounce 视口裁剪（最终帧率表现纳入大库实机验收，不空口承诺 60fps）。
- **零缩水核对点**：保留 `er-canvas`、`er-canvas-content`、`er-entity-*`、`data-column`、`data-edge`、`aria-label="折叠为表头"`、主键置顶、`>40` 表自动折叠、5 分钟缓存与 `unparsed` 未解析外键可见展示。

#### 5.2 双连接结构对比与表数据拷贝工作台（`src/components/compare-view.tsx`）

- **现状与痛点**：多层 `shrink-0` 区块（含条件渲染的告警、同步脚本框与常驻底部 `CopyPanel`）在展开态下严重挤压中间 Diff 视口；`CopyPanel` 寄生底部缺乏发现性；表状态全灰、行差异全涂同一种黄；**存在 P0-02 异步预览过期与目标只读/互换风险**。
- **Apple 风格重设计方案（Kaleidoscope / Git Tower 范式）**：
  - **顶层三段式 Segmented Control**：**`结构对比 | 数据对比 | 表数据拷贝`**（将 `CopyPanel` 升级为平级第三模式，共享紧凑 `A ⇄ B` 单行选择器与一键互换）；
  - **严格的 P0-02 防错闸**：切换任意连接/库/Schema/表/方向/互换按钮时，立刻递增请求代次作废在途请求、清空旧快照/旧差异/旧预览/手输令牌、重算实际目标只读态，并对相同源/目标给出明确拦截；明确标注「取消对比」仅丢弃前端等待结果（不误导为已执行服务端 `KILL QUERY`）；
  - **Kaleidoscope 语义 Diff 与可折叠同步抽屉**：表列表按语义配彩色状态标（`仅左` / `仅右` / `变更` / `一致`），明细表将列/索引/约束分组卡片化，明确高亮变更前后的属性变化；同步 DDL 抽屉默认收起为一行状态条，含危险语句左侧红线警示，并补齐对**目标连接（无论向左或向右）**的 `isReadOnly` 一致禁用保护；
  - **独立「表数据拷贝」四步清晰流**：源/目标映射 → 列映射与行数预览 → 模式卡片（`追加` vs 高危 `先清空再插入`）→ 目标令牌手输与流式进度（明确告知分页写入或清空后插入若中途取消/失败，目标表可能已产生部分变更）。

#### 5.3 小表主键级 Data Diff 工作台（`src/components/data-diff-view.tsx`）

- **现状与痛点**：统计与筛选重复占两行；表头汉字「选」配两个大按钮冗余；列差异挤成文本流；未勾选时底部 DML 框空占高度；存在隐藏已选行不透明与 2 万条超长 DML 预览风险。
- **Apple 风格重设计方案**：
  - **交互式统计筛选胶囊**：`[全部] [+ 新增 N] [~ 修改 M] [- 删除 K]` 二合一 + 右侧 `一致` 计数与搜索框；
  - **三态表头复选框 + 隐藏选择透明告知**：表头升级为三态 Checkbox，底栏始终明确播报真实选中集合——例如 **`已选择 128 行（其中 36 行被当前筛选隐藏，含 4 条删除）`**，确认弹窗严格按完整选择集统计，绝不只算屏幕可见行；
  - **Inline Diff Chips**：每列变更以圆角微卡展示旧值删除线 `→` 新值高亮，`NULL` 与 `""` 独立微标；
  - **按需展开可滚动 DML 抽屉 & 非自动降级引导**：未勾选收起为单行提示，勾选后展开支持长内容（理论上上限可达 20,000 条差异）的独立滚动预览；触发 `>10,000 行`（含未知总数有下一页拦截）或无主键/主键不一致/二进制列拦截时，用清晰 Callout 解释原因，提供跳转「表数据拷贝」的入口但**绝不自动降级**（必须重新选择模式、核对预览与手输令牌）。

#### 5.4 数据库用户与权限管理视图（`src/components/privilege-view.tsx`）

- **现状与痛点**：左栏无选中高亮；PG 模式右侧穿帮显示「选择账号查看 SHOW GRANTS」；底部把建号设密、授权回收、高危删号混在一排；**存在 P0-05 建号 SQL 明文密码暴露进确认框与历史记录的安全隐患**；存在快速切账号导致 `showGrants` 异步乱序覆盖风险。
- **Apple 风格重设计方案（macOS 系统设置「用户与群组」主从分栏）**：
  - **左侧主列表（Master）**：配搜索框、刷新与 MySQL 可写态专属 `PlusIcon 新建用户`（弹出/切入独立建号卡片，与日常授权彻底解耦）；账号项区分 `UserIcon`（可登录）与 `ShieldIcon`（不可登录），补齐清晰 Accent 选中高亮；切账号时用请求代次防 `showGrants` 乱序覆盖；
  - **右侧详情（Detail）按方言与权限精准呈现**：
    - **MySQL**：顶部账号名片头 + 远离常规区的 `Trash2Icon 删除用户`（执行 `DROP USER` 后清空 `selected/grants` 再刷新避免二次报错）；中部每条 `GRANT` 卡片化展示（支持一键复制）；下部专注「授予 / 收回权限」（可开放 `lib/privilege.ts` 已支持的全部 10 项白名单权限 + 库名选择）；**落实 P0-05：建号确认框脱敏隐藏密码，执行历史排除或脱敏含密码语句**；
    - **PostgreSQL**：展示角色属性名片（`LOGIN / NOLOGIN`）与温和引导（「变更请回 SQL 编辑器执行 `GRANT / ALTER ROLE`」），彻底消灭 SHOW GRANTS 穿帮；
    - **SQLite / 应用只读 / 数据库权限不足**：SQLite 呈现嵌入式库专属空状态；清晰区分「应用只读横幅」与「数据库账号本身无权限查看 `mysql.user`」报错。

---

### 模块六：连接配置、沉浸锁屏、安全认证、系统设置与协作更新弹窗

#### 6.1 连接配置 Sheet 与 SSH Config 导入弹窗（`connection-form*.tsx` + `ssh-config-import-dialog.tsx`）

- **现状与痛点**：整窗滚动导致 3 跳 SSH 下顶栏与测试结果滚出视口；SSL 三证书挤在 `sm:grid-cols-3` 窄框，SSH 私钥路径却缺「浏览…」按钮；`ssh-config-import-dialog.tsx` **已有 Host 别名搜索框**，缺的是解析预览（ProxyJump 跳数）与覆盖已有 SSH 草稿的提示；编辑表单修改配置后旧测试连接报告未标记过期。
- **Apple 风格重设计方案**：
  - **三段式固定 Sheet（`sm:max-w-2xl max-h-[85vh]`）**：固定 Header（驱动标 + 标题 + 四段器 `常规 | SSH | SSL | 高级`，SSH/SSL 启用带微点/跳数角标）+ 独立滚动 Body + 固定 Footer（内联分段延迟胶囊 `SELECT 1 · SSH · 握手 · 总计` 与左侧删除、右侧测试/取消/保存；**任一字段变更自动将旧测试报告置为过期态或清空**）；
  - 常规页主机:端口 `3:1` 排布；SSH 页采用**可折叠步进时间轴卡片**（保留上下移、删除与 `password / privateKey / agent` 三认证，补齐私钥「浏览…」按钮，测试 passphrase 保持仅存内存）；SSL 页改为**纵向单列全宽证书选择器**；高级页分卡收纳 4 项生效项与 3 项「规划中」置灰项；
  - SSH Config 导入弹窗：保留现有别名搜索，升级预览解析跳数与警告提示，若当前 SSH 草稿非空提示「导入将覆盖当前 SSH 跳板草稿」；**严守测试契约**：表单下拉、Checkbox、Spinbutton 在视觉升级时保留原生表单事件与 ARIA 角色，兼容 `connection-form.test.tsx`。

#### 6.2 沉浸式主密码锁屏与安全管理（`src/components/security-dialogs.tsx`）

- **现状与痛点**：锁屏套在 `bg-black/40` 半透明手写小框里透出空骨架，无密码显隐；重置提示遗漏 SQL 收藏与 AI API Key（P0-04）；在 `z-[60]` 内弹 `z-50` 确认框构成层级遮挡（P0-03）。
- **Apple 风格重设计方案**：
  - **不透明全屏隐私锁屏（`z-[65]`，纯色 `bg-background` + 居中微阴影解锁卡）**：彻底遮蔽背景并阻断所有底层工作区快捷键与焦点（防止后台敏感内容透过毛玻璃泄露），明确定义锁定期间已有会话与任务处理策略；配应用徽标、锁盾、带显隐眼睛密码框与输错微抖动（尊重减少动态效果）；
  - **准确重置确认（`z-[70]`）**：明确列出将永久删除的 5 类加密数据（连接配置、SSH 口令、SQL 收藏、SQL 历史、AI API Key）及已打开会话行为；主密码启用/锁定/关闭流程统一迁入 Radix 体系并与设置中心「安全」页内联融合，清晰说明「关闭主密码会移除已保存 SSH passphrase 但保留 AI API Key」。

#### 6.3 SSH TOFU 指纹确认与私钥 Passphrase 弹窗（`src/components/connection-dialogs.tsx`）

- **现状与痛点**：手写 `Overlay` 缺焦点陷阱与 `Esc` 响应；指纹不支持复制；测试连接与正式连接共用流程但超时（120s）与取消后的过期请求缺少状态表达；注意事件未提供可信总跳数，**不得编造「待确认 1 / 3」**。
- **Apple 风格重设计方案**：
  - 统一迁入 Radix 模态栈（`z-[60]`，`Esc` 明确等价「拒绝 / 取消」）；
  - **`TofuDialog`**：Keychain 证书信任单式键值卡片（展示 `第 N 跳`、`host:port`、等宽 SHA256 指纹 + `CopyIcon 复制指纹`，仅当队列长度 `> 1` 时显示真实已排队待处理数）；超过 120s 超时后明确标记请求已过期并禁用旧操作；坚守 MITM 零忽略按钮与测试/正式连接一致信任校验；
  - **`PassphraseDialog`**：统一 `lucide-react` 显隐眼睛图标与 `canPersistPassphrase` 门禁说明。

#### 6.4 应用设置中心（`settings-dialog.tsx` + `settings-trusted-hosts.tsx` + `settings-ai-tab.tsx`）

- **现状与痛点**：`576px` 窗顶硬挤 6 列胶囊 Tab + 无固定高切页跳动；伪 Checkbox 开关；管理主密码关窗断流；恢复默认无确认；需保留 AI API Key 标签与 **`保存密钥`** 按钮文案（兼容 `ai-context.test.ts:354`）。
- **Apple 风格重设计方案（macOS System Settings 双栏窗口）**：
  - 尺寸采用弹性固定上限 `sm:max-w-2xl h-[min(540px,86vh)]`（兼顾 `900×600` 最小窗口），消除切页跳高与冗余底部「关闭」栏；左 `176px` 图标侧栏（通用 / 编辑器 / 安全 / 信任主机 / AI 助手 / 关于）+ 右 Grouped Inset List 分组卡片；
  - 明确区分**即时保存项**（外观三选缩略卡、自动更新真 `Switch`、默认每页行数、字号+实时预览、写操作确认真 `Switch`）与**草稿提交项**（更新代理保留 `✓ / ✕` 与 `Esc` 优先回滚不关窗、AI API Key 保留 `AI API Key` 标签与 `保存密钥` / `清除密钥` 动作，清晰区分 `secrets.enc` 加密状态）；
  - 安全页内联主密码管理；信任主机页突出自有 `known_hosts.json` 隔离声明与移除重走 TOFU；关于页「恢复默认设置」明确仅重置本页应用偏好并补轻量确认弹窗。

#### 6.5 加密分享、官方备份/恢复、CSV 导入、全局确认与应用更新弹窗（6 个专项弹窗）

- **Apple 风格重设计方案（统一 Sheet 动线与真实失败语义）**：
  - **主动作统一归位固定底栏右侧**：告别主按钮夹在正文中间、底栏孤零零只剩「关闭」的怪局；
  - **`ShareDialog`**：多选连接加「全选 / 清空」与已选计数，私钥原文勾选配醒目警示与强制 `danger: true` 确认，导入预览展示连接与绑定 SQL 收藏卡片，保留导入分配新 ID 且不带主机指纹；
  - **`BackupDialog`**：探测工具版本徽章化，无工具时给出清晰指引且**严禁静默降级为内置 SQL dump**；按工具区分确定进度、未知总体积、取消中与等待子进程结束态；恢复页手输库名实时校验 + 完整危险确认；
  - **`ImportCsvDialog`**：列映射表限高 `max-h-[42vh]` + 吸顶表头；清晰说明真实失败语义——**默认按批次写入（当前批失败回滚，此前已提交批次需明确告知）**，勾选跳过失败行时保留失败统计与前 20 条失败行号；刷新绑定原始 `tabId` 避免重复刷新；
  - **`ConfirmDialog`（`z-[70]`）**：见 §2.4 统一危险确认规范，固定摘要 + 滚动 `whitespace-pre-line` SQL/详情区 + 固定底栏；
  - **`UpdateDialog` & `UpdateCheckResultDialog`**：macOS 软件更新卡片，覆盖未知下载总量、下载失败重试、代理报错、下载中锁关闭；**安装完成后点击「重启完成更新」前必须触发未保存 SQL / 未提交事务 / 表格编辑离开保护（P0-06）**；`UpdateCheckResultDialog` 保留 **`知道了`** 按钮文案兼容 `update-check-result-dialog.test.tsx:18`。

---

### §3.7 跨组件系统层、CodeMirror 浮层与全状态机补全规范

补齐单页视角容易遗漏的四类跨组件交互：

1. **原生系统交互层（14 处 `@tauri-apps/plugin-dialog` + macOS 应用菜单）**：覆盖 SQL 读写、SQLite/SSL 证书选文件、CSV/Dump/官方备份选路径、加密分享导入导出、Markdown 报告与同步 SQL 保存、`Settings... (⌘,)` 与 `Check for Updates...` 菜单。统一规定：原生文件窗取消静默无报错；路径失效给出译文提示；弹窗关闭后焦点精准归还触发控件；等待文件选择期间若原会话/连接失效则自动作废回调。
2. **CodeMirror 自有浮层层**：统一对 `basicSetup` 搜索替换栏（`⌘F` / `⌥⌘F`）、自动补全菜单、补全详情卡、`lintGutter` 诊断提示与中文 IME 输入候选做明暗主题适配与 Z-Index 协调，确保不穿透或遮挡全局 Radix 弹窗。
3. **非模态临时交互层**：统一规范 `<datalist>` 候选（类型/分组/目标表）、对象树搜索浮层、表头列宽拖拽与重置、筛选草稿与生效态、右侧单元格检查器、ER 连线浮层与顶部/底栏任务进度通知的生命周期。
4. **统一 11 态业务状态机模板**：后续实施的每个异步/交互视图必须显式定义以下适用状态：`初始化`、`加载中`、`空数据`、`成功`、`部分成功`、`失败`、`取消中`、`已取消`、`禁用`、`数据过期`、`存在未提交修改`。

---

## §4 安全与权限矩阵、单测契约守护、实施路线图与验收标准

### 4.1 应用只读与写操作确认权限矩阵

| 操作类型 | 应用只读连接 | 关闭「普通写操作二次确认」后 |
|---|---|---|
| `SELECT`、元数据浏览、结果导出、官方备份导出、对比/拷贝源 | 允许 | 允许 |
| 普通 `INSERT / UPDATE / DELETE` | **拒绝** | 按普通写确认偏好放行 |
| `EXPLAIN ANALYZE` | **拒绝** | 保留独立危险确认 |
| 表格编辑单事务提交 | **拒绝** | 保留变更摘要确认 |
| DDL（建表/改表/索引/删约束/克隆）与 MySQL 权限变更 | **拒绝** | 保留专项危险确认（含密码脱敏） |
| CSV 导入、SQL Dump 导入、官方备份恢复 | **拒绝** | 保留对应导入/手输库名护栏 |
| Data Diff 目标同步 / 表数据拷贝目标写入 | **拒绝** | 保留单事务摘要确认 / 手输目标令牌 |
| 开启事务（`BEGIN`） | **拒绝（前后端一致禁用）** | 按事务规则执行 |

### 4.2 不可违背的核心契约与前端单测三分法守护

严禁通过塞隐藏文字、隐藏假按钮或伪造 testid 应付测试。所有现有单测契约按三类管理：

1. **第一类：必须原样保护（数据、安全与核心协议）**
   - SSH 自有 `known_hosts.json` 隔离、MITM 硬拒绝零忽略、`~/.ssh/config` 单次只读、`testPassphrase` 纯内存；
   - BYOK AI 默认关闭、`secrets.enc` 隔离、零行数据隔离、两步上下文预览不自动执行；
   - Data Diff 同方言/基表/显式主键对齐/共享列含主键/拒二进制不透明列/每侧 ≤ 10,000 行（含未知总数有下一页拒绝）/单事务提交；
   - Quick Chart 纯内联自包含 SVG（**小写 `#ffffff`**、系统字体、无 CSS 变量与 `class`、XML 非法字符剥离）、同步 `ClipboardItem` + 下载降级、`checkbox` 重复列标识 `id (#2)` / `id (#3)`；
   - ER 尺寸常量同步（`ER_HEADER_HEIGHT` / `ER_ROW_HEIGHT` / `ER_NODE_PADDING`）、折叠真实卸载 `data-column` DOM、`er-canvas` / `er-entity-*` / `data-edge` / `er-edge-detail` 锚点；
   - `useDragSort` pointer 事件不改 HTML5 `draggable`；暗色仅走 `.dark`；全站零 Emoji 与零原始 Rust 错误。

2. **第二类：视觉升级但保留语义角色与关键文案**
   - `ai-context.test.ts`：保留 **`预览发送上下文`**、**`确认发送`**、**`填入编辑器`**、**`AI API Key`**、**`保存密钥`**；
   - `quick-chart.test.ts`：保留 `role="button"` 名称 **`图表视图`** 及 `checkbox` 语义；
   - `history-panel.test.tsx`：保留可见文字 **`失败`**；
   - `editable-table.test.tsx`：保留 **`删除行`**、**`撤销删除`**、**`+ 新增行`**；
   - `schema-browser.test.tsx`：保留 **`PRI`**、收起列、**`刷新数据库对象`**、**`立即重连`**；
   - `connection-form.test.tsx`：表单升级保留原生 `change` / `tab` / `checkbox` / `spinbutton` 可访问语义；
   - `update-check-result-dialog.test.tsx`：保留 **`知道了`** 按钮文案。

3. **第三类：交互明确变更时同步迁移并补齐测试**
   - 例如拓扑默认健康紧凑态：保留独立 `TopologyGraph` 展开画布与 `translate(-40px, 0px)` 平移测试，同时为外层折叠容器补齐自动紧凑、主动展开/收起与故障展开回归测试。

### 4.3 渐进式实施路线图（Wave 0 ~ Wave 7，风险隔离优先）

将高风险安全/状态底座修复与视觉皮肤重构彻底解耦，按 8 个可控波次渐进推进（不要求修改现有 69 个公共 IPC 或持久化协议）：

| 波次 | 核心任务范围 | 放行门禁条件 |
|---|---|---|
| **Wave 0** | 建立功能、11 态业务状态机与单测契约基线矩阵 | 锁定当前行为、单测断言与真实缺陷清单 |
| **Wave 1A** | **数据与目标安全底座**：落地 `OperationTarget` 跨库绑定（P0-01）、对比台异步代次失效（P0-02）、全生命周期未提交修改守卫（P0-06） | 杜绝跨库同名表误写、过期结果回写与静默丢弃草稿 |
| **Wave 1B** | **模态与隐私安全底座**：统一 `ModalHost` + FIFO `confirm-store` 队列（P0-03）、主密码重置完整说明与不透明锁屏（P0-04）、凭证 SQL 脱敏（P0-05）、TOFU 超时失效 | 安全确认链路、锁屏隔离与密码脱敏可独立验收 |
| **Wave 2** | **设计系统与无障碍底座**：`globals.css` 可访问语义 Token（`#0064D1` / Hairline）、紧凑/标准双密度配置、共享桌面原子组件、统一 `shortcut-manager` 与 §2.5 a11y 焦点规范 | 不破坏任何既有业务交互与单测契约 |
| **Wave 3** | **原生外壳与导航框架**：Tauri Overlay 标题栏权限/降级、持久连接身份栏、Unified Toolbar、可折叠调宽双侧栏、三模式拓扑条；拆分 `schema-browser.tsx` | macOS 实机验证交通灯安全区、拖拽、折叠与快捷键零冲突 |
| **Wave 4** | **SQL 工作台与效率套件**：无框 `SqlCodeEditor` + CodeMirror 浮层主题、渐进动作栏、常驻状态栏、Radix `Popover` 文件/收藏/历史（含历史搜索）与防覆盖、`AiInlineBar` 升级 | 执行、写确认、取消、事务与 AI 两步预览零回归 |
| **Wave 5** | **数据网格、图表与 DDL Sheet**：`BrowseView`、`ResultTable` + 响应式右侧 Inspector、`EditableTable` 三态清理、`QuickChartPanel`（小写 `#ffffff` + `#1c1c1e`）、`TableStructureView` 与 5 个 DDL 弹窗（含 `alter-table` 修复） | 虚拟滚动、编辑、2x PNG 导出与 DDL 预览全部通过 |
| **Wave 6** | **高级工作台**：Freeform `ErView`、三模拆分 `CompareView`（同步拆分 `compare/` 子目录）、`DataDiffView`（含隐藏选择计数）、主从 `PrivilegeView` | 大图性能、跨连接目标绑定与三方言降级验收通过 |
| **Wave 7** | **设置中心与协作弹窗**：双栏弹性 `SettingsDialog`、三段式 `ConnectionForm`（折叠 SSH + 纵向 SSL）、`ShareDialog` / `BackupDialog` / `ImportCsvDialog` / `UpdateDialog` | 原生文件流、取消中断、部分成功与重启保护全链路验收 |

**超体量大文件推荐内部目录拆分**（严格遵守单生产文件 300~500 行建议、不超 800 行红线）：
- `src/components/workbench/`：`workspace-header.tsx`、`schema-tree-sidebar.tsx`、`sql-workbench.tsx`、`query-action-bar.tsx`、`explain-panel.tsx`、`multi-result-view.tsx`
- `src/components/compare/`：`compare-target-picker.tsx`、`schema-diff-view.tsx`、`schema-sync-preview.tsx`、`table-copy-panel.tsx`
- `src/components/shared/`：`modal-host.tsx`、`connection-identity-badge.tsx`、`operation-target.ts`、`unsaved-changes.ts`、`shortcut-manager.ts`

### 4.4 正式验收标准（Definition of Done）

#### 窗口、密度与视觉验收
- [ ] 在 `900×600`（最小窗口）、`1280×800`、`1440×900`、超宽屏及全屏下主操作 100% 可达，无溢出裁切。
- [ ] 浅色、深色与「跟随系统」运行时动态切换顺滑，无暗色网格隐形或图表撞色。
- [ ] macOS 实机验证交通灯安全区、窗口拖拽留白、尊重系统双击标题栏偏好与双侧栏折叠零冲突。
- [ ] 实机测量紧凑（24px）与标准（28px）密度下的表格/树可见行数与按钮文字对比度（≥ 4.5:1）。
- [ ] 开启系统「减少动态效果」「增强对比度」「减少透明度」后界面降级正确。

#### 安全与业务零缩水验收
- [ ] SSH 未知指纹、匹配、拒绝、120s 超时、MITM 不匹配硬拒绝全路径验证。
- [ ] 主密码锁定（不透明遮蔽与背景输入阻断）、解锁、关闭主密码（清 passphrase 保 AI Key）与重置（5 类数据准确告知）。
- [ ] 同名表跨库、跨 Schema 与重连后的 `OperationTarget` 精确绑定，零错库写入。
- [ ] 全部写入口（含约束删除、开启事务、双向结构同步）在应用只读态下前后端一致受保护。
- [ ] SQL 未保存、表格编辑草稿（含退出编辑态保留）、未提交事务与更新重启的离开保护闭环。
- [ ] Data Diff 9,999 / 10,000 / 10,001 行、未知总数分页拦截、复合主键、二进制列与隐藏已选行计数准确。
- [ ] 官方备份工具缺失不降级、备份取消、恢复手输库名、CSV 分批失败提示与表拷贝部分成功反馈准确。
- [ ] 权限管理建号 SQL 密码脱敏，不泄露至确认明文、执行历史、Toast 或报错详情。

#### 交互、无障碍与自动化门禁
- [ ] CodeMirror 补全、搜索替换、Lint、中文输入法合成（IME）与全局快捷键优先级零冲突。
- [ ] VoiceOver 与纯键盘可走通连接、对象树导航、查询、表格浏览与设置核心链路。
- [ ] Quick Chart 重复列、动态主题切换、2x PNG 剪贴板复制与失败降级下载全通。
- [ ] ER 大库（>40 表）自动折叠、平移缩放流畅度、连线端口对准与键盘关系清单可用。
- [ ] 全量前端单测、相关 Rust 测试、新增回归测试与 `just check` 全绿，按风险补跑真库集成测试。

---

## §5 Codex 跨模型联合审核与修订纪要（Cross-Model Design Audit）

> **审核模型与配置**：OpenAI Codex CLI `v0.180.0` · 模型 `gpt-6.3-astra` · 推理档位 `effort: ultra` · 服务层级 `service_tier: fast` · 只读源码复核模式（`sandbox: read-only`）。
>
> **审核方式**：Codex 完整通读初版报告并对照本仓库 `src/`、`src-tauri/`、单测文件及 Apple HIG / Tauri v2 / WCAG 2.2 规范进行逐项交叉审计。初稿状态由 Codex 评定为 `draft-revision-required`，指出了 6 项 P0 级架构/安全隐患、18 处源码细节偏差、15 处现有单测断言影响及无障碍/窗口权限/快捷键冲突；随后经本端逐一复核真实源码，已将全部经核实的修正项彻底合入本终版报告并升级状态为 `reviewed`。

### 5.1 经源码核实并全量采纳的核心修订对照表

| 审核维度 | Codex 指出的关键问题与源码核实结果 | 本终版采纳与落点 |
|---|---|---|
| **跨库目标与并发安全（P0-01 / P0-02）** | 核实 `session-store.ts:109,1754` 确无表级 `database/schema` 绑定；`data-diff-view.tsx:331` 切目标未递增 `compareGen` 作废在途请求 | 新增 §1.2 P0-01/P0-02 与 `OperationTarget` 契约，在 §3 模块三/四/五及 Wave 1A 强制先修底座 |
| **模态队列与隐私安全（P0-03 / P0-04 / P0-05 / P0-06）** | 核实 `confirm-store.ts:19` 仅单槽易覆盖；`security.rs:419` `reset_all()` 确删除 SQL 收藏与 AI Key；`privilege.ts:24` 建号 SQL 含明文密码进历史；`browse-view.tsx:166,242` 确有脏保护漏口 | 新增统一 `ModalHost` + FIFO 确认队列、5 类数据准确重置提示、不透明锁屏、凭证 SQL 脱敏预览与全生命周期离开守卫（Wave 1A/1B） |
| **Overlay 窗口与快捷键冲突** | 核实 `capabilities/default.json` 未显式声明拖拽权限；`schema-browser.tsx:256` 宽松拦截 `s` 会与初稿 `⌃⌘S` 冲突 | §2.1 补充拖拽权限核验、独立交通灯安全区与不重写系统双击；§2.4 改用 `⌥⌘S` / `⌥⌘B` 并引入统一快捷键优先级分发器 |
| **WCAG 对比度、密度与克制材质** | 核实 `#007AFF` 白字仅 4.02:1；`900×600` 下双侧栏+内联 Inspector 剩 68px；高频悬停展开拓扑会抖动页面 | §2.1 新增紧凑(24px)/标准(28px)双密度与窄屏覆盖抽屉降级；§2.2 主按钮色加深至 `#0064D1`（~5.61:1）并克制毛玻璃与动画；§2.2/§3.2.2 拓扑改为三模式且禁止 hover 自动展开 |
| **无障碍与四类跨组件补全** | 初稿缺少系统无障碍体系及原生文件窗、CodeMirror 浮层、临时交互、11 态状态机 | 新增 §2.5 完整无障碍与热区规范、§3.7 四类跨组件与 11 态状态机模板、§4.4 正式验收标准 |
| **源码事实纠错与单测守护** | 核实：`import-csv-dialog.tsx:143` 已主动刷新；`alter-table-dialog` 列名在 L265 且需防新增列误锁；右键菜单为 8 项；`Button sm` 为 28px；`ssh-config-import-dialog` 已有搜索框；`quick-chart.test.ts` 精确断言小写 `#ffffff` 与 `button` 名称；`ai-context.test.ts` / `history-panel.test.tsx` 等依赖具体文案 | 全部 18 项事实纠错已在对应章节原地修正；§4.2 建立单测三分类守护清单，杜绝破坏性改文案或假 testid |
| **波次拆解解耦** | 原 Wave 1 过重，安全修复与视觉重构耦合 | §4.3 采纳重排为 **Wave 0 → Wave 1A/1B → Wave 2 ~ Wave 7**，先稳底座再做视觉升级，并给出 `workbench/`、`compare/`、`shared/` 目录拆分蓝图 |

### 5.2 坚持原则与审查边界说明

- **坚持项目既有红线**：继续严守 `memory-bank/20-frontend.md` 与全局前端约定——界面全程 0 Emoji 统一 Lucide 图标、不引入 `@xyflow/react`、暗色坚持 `<html class="dark">`、不改动后端 69 个公共 IPC 契约（其中 P0-05 敏感 SQL 历史脱敏在 Wave 1B 落地时优先在写历史入口内部过滤/脱敏，不破坏对外命令签名）。
- **审查与验证边界**：本报告全部结论均基于只读源码、测试断言与官方设计规范复核形成，尚未改动产品源码，也未运行真机构建、实机 macOS 窗口/VoiceOver/性能压测；所有标注为目标参数或待实测的指标（如实际可视行数、Overlay 交通灯像素、大图帧率）均已纳入 §4.4 正式验收清单，在各波次落地时以实测为准。
