---
title: tiny-sql 待办开发计划
version: 0.8.0
status: released
last_updated: 2026-12-25
---

# tiny-sql 待办开发计划

> 配套文档：[REQUIREMENTS.md](./REQUIREMENTS.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md)
>
> 本文件只保留尚未完成的工作。已交付周计划见 [progress.md](../memory-bank/archive/2026-08/progress.md)；用户可见变化见 [CHANGELOG.md](../CHANGELOG.md)。

**代码事实（以仓库为准）**：`v0.8.0` 已于 2026-08-29 正式发布（tag `v0.8.0`，提交 `12d3aae`，四平台安装包与 `latest.json` 已上线）。此后 `main` 新增 `[Unreleased]` 体验优化与修复（连接列表拖拽排序、工作台工具栏合并、测试连接分段延迟、多语句编辑器不再标红、SQL 编辑器高度可拖拽并记住、默认仅执行光标所在语句或选区 `⌘↩`、MySQL 5.7 `CHANGE COLUMN` / SQLite `temp` / `SCAN CONSTANT` 修复、updater 对齐 `2.11`），并已完成 **Phase 0～2** 全部代码实现：
- **Phase 0**：接通 `autoConnect` 启动自动连接、连接表单「高级」页未实现项（`readTimeout*` / `writeTimeout*` / `compressionEnabled`）置灰禁用并标注「规划中」。
- **Phase 1（M2～M5）**：SSH 信任主机管理（`known_hosts.json` 检索与移除）、`~/.ssh/config` 单次只读导入（含递归 `ProxyJump`）、`SshAuth::Agent` 认证；加密 SQL 收藏夹（`snippets.enc`、`:param` 占位符、加密分享可选打包）、单层连接分组折叠与组内拖拽排序、`⌘K` 全局快速面板；PostgreSQL SSL 模式与证书路径接线、`PG` 完整建表 DDL 预览 / 同库复制表 / SQL Dump（含索引、`PK`/`UNIQUE`/`CHECK`/`FOREIGN KEY` 与全库尾部外键）。
- **Phase 2（M6～M7）**：小表主键级单向 Data Diff（`FR-261c`，≤ 1 万行、同方言、显式主键、单事务参数化同步）、查询结果 Quick Chart（`FR-264`，结果工具栏折线/柱状/饼图切换与 PNG 导出）、隐私优先 BYOK AI 副驾驶（`FR-265`，默认关闭、Key 存 `secrets.enc`、零行数据隔离、全模式发送前上下文预览）。
- **明确排除 Phase 3**：`ssh-multihop` 独立发布 crates.io 与中英双语 UI 不在本轮实施范围内。

前后端当前共注册 **69** 个 Tauri command（以 `src-tauri/src/lib.rs` 为准）。

---

# 待用户验收

周计划明细已归档：

- [v0.4](../memory-bank/archive/2026-08/progress.md#v04-已交付周计划归档) FR-250 / 251 / 252
- [v0.5](../memory-bank/archive/2026-08/progress.md#v05-已交付周计划归档) FR-253 / 260 / 221
- [v0.6](../memory-bank/archive/2026-08/progress.md#v06-已交付周计划归档) FR-220 / 261 / 263
- [v0.7](../memory-bank/archive/2026-08/progress.md#v07-已交付周计划归档) FR-266 / 262 / 222
- [v0.8](../memory-bank/archive/2026-08/progress.md#v08-已交付周计划归档) FR-270 / 271 / 272 / 273 / 274 / 275

| 版本 | 代码 | 剩余 | 清单 |
|---|---|---|---|
| v0.4–v0.7 | 已打进 `v0.7.0` | 正式版后 GUI 回归；P0/P1 走补丁 | [RELEASE_CHECKLIST](./RELEASE_CHECKLIST.md) |
| v0.8 | `v0.8.0` 已正式发布（2026-08-29） | 随新版本统一回归即可 | [v0.8](./RELEASE_CHECKLIST.md#v08-发布检查清单) |
| Phase 0–2（`v0.9` 候选） | 已在 `main` 全部编码落地 | 真实桌面 GUI 逐项点检与切版发包决策 | 下方 GUI 手验清单 |

试用期发现的 P0/P1 走补丁，不混进下一版承诺。

Phase 0–2 GUI 手验重点：
1. **Phase 0**：`autoConnect` 启动自动打开顺序及遇 passphrase / 连接错误立即中止；高级页 `读取超时 / 写入超时 / 使用压缩` 置灰与「规划中」标注；连接拖拽排序、分段测试延迟、编辑器高度拖拽与光标单句执行（`⌘↩`）。
2. **Phase 1A（SSH）**：设置弹窗「信任主机」搜索与移除指纹后重连重弹 TOFU；连接表单「从 SSH Config 导入」只读解析与 `ProxyJump` 填充；`SSH Agent` 选项连接握手。
3. **Phase 1B（效率工作台）**：SQL 收藏夹增删改、`:param` 填参运行、分享导出可选打包收藏夹；单层连接分组折叠与组内拖拽；`⌘K` 面板跨连接/表/收藏夹跳转。
4. **Phase 1C（PostgreSQL）**：连接表单 PG SSL 页启用并连接；PG 建表 DDL 预览、同库复制表、整库/单表 Dump 导出导入包含索引与外键/CHECK 约束。
5. **Phase 2（对比 / 图表 / AI）**：对比台「数据对比」差异展示、勾选预览与单事务同步（及 >1 万行/无主键拒绝）；SQL 结果工具栏「图表」切换（折线/柱状/饼图）与复制 PNG；设置「AI 助手」默认关闭、开启后 `⌘I`/诊断/EXPLAIN 优化上下文预览与仅填回不自动执行。
