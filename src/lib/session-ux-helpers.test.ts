import { describe, expect, it } from "vitest";

import {
  buildSelectPreviewSql,
  computeTabCloseBatch,
  formatQueryDurationMs,
  pickInitialDatabase,
  pickInitialSchema,
  sortQuickConnections,
} from "@/lib/session-ux-helpers";
import type { StoredConnection } from "@/lib/tauri-api";
import type { QueryTab } from "@/stores/session-store";

function makeConn(
  id: string,
  lastUsedAt?: string | null,
): StoredConnection {
  return {
    id,
    name: id,
    driver: "mysql",
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "",
    ssh: { enabled: false, hops: [] },
    ssl: { mode: "disabled", caPath: "", clientCertPath: "", clientKeyPath: "" },
    advanced: {
      keepAliveEnabled: true,
      keepAliveIntervalSeconds: 60,
      keepAliveFailureThreshold: 3,
      connectTimeoutEnabled: true,
      connectTimeoutSeconds: 30,
      readTimeoutEnabled: false,
      readTimeoutSeconds: 30,
      writeTimeoutEnabled: false,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
    lastUsedAt: lastUsedAt ?? null,
  };
}

function makeTab(id: string): QueryTab {
  return {
    id,
    title: id,
    sqlText: "SELECT 1",
    initialSql: "SELECT 1",
    rowSet: null,
    loadingData: false,
    queryRunning: false,
    currentQueryId: null,
    queryErrorMsg: null,
    selectedTable: null,
    transaction: null,
    browse: null,
    multiResults: null,
    activeResultIndex: 0,
    lastErrorKey: null,
    filePath: null,
    lastExecutionMs: null,
  };
}

describe("pickInitialDatabase", () => {
  it("SQLite 优先 main，其次首个非临时库", () => {
    expect(
      pickInitialDatabase(
        [
          { name: "temp", isCurrent: false, temporary: true },
          { name: "aux", isCurrent: false, temporary: false },
          { name: "main", isCurrent: true, temporary: false },
        ],
        { driver: "sqlite", database: "/tmp/a.db" },
      ),
    ).toBe("main");

    expect(
      pickInitialDatabase(
        [
          { name: "temp", isCurrent: false, temporary: true },
          { name: "attached", isCurrent: false, temporary: false },
        ],
        { driver: "sqlite", database: "/tmp/a.db" },
      ),
    ).toBe("attached");

    expect(
      pickInitialDatabase(
        [{ name: "temp", isCurrent: false, temporary: true }],
        { driver: "sqlite", database: "/tmp/a.db" },
      ),
    ).toBeNull();
  });

  it("PostgreSQL 优先 isCurrent，其次匹配连接配置的 database", () => {
    expect(
      pickInitialDatabase(
        [
          { name: "postgres", isCurrent: false },
          { name: "analytics", isCurrent: true },
        ],
        { driver: "postgresql", database: "postgres" },
      ),
    ).toBe("analytics");

    expect(
      pickInitialDatabase(
        [
          { name: "postgres", isCurrent: false },
          { name: "app", isCurrent: false },
        ],
        { driver: "postgresql", database: " app " },
      ),
    ).toBe("app");
  });

  it("MySQL 优先匹配连接配置的 database，其次回退 isCurrent", () => {
    expect(
      pickInitialDatabase(
        [
          { name: "mysql", isCurrent: true },
          { name: "shop", isCurrent: false },
        ],
        { driver: "mysql", database: " shop " },
      ),
    ).toBe("shop");

    expect(
      pickInitialDatabase(
        [
          { name: "sys", isCurrent: false },
          { name: "app", isCurrent: true },
        ],
        { driver: "mysql", database: "" },
      ),
    ).toBe("app");
  });

  it("对空数组或 undefined 安全返回 null", () => {
    expect(pickInitialDatabase([], null)).toBeNull();
    expect(pickInitialDatabase(undefined, null)).toBeNull();
  });
});

describe("pickInitialSchema", () => {
  it("优先 isDefault，其次 public，再次首项", () => {
    expect(
      pickInitialSchema([
        { name: "public", isDefault: false },
        { name: "app", isDefault: true },
      ]),
    ).toBe("app");

    expect(
      pickInitialSchema([
        { name: "audit", isDefault: false },
        { name: "public", isDefault: false },
      ]),
    ).toBe("public");

    expect(
      pickInitialSchema([
        { name: "analytics", isDefault: false },
        { name: "billing", isDefault: false },
      ]),
    ).toBe("analytics");

    expect(pickInitialSchema([])).toBeNull();
  });
});

describe("sortQuickConnections", () => {
  it("按 lastUsedAt 倒序优先排列，无 lastUsedAt 的保持原顺序并截取前 4 条", () => {
    const list = [
      makeConn("c1", null),
      makeConn("c2", "2026-12-20T08:00:00Z"),
      makeConn("c3", null),
      makeConn("c4", "2026-12-28T10:00:00Z"),
      makeConn("c5", "2026-12-25T12:00:00Z"),
      makeConn("c6", null),
    ];
    expect(sortQuickConnections(list).map((c) => c.id)).toEqual([
      "c4",
      "c5",
      "c2",
      "c1",
    ]);
  });
});

describe("buildSelectPreviewSql / formatQueryDurationMs / computeTabCloseBatch", () => {
  it("按方言生成安全转义的 SELECT 预览语句", () => {
    expect(
      buildSelectPreviewSql("mysql", {
        database: "app",
        schema: null,
        table: "order`items",
      }),
    ).toBe("SELECT * FROM `app`.`order``items` LIMIT 100;");

    expect(
      buildSelectPreviewSql("postgresql", {
        database: "app",
        schema: "public",
        table: 'user"logs',
      }),
    ).toBe('SELECT * FROM "public"."user""logs" LIMIT 100;');

    expect(
      buildSelectPreviewSql("sqlite", {
        database: "main",
        schema: null,
        table: "notes",
      }),
    ).toBe('SELECT * FROM "main"."notes" LIMIT 100;');
  });

  it("格式化查询耗时涵盖小数毫秒、整数毫秒与秒", () => {
    expect(formatQueryDurationMs(2.44)).toBe("2.4 ms");
    expect(formatQueryDurationMs(48.6)).toBe("49 ms");
    expect(formatQueryDurationMs(1250)).toBe("1.25 s");
  });

  it("准确计算关闭其他与关闭右侧的待关标签", () => {
    const tabs = [makeTab("t1"), makeTab("t2"), makeTab("t3"), makeTab("t4")];
    expect(computeTabCloseBatch(tabs, "others", "t2").map((t) => t.id)).toEqual([
      "t1",
      "t3",
      "t4",
    ]);
    expect(computeTabCloseBatch(tabs, "right", "t2").map((t) => t.id)).toEqual([
      "t3",
      "t4",
    ]);
    expect(computeTabCloseBatch(tabs, "right", "t4")).toEqual([]);
  });
});
