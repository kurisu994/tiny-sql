// ⌘K 全局快速切换面板检索与目标 Tab 选择逻辑（R3.2）

import type { SqlSnippet } from "@/lib/api/snippets";
import { connectionEnv, envLabel } from "@/lib/connection-meta";
import type { StoredConnection, TableMeta } from "@/lib/tauri-api";
import type { QueryTab } from "@/stores/session-store";

/** 全局命令面板中的可执行动作条目 */
export interface PaletteActionItem {
  kind: "action";
  id: string;
  title: string;
  subtitle: string;
  /** 用于中英文及别名关键词检索的标签 */
  keywords: string[];
  /** 可选展示的快捷键文案（如 ⌘/、⌘T） */
  shortcut?: string;
}

/** 快速面板检索条目联合类型 */
export type PaletteItem =
  | {
      kind: "connection";
      id: string;
      connection: StoredConnection;
      title: string;
      subtitle: string;
    }
  | {
      kind: "table";
      id: string;
      table: TableMeta;
      title: string;
      subtitle: string;
    }
  | {
      kind: "snippet";
      id: string;
      snippet: SqlSnippet;
      title: string;
      subtitle: string;
    }
  | PaletteActionItem;

export interface SearchPaletteInput {
  query: string;
  connections: StoredConnection[];
  tables: TableMeta[];
  snippets: SqlSnippet[];
  openConnectionId: string | null;
  /** 可选全局动作列表：无查询时在末尾展示，有查询时按关键词模糊匹配 */
  actions?: PaletteActionItem[];
  limitPerKind?: number;
}

/**
 * 匹配全局快速面板候选项：连接（name / env / host / group）、
 * 当前会话已加载的表（name / comment）、当前作用域的 SQL 收藏（title / description / sql），
 * 以及可选的全局动作（title / subtitle / keywords / shortcut）。
 */
export function searchPaletteItems({
  query,
  connections,
  tables,
  snippets,
  openConnectionId,
  actions = [],
  limitPerKind = 12,
}: SearchPaletteInput): PaletteItem[] {
  const needle = query.trim().toLowerCase();
  const tokens = needle ? needle.split(/\s+/).filter(Boolean) : [];
  const matches = (fields: Array<string | null | undefined>) => {
    if (!needle) return true;
    const lowered = fields
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map((value) => value.toLowerCase());
    if (lowered.some((value) => value.includes(needle))) return true;
    if (tokens.length > 1) {
      const combined = lowered.join(" ");
      return tokens.every((token) => combined.includes(token));
    }
    return false;
  };

  const results: PaletteItem[] = [];

  // 1. 连接
  let connCount = 0;
  for (const conn of connections) {
    if (connCount >= limitPerKind) break;
    const env = connectionEnv(conn);
    const envText = envLabel(env);
    const endpoint = conn.driver === "sqlite" ? conn.database : `${conn.host}:${conn.port}`;
    if (
      matches([
        conn.name,
        envText,
        env === "none" ? "" : env,
        conn.host,
        conn.group,
        conn.driver === "sqlite" ? conn.database : "",
      ])
    ) {
      const bits = [conn.group?.trim(), envText, endpoint].filter(Boolean);
      results.push({
        kind: "connection",
        id: `conn:${conn.id}`,
        connection: conn,
        title: conn.name,
        subtitle: bits.join(" · "),
      });
      connCount += 1;
    }
  }

  // 2. 当前已打开库的表
  if (openConnectionId) {
    let tableCount = 0;
    for (const table of tables) {
      if (tableCount >= limitPerKind) break;
      if (matches([table.name, table.comment])) {
        results.push({
          kind: "table",
          id: `table:${table.name}`,
          table,
          title: table.name,
          subtitle: table.comment?.trim() || table.tableType,
        });
        tableCount += 1;
      }
    }
  }

  // 3. 当前连接绑定 + 全局通用 SQL 收藏
  let snippetCount = 0;
  for (const snippet of snippets) {
    if (snippetCount >= limitPerKind) break;
    const inScope =
      snippet.connectionId === null ||
      (openConnectionId !== null && snippet.connectionId === openConnectionId);
    if (!inScope) continue;
    if (matches([snippet.title, snippet.description, snippet.sql])) {
      const scopeTag = snippet.connectionId ? "当前连接" : "全局";
      const preview =
        snippet.description.trim() ||
        snippet.sql.replace(/\s+/g, " ").trim().slice(0, 60);
      results.push({
        kind: "snippet",
        id: `snippet:${snippet.id}`,
        snippet,
        title: snippet.title,
        subtitle: `${scopeTag} · ${preview}`,
      });
      snippetCount += 1;
    }
  }

  // 4. 全局动作（无查询时置于末尾展示常用动作，有查询时按标题/副标题/关键词匹配）
  let actionCount = 0;
  for (const action of actions) {
    if (actionCount >= limitPerKind) break;
    if (matches([action.title, action.subtitle, action.shortcut, ...action.keywords])) {
      results.push(action);
      actionCount += 1;
    }
  }

  return results;
}

/**
 * 为选中收藏片段挑选目标 SQL 编辑 tab：
 * 若当前活跃 tab 为浏览模式（`browse !== null`），切到最近的非浏览 SQL tab；
 * 若当前全部为浏览 tab，则返回 `"create"` 由调用方新建 SQL tab。
 */
export function pickSqlTabForSnippet(
  tabs: Pick<QueryTab, "id" | "browse">[],
  activeTabId: string | null,
): { kind: "use"; tabId: string } | { kind: "create" } {
  const active = tabs.find((t) => t.id === activeTabId);
  if (active && active.browse === null) {
    return { kind: "use", tabId: active.id };
  }
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    if (tabs[i].browse === null) {
      return { kind: "use", tabId: tabs[i].id };
    }
  }
  return { kind: "create" };
}

/** 构造全局命令面板默认动作目录的上下文参数 */
export interface BuildGlobalPaletteActionsInput {
  isConnected: boolean;
  theme: "system" | "light" | "dark";
  isDarkNow: boolean;
  density: "compact" | "standard";
  shortcuts: {
    newTab: string;
    openSettings: string;
    shortcutHelp: string;
  };
}

/**
 * 构造 ⌘K 全局命令面板的可执行动作列表：
 * - 始终包含新建连接、外观切换、密度切换、应用设置与快捷键速查；
 * - 仅在已连接态包含新建查询标签页与四大工作区视图切换（浏览 / 对比 / 关系图 / 权限）。
 */
export function buildGlobalPaletteActions({
  isConnected,
  theme,
  isDarkNow,
  density,
  shortcuts,
}: BuildGlobalPaletteActionsInput): PaletteActionItem[] {
  const items: PaletteActionItem[] = [
    {
      kind: "action",
      id: "action:new-connection",
      title: "新建数据库连接",
      subtitle: "打开新建连接表单配置 MySQL / PostgreSQL / SQLite",
      keywords: ["new", "create", "connection", "add", "新建", "连接", "数据库"],
    },
  ];

  if (isConnected) {
    items.push(
      {
        kind: "action",
        id: "action:new-tab",
        title: "新建查询标签页",
        subtitle: "在当前连接工作台打开新的 SQL 标签页",
        keywords: ["new", "tab", "query", "sql", "新建", "查询", "标签"],
        shortcut: shortcuts.newTab,
      },
      {
        kind: "action",
        id: "action:workspace-browse",
        title: "切换到数据与查询工作台",
        subtitle: "查看对象树、SQL 查询与表数据浏览",
        keywords: ["browse", "query", "workbench", "sql", "浏览", "查询", "工作台"],
      },
      {
        kind: "action",
        id: "action:workspace-compare",
        title: "切换到结构与数据对比台",
        subtitle: "结构对比、数据对比与表数据拷贝",
        keywords: ["compare", "diff", "sync", "copy", "对比", "同步", "拷贝"],
      },
      {
        kind: "action",
        id: "action:workspace-er",
        title: "切换到 ER 关系图",
        subtitle: "查看当前库表结构、外键连线与虚拟关联",
        keywords: ["er", "diagram", "graph", "relation", "关系图", "实体"],
      },
      {
        kind: "action",
        id: "action:workspace-privilege",
        title: "切换到用户与权限管理",
        subtitle: "管理数据库账号与权限矩阵",
        keywords: ["privilege", "grant", "user", "role", "权限", "账号"],
      },
    );
  }

  items.push(
    {
      kind: "action",
      id: "action:toggle-theme",
      title: isDarkNow ? "切换为浅色外观" : "切换为深色外观",
      subtitle: `当前外观：${theme === "system" ? "跟随系统" : theme === "dark" ? "深色" : "浅色"}`,
      keywords: ["theme", "dark", "light", "appearance", "外观", "深色", "浅色", "暗色", "主题"],
    },
    {
      kind: "action",
      id: "action:toggle-density",
      title: density === "compact" ? "切换为标准密度" : "切换为紧凑密度",
      subtitle: `当前密度：${density === "compact" ? "紧凑（24px）" : "标准（28px）"}`,
      keywords: ["density", "compact", "standard", "密度", "紧凑", "标准", "行高"],
    },
    {
      kind: "action",
      id: "action:open-settings",
      title: "打开应用设置",
      subtitle: "通用偏好、编辑器、主密码安全与 AI 副驾驶配置",
      keywords: ["settings", "preferences", "config", "设置", "偏好"],
      shortcut: shortcuts.openSettings,
    },
    {
      kind: "action",
      id: "action:shortcut-help",
      title: "查看键盘快捷键列表",
      subtitle: "展示全局、查询与数据网格快捷键速查",
      keywords: ["shortcut", "keyboard", "keymap", "help", "快捷键", "热键", "速查"],
      shortcut: shortcuts.shortcutHelp,
    },
  );

  return items;
}
