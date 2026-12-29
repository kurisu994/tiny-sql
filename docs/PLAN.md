---
title: tiny-sql 待办开发计划
version: 0.10.0-rc1
status: pre-release
last_updated: 2026-12-29
---

# tiny-sql 待办开发计划

> 配套文档：[REQUIREMENTS.md](./REQUIREMENTS.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md)
>
> 本文件只保留当前未完成与待验收项。已交付周计划见 [progress.md](../memory-bank/archive/2026-08/progress.md)；用户可见变化见 [CHANGELOG.md](../CHANGELOG.md)。

**代码事实（以仓库为准）**：
- **`v0.9.0` 已正式发布（2026-12-29，tag `v0.9.0`，提交 `dff7b38`）**：交付 Phase 0~2 全部功能（`autoConnect`、SSH 信任主机 / `~/.ssh/config` 只读导入 / `SshAuth::Agent`、加密 SQL 收藏夹 `snippets.enc`、单层连接分组与 `⌘K` 面板、PostgreSQL SSL 与完整 DDL/复制表/Dump、Data Diff `FR-261c`、Quick Chart `FR-264`、BYOK AI 副驾驶 `FR-265`），以及 Apple macOS HIG 全界面视觉与交互重构（双密度外观、原生 Overlay 标题栏、三模式拓扑条、FIFO 确认队列、操作目标身份徽章、SQL 历史密码字面量脱敏与全界面零 Emoji）。
- **`v0.10.0-rc1` 已切出（2026-12-29，tag `v0.10.0-rc1`，提交 `24f91f4`）**：已落地多行复制（JSON / Markdown / 方言 `INSERT`）、`CellInspector` 多行与 JSON 原位编辑、Browse `IN`/`NOT IN` 与词法校验单行原生 `WHERE` 过滤、标签双击内联重命名与 `workbench_drafts.enc` 加密草稿持久化、SSH `keyboard-interactive`（OTP/2FA）认证与语句级 `readTimeout`（`writeTimeout*` / `compressionEnabled` 仍标注「规划中」）、视图定义 DDL 与表级触发器查看、设置页 AI `/v1/models` 拉取与连通性测试。
- **本轮 `v0.10` 自用体验优化（并行落地中）**：
  - 后端诊断与流式导入：SQL 引擎报错脱敏诊断 `detail`（保留稳定 i18n `key`，脱敏 URI 凭据与 `password=`/`pwd=`，屏蔽传输层噪声）、SQLite 无声明类型回退 `"ANY"`、SQL Dump 流式导入进度事件 `"dump:import-progress"` 与 `query_id` 取消；
  - 连接与工作台交互：连接 URI 一键解析填充、连接中取消（`cancelConnect` 清理迟到握手防孤儿隧道）、打开连接自动选默认库 / SQLite `main` / PG 默认 Schema、草稿加密自动落盘与离开守卫协同、对象树/标签栏右键菜单、24px 查询耗时/行数/导入进度状态栏、历史面板筛选与一键存为收藏；
  - 网格、ER 图、对比台与快捷键：表格编辑提交前 DML SQL 预览（≤ 50 条截断）、分页页码直跳、只读双击引导、显式「复制为 ▾」菜单、自由查询客户端列头排序与双击列分隔线自适应宽、ER 命名推断虚拟关联（纯视图层虚线，绝不伪造物理 `ConstraintMeta`）与 SVG/PNG 导出、对比台显式「快捷打开连接」按钮、`⌘K` 全局动作扩展与 `⌘/` 快捷键速查弹窗。

前后端当前共注册 **77** 个 Tauri command（以 `src-tauri/src/lib.rs` 为准）与 **10** 个后端活跃推送事件（含 `ssh:keyboard-interactive-request` 与本轮新增 `dump:import-progress`）。

---

# 暂缓规划（Phase 3）

以下三项明确归入 **Phase 3（暂缓规划）**，不阻塞 `v0.10.0` 发布，待后续周期另行立项：

1. **macOS Apple Developer 公证签名与 Windows WebView2 全量真机 QA**
2. **`crates/ssh-multihop` 独立发布至 `crates.io`**
3. **中英双语 i18n 字典切换**

---

# 待用户验收与发版收口

历史周计划归档：

- [v0.4](../memory-bank/archive/2026-08/progress.md#v04-已交付周计划归档) FR-250 / 251 / 252
- [v0.5](../memory-bank/archive/2026-08/progress.md#v05-已交付周计划归档) FR-253 / 260 / 221
- [v0.6](../memory-bank/archive/2026-08/progress.md#v06-已交付周计划归档) FR-220 / 261 / 263
- [v0.7](../memory-bank/archive/2026-08/progress.md#v07-已交付周计划归档) FR-266 / 262 / 222
- [v0.8](../memory-bank/archive/2026-08/progress.md#v08-已交付周计划归档) FR-270 / 271 / 272 / 273 / 274 / 275

| 版本 | 代码与发布事实 | 剩余事项 | 参考 |
|---|---|---|---|
| v0.4–v0.7 | 已随 `v0.7.0` 正式发布（2026-08-24） | 随版本维护，P0/P1 走补丁 | [RELEASE_CHECKLIST](./RELEASE_CHECKLIST.md) |
| v0.8 | `v0.8.0` 已正式发布（2026-08-29） | 已归档 | [v0.8](./RELEASE_CHECKLIST.md#v08-发布检查清单) |
| v0.9 | `v0.9.0` 已正式发布（2026-12-29） | 已归档 | [CHANGELOG](../CHANGELOG.md) |
| v0.10 | `v0.10.0-rc1` 已切出；本轮自用优化合入验收中 | 全量 `just check`、真实桌面 GUI 回归与 `v0.10.0` 切版决策 | 下方 GUI 手验清单 |

试用期发现的 P0/P1 走补丁，不混进下一版承诺。

### `v0.10` GUI 手验重点

1. **网格与检查器**：多行选中复制 JSON（`⇧⌘J`）/ Markdown（`⇧⌘M`）/ 方言 `INSERT`（`⇧⌘I`）及「复制为 ▾」菜单；自由查询三态列头排序与双击列分隔线自适应列宽；编辑态 `CellInspector` 修改多行文本与 JSON（校验/格式化/置为 NULL）并回写暂存区；提交前确认框 DML SQL 预览；分页页码直跳与只读态双击引导条。
2. **筛选、草稿与工作台交互**：Browse `IN` / `NOT IN` 多值粘贴与单行原生 `WHERE (...)` 过滤（验证恶意分号/注释拦截）；标签双击内联重命名、右键复制/关闭其他/关闭右侧；关闭重开后恢复 `workbench_drafts.enc` 草稿，锁定主密码时立清内存明文且拒读写；验证自由查询草稿切连接不误弹丢弃警告、外部 `.sql` 文件与编辑脏状态/活跃事务仍严格拦截；对象树三类节点右键菜单、状态栏耗时/行数与历史面板筛选/一键存为收藏。
3. **SSH OTP、超时、诊断与流式导入**：SSH `keyboard-interactive` 多轮挑战弹窗与取消；连接高级页「读取超时（秒）」触发驱动原生取消并返回超时提示；连接 URI 一键解析与连接中「取消连接」防孤儿隧道；SQL 语法/约束错误展示脱敏诊断 `detail`（无凭据与底层传输噪声）；SQLite 视图计算列显示 `ANY`；SQL dump 导入实时进度条与中途取消。
4. **结构、ER 图、对比台、AI 与快捷键**：对象树与结构页查看表触发器与视图服务端 DDL；ER 图「推断关联」虚线开关（默认关闭）与导出 SVG / PNG；对比台「快捷打开连接」显式按钮；设置页 AI「拉取模型」与「测试连通性」（锁定态拦截）；`⌘K` 全局动作与 `⌘/` 快捷键速查弹窗（模态/锁屏让位）。
