// ⌘K 全局快速切换面板检索与目标 Tab 选择逻辑（R3.2）

import type { SqlSnippet } from "@/lib/api/snippets";
import { connectionEnv, envLabel } from "@/lib/connection-meta";
import type { StoredConnection, TableMeta } from "@/lib/tauri-api";
import type { QueryTab } from "@/stores/session-store";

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
    };

export interface SearchPaletteInput {
  query: string;
  connections: StoredConnection[];
  tables: TableMeta[];
  snippets: SqlSnippet[];
  openConnectionId: string | null;
  limitPerKind?: number;
}

/**
 * 匹配全局快速面板候选项：连接（name / env / host / group）、
 * 当前会话已加载的表（name / comment）、以及当前作用域的 SQL 收藏（title / description / sql）。
 */
export function searchPaletteItems({
  query,
  connections,
  tables,
  snippets,
  openConnectionId,
  limitPerKind = 12,
}: SearchPaletteInput): PaletteItem[] {
  const needle = query.trim().toLowerCase();
  const matches = (fields: Array<string | null | undefined>) => {
    if (!needle) return true;
    return fields.some((value) =>
      typeof value === "string" && value.toLowerCase().includes(needle),
    );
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
