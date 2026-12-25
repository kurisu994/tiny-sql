import { describe, expect, it } from "vitest";

import type { SqlSnippet } from "@/lib/api/snippets";
import {
  pickSqlTabForSnippet,
  searchPaletteItems,
} from "@/lib/command-palette";
import type { StoredConnection, TableMeta } from "@/lib/tauri-api";

function makeConn(
  id: string,
  name: string,
  patch: Partial<StoredConnection> = {},
): StoredConnection {
  return {
    id,
    name,
    driver: "mysql",
    host: "10.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "app",
    ssh: { enabled: false, hops: [] },
    ssl: {
      mode: "disabled",
      caPath: "",
      clientCertPath: "",
      clientKeyPath: "",
    },
    advanced: {
      keepAliveEnabled: true,
      keepAliveIntervalSeconds: 60,
      keepAliveFailureThreshold: 3,
      connectTimeoutEnabled: true,
      connectTimeoutSeconds: 30,
      readTimeoutEnabled: false,
      readTimeoutSeconds: 30,
      writeTimeoutEnabled: true,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
    env: "none",
    group: null,
    ...patch,
  };
}

describe("command-palette", () => {
  const connections = [
    makeConn("c1", "交易主库", {
      env: "prod",
      host: "db-prod.internal",
      group: "核心交易",
    }),
    makeConn("c2", "报表库", {
      env: "dev",
      host: "10.9.9.9",
      group: "数据分析",
    }),
  ];
  const tables: TableMeta[] = [
    { name: "orders", tableType: "BASE TABLE", rows: 120, comment: "订单表" },
    { name: "users", tableType: "BASE TABLE", rows: 10, comment: "用户" },
  ];
  const snippets: SqlSnippet[] = [
    {
      id: "s-global",
      title: "活跃连接数",
      sql: "SHOW PROCESSLIST",
      connectionId: null,
      description: "查看线程",
      updatedAt: "2026-12-25T09:00:00Z",
    },
    {
      id: "s-c1",
      title: "按单号查订单",
      sql: "SELECT * FROM orders WHERE id = :order_id",
      connectionId: "c1",
      description: "",
      updatedAt: "2026-12-25T09:01:00Z",
    },
    {
      id: "s-c2",
      title: "c2 专属报表",
      sql: "SELECT * FROM bi_daily",
      connectionId: "c2",
      description: "",
      updatedAt: "2026-12-25T09:02:00Z",
    },
  ];

  it("按连接名、环境标签、Host 与分组检索连接", () => {
    expect(
      searchPaletteItems({
        query: "生产",
        connections,
        tables,
        snippets,
        openConnectionId: "c1",
      }).map((i) => i.id),
    ).toEqual(["conn:c1"]);

    expect(
      searchPaletteItems({
        query: "db-prod",
        connections,
        tables,
        snippets,
        openConnectionId: "c1",
      }).map((i) => i.id),
    ).toEqual(["conn:c1"]);

    expect(
      searchPaletteItems({
        query: "数据分析",
        connections,
        tables,
        snippets,
        openConnectionId: "c1",
      }).map((i) => i.id),
    ).toEqual(["conn:c2"]);
  });

  it("检索当前连接表与当前作用域的 SQL 收藏（排除其他连接绑定片段）", () => {
    const items = searchPaletteItems({
      query: "orders",
      connections,
      tables,
      snippets,
      openConnectionId: "c1",
    });
    expect(items.map((i) => i.id)).toEqual(["table:orders", "snippet:s-c1"]);

    // 确认不会匹配到绑定在 c2 的片段
    const allForC1 = searchPaletteItems({
      query: "报表",
      connections,
      tables,
      snippets,
      openConnectionId: "c1",
    });
    expect(allForC1.map((i) => i.id)).toEqual(["conn:c2"]);
  });

  it("未打开任何连接时不返回表项且仅返回全局收藏", () => {
    const items = searchPaletteItems({
      query: "",
      connections,
      tables,
      snippets,
      openConnectionId: null,
    });
    expect(items.map((i) => i.id)).toEqual([
      "conn:c1",
      "conn:c2",
      "snippet:s-global",
    ]);
  });

  it("pickSqlTabForSnippet 在 browse tab 上时优先切回最近 SQL tab，否则指示新建", () => {
    expect(
      pickSqlTabForSnippet(
        [
          { id: "sql-1", browse: null },
          { id: "browse-1", browse: {} as never },
        ],
        "browse-1",
      ),
    ).toEqual({ kind: "use", tabId: "sql-1" });

    expect(
      pickSqlTabForSnippet(
        [{ id: "browse-1", browse: {} as never }],
        "browse-1",
      ),
    ).toEqual({ kind: "create" });

    expect(
      pickSqlTabForSnippet(
        [
          { id: "sql-1", browse: null },
          { id: "sql-2", browse: null },
        ],
        "sql-1",
      ),
    ).toEqual({ kind: "use", tabId: "sql-1" });
  });
});
