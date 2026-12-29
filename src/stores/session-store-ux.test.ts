import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { metadataCache } from "@/lib/metadata-cache";
import type { DriverKind, StoredConnection } from "@/lib/tauri-api";
import { useSecurityStore } from "@/stores/security-store";
import {
  selectActiveTab,
  useSessionStore,
  type QueryTab,
} from "@/stores/session-store";

const mockInvoke = vi.mocked(invoke);

function makeConn(
  driver: DriverKind,
  database = "app",
  id = "c1",
): StoredConnection {
  return {
    id,
    name: `${driver}-${id}`,
    driver,
    host: driver === "sqlite" ? "" : "127.0.0.1",
    port: driver === "postgresql" ? 5432 : driver === "sqlite" ? 0 : 3306,
    user: driver === "sqlite" ? "" : "tester",
    password: "",
    database,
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
      writeTimeoutEnabled: false,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
  };
}

function makeTab(id: string, overrides: Partial<QueryTab> = {}): QueryTab {
  return {
    id,
    title: `查询 ${id}`,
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
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockInvoke.mockReset();
  metadataCache.clear();
  useSecurityStore.setState({
    status: "disabled",
    canPersistPassphrase: false,
    initialized: true,
  });
  useSessionStore.setState({
    openId: null,
    runtimeSessionId: null,
    activeConnection: null,
    status: "idle",
    errorMsg: null,
    pendingDbSwitch: null,
    switchedDatabase: null,
    passphraseFor: null,
    databases: [],
    expandedDb: null,
    selectedDb: null,
    schemas: [],
    expandedSchema: null,
    selectedSchema: null,
    tables: [],
    expandedTable: null,
    tableColumns: [],
    columnsByTable: {},
    indexesByTable: {},
    constraintsByTable: {},
    triggersByTable: {},
    loadingColumns: false,
    refreshingMetadata: false,
    loadingData: false,
    tabs: [makeTab("1")],
    activeTabId: "1",
    hopStatuses: {},
    databaseRtt: { rttState: "idle", rttMs: null },
    lostHops: [],
    openSessions: [],
    workspace: "browse",
  });
});

describe("session-store v0.10 体验优化", () => {
  it("打开 SQLite 连接自动激活并展开 main 库并加载表列表", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "connection_open") return Promise.resolve("sess-sqlite");
      if (cmd === "db_list_databases") {
        return Promise.resolve([
          { name: "temp", isCurrent: false, temporary: true },
          { name: "main", isCurrent: true, temporary: false },
        ]);
      }
      if (cmd === "db_list_tables") {
        return Promise.resolve([
          { name: "notes", tableType: "BASE TABLE", rows: 5, comment: null },
        ]);
      }
      return Promise.resolve(null);
    });

    await useSessionStore
      .getState()
      .open("c-sqlite", undefined, makeConn("sqlite", "/tmp/demo.db", "c-sqlite"));

    const state = useSessionStore.getState();
    expect(state.status).toBe("connected");
    expect(state.selectedDb).toBe("main");
    expect(state.expandedDb).toBe("main");
    expect(state.tables.map((t) => t.name)).toEqual(["notes"]);
  });

  it("打开 PostgreSQL 连接自动激活当前库与默认 Schema 并加载表列表", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "connection_open") return Promise.resolve("sess-pg");
      if (cmd === "db_list_databases") {
        return Promise.resolve([
          { name: "postgres", isCurrent: false },
          { name: "analytics", isCurrent: true },
        ]);
      }
      if (cmd === "db_list_schemas") {
        return Promise.resolve([
          { name: "audit", isDefault: false },
          { name: "public", isDefault: true },
        ]);
      }
      if (cmd === "db_list_tables") {
        return Promise.resolve([
          { name: "events", tableType: "BASE TABLE", rows: 10, comment: null },
        ]);
      }
      return Promise.resolve(null);
    });

    await useSessionStore
      .getState()
      .open("c-pg", undefined, makeConn("postgresql", "postgres", "c-pg"));

    const state = useSessionStore.getState();
    expect(state.selectedDb).toBe("analytics");
    expect(state.expandedDb).toBe("analytics");
    expect(state.selectedSchema).toBe("public");
    expect(state.expandedSchema).toBe("public");
    expect(state.tables.map((t) => t.name)).toEqual(["events"]);
  });

  it("旧单测未 mock db_list_tables/db_list_schemas 返回 undefined 时安全落为空数组且不写入缓存", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "connection_open") return Promise.resolve("sess-1");
      if (cmd === "db_list_databases") {
        return Promise.resolve([{ name: "app", isCurrent: true }]);
      }
      return Promise.resolve(undefined);
    });

    await useSessionStore
      .getState()
      .open("c1", undefined, makeConn("mysql", "app", "c1"));

    const state = useSessionStore.getState();
    expect(state.selectedDb).toBe("app");
    expect(state.tables).toEqual([]);
    expect(
      metadataCache.get({
        connectionId: "c1",
        driver: "mysql",
        database: "app",
        schema: null,
        resource: "tables",
      }),
    ).toBeUndefined();
  });

  it("cancelConnect 立即复位为 idle 并自动销毁迟到的连接握手防止孤儿隧道", async () => {
    const openDeferred = deferred<string>();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "connection_open") return openDeferred.promise;
      if (cmd === "connection_close") return Promise.resolve(undefined);
      return Promise.resolve(null);
    });

    const opening = useSessionStore
      .getState()
      .open("c-slow", undefined, makeConn("mysql", "app", "c-slow"));

    expect(useSessionStore.getState().status).toBe("connecting");

    await useSessionStore.getState().cancelConnect();
    expect(useSessionStore.getState().status).toBe("idle");
    expect(useSessionStore.getState().openId).toBeNull();
    expect(mockInvoke).toHaveBeenCalledWith("connection_close", {
      id: "c-slow",
      expectedSessionId: null,
    });

    // 迟到的 connection_open 最终 resolve：必须自动调用 connection_close(id, lateSessionId) 销毁
    openDeferred.resolve("late-session-99");
    await opening;

    expect(useSessionStore.getState().status).toBe("idle");
    expect(useSessionStore.getState().openId).toBeNull();
    expect(mockInvoke).toHaveBeenCalledWith("connection_close", {
      id: "c-slow",
      expectedSessionId: "late-session-99",
    });
  });

  it("reconnect 途中 cancelConnect 会同步从 openSessions 移除已关闭会话并销毁迟到重连", async () => {
    const conn = makeConn("mysql", "app", "c-reconn");
    const reconnDeferred = deferred<string>();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "connection_reconnect") return reconnDeferred.promise;
      if (cmd === "connection_close") return Promise.resolve(undefined);
      return Promise.resolve(null);
    });

    useSessionStore.setState({
      openId: "c-reconn",
      runtimeSessionId: "sess-old",
      activeConnection: conn,
      status: "connected",
      openSessions: [
        { id: "c-reconn", sessionId: "sess-old", connection: conn },
        {
          id: "c-other",
          sessionId: "sess-other",
          connection: makeConn("mysql", "other", "c-other"),
        },
      ],
    });

    const reconnecting = useSessionStore.getState().reconnect(conn);
    await vi.waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith(
        "connection_reconnect",
        expect.anything(),
      ),
    );
    expect(useSessionStore.getState().status).toBe("connecting");

    await useSessionStore.getState().cancelConnect();
    const afterCancel = useSessionStore.getState();
    expect(afterCancel.status).toBe("idle");
    expect(afterCancel.openSessions.map((item) => item.id)).toEqual(["c-other"]);

    reconnDeferred.resolve("late-reconn-88");
    await reconnecting;
    expect(mockInvoke).toHaveBeenCalledWith("connection_close", {
      id: "c-reconn",
      expectedSessionId: "late-reconn-88",
    });
  });

  it("duplicateTab / closeOtherTabs / closeTabsToRight 正确维护标签集合与活跃焦点", async () => {
    mockInvoke.mockResolvedValue(undefined);
    useSessionStore.setState({
      openId: "c1",
      status: "connected",
      tabs: [
        makeTab("a", { title: "查询 A", sqlText: "SELECT 'a'" }),
        makeTab("b", { title: "查询 B", sqlText: "SELECT 'b'" }),
        makeTab("c", { title: "查询 C", sqlText: "SELECT 'c'" }),
      ],
      activeTabId: "a",
    });

    // 复制标签 A：插入到 A 右侧并激活
    useSessionStore.getState().duplicateTab("a");
    let tabs = useSessionStore.getState().tabs;
    expect(tabs.map((t) => t.title)).toEqual([
      "查询 A",
      "查询 A 副本",
      "查询 B",
      "查询 C",
    ]);
    const dupId = tabs[1].id;
    expect(useSessionStore.getState().activeTabId).toBe(dupId);
    expect(tabs[1].sqlText).toBe("SELECT 'a'");

    // 关闭 dupId 右侧标签（移除 B、C）
    await useSessionStore.getState().closeTabsToRight(dupId);
    tabs = useSessionStore.getState().tabs;
    expect(tabs.map((t) => t.title)).toEqual(["查询 A", "查询 A 副本"]);

    // 关闭除 A 外的其他标签（移除副本）
    await useSessionStore.getState().closeOtherTabs("a");
    tabs = useSessionStore.getState().tabs;
    expect(tabs.map((t) => t.id)).toEqual(["a"]);
    expect(useSessionStore.getState().activeTabId).toBe("a");
  });

  it("executeSql 在执行完成后写入非负 lastExecutionMs 耗时", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "db_query") {
        return Promise.resolve({
          columns: ["v"],
          rows: [["1"]],
          truncated: false,
        });
      }
      return Promise.resolve(undefined);
    });
    useSessionStore.setState({
      openId: "c1",
      status: "connected",
      activeConnection: makeConn("mysql", "app", "c1"),
      tabs: [makeTab("1")],
      activeTabId: "1",
    });

    await useSessionStore.getState().executeSql("SELECT 1");
    const active = selectActiveTab(useSessionStore.getState());
    expect(active?.lastExecutionMs).not.toBeNull();
    expect(typeof active?.lastExecutionMs).toBe("number");
    expect((active?.lastExecutionMs ?? -1) >= 0).toBe(true);
  });
});
