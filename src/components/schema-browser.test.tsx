import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/components/sql-code-editor", () => ({
  SqlCodeEditor: () => <div data-testid="sql-editor" />,
}));
vi.mock("@/components/topology-graph", () => ({
  TopologyGraph: () => <div data-testid="topology" />,
}));

import { invoke } from "@tauri-apps/api/core";

import { ResultTable, SchemaBrowser } from "@/components/schema-browser";
import { metadataCache } from "@/lib/metadata-cache";
import { translateError, type StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

const connection: StoredConnection = {
  id: "c1",
  name: "local",
  driver: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "tester",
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
    keepAliveEnabled: false,
    keepAliveIntervalSeconds: 240,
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
};

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  metadataCache.clear();
  useConfirmStore.getState().cancelAll();
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    requestedSettingsTab: null,
  });
  useSessionStore.setState({
    openId: "c1",
    runtimeSessionId: "session-old",
    activeConnection: connection,
    status: "connected",
    workspace: "browse",
    databases: [{ name: "app", isCurrent: true }],
    expandedDb: "app",
    selectedDb: "app",
    schemas: [],
    expandedSchema: null,
    selectedSchema: null,
    tables: [
      { name: "users", tableType: "BASE TABLE", rows: 1, comment: "用户表" },
    ],
    expandedTable: "users",
    tableColumns: [
      {
        name: "id",
        dataType: "bigint unsigned",
        nullable: false,
        columnKey: "PRI",
        defaultValue: "0",
        comment: "用户编号",
      },
    ],
    columnsByTable: {
      users: [
        {
          name: "id",
          dataType: "bigint unsigned",
          nullable: false,
          columnKey: "PRI",
          defaultValue: "0",
          comment: "用户编号",
        },
      ],
    },
    loadingColumns: false,
    refreshingMetadata: false,
    loadingData: false,
    tabs: [
      {
        id: "tab-1",
        title: "查询 1",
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
      },
    ],
    activeTabId: "tab-1",
    errorMsg: null,
    pendingDbSwitch: null,
    hopStatuses: {},
    lostHops: [],
  });
});

describe("SchemaBrowser column tree", () => {
  it("展示列类型、nullable、key、default 与 comment", () => {
    render(<SchemaBrowser connection={connection} />);

    expect(screen.getByText("id")).toBeInTheDocument();
    expect(screen.getByText("bigint unsigned")).toBeInTheDocument();
    expect(screen.getByText("NOT NULL")).toBeInTheDocument();
    expect(screen.getByText("PRI")).toBeInTheDocument();
    expect(screen.getByText("默认 0")).toBeInTheDocument();
    expect(screen.getByText("用户编号")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "收起 users 的列" }),
    ).toBeInTheDocument();
  });

  it("手动刷新当前数据库对象", async () => {
    vi.mocked(invoke).mockImplementation((command: string) => {
      const result: Record<string, unknown> = {
        db_list_databases: [{ name: "app", isCurrent: true }],
        db_list_tables: [
          { name: "users", tableType: "BASE TABLE", rows: 1, comment: null },
        ],
        db_list_columns: [
          {
            name: "fresh_column",
            dataType: "text",
            nullable: true,
            columnKey: "",
            defaultValue: null,
            comment: null,
          },
        ],
      };
      return Promise.resolve(result[command]);
    });
    render(<SchemaBrowser connection={connection} />);

    fireEvent.click(screen.getByRole("button", { name: "刷新数据库对象" }));

    await waitFor(() =>
      expect(screen.getByText("fresh_column")).toBeInTheDocument(),
    );
  });

  it("隧道断开提示可立即重连", async () => {
    useSessionStore.setState({ lostHops: [0] });
    vi.mocked(invoke).mockImplementation((command: string) => {
      const result: Record<string, unknown> = {
        connection_reconnect: "session-new",
        db_list_databases: [{ name: "app", isCurrent: true }],
      };
      return Promise.resolve(result[command]);
    });
    render(<SchemaBrowser connection={connection} />);

    fireEvent.click(screen.getByRole("button", { name: "立即重连" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("connection_reconnect", {
        id: "c1",
        expectedSessionId: "session-old",
        passphrase: null,
        databaseOverride: null,
      }),
    );
    await waitFor(() =>
      expect(useSessionStore.getState().status).toBe("connected"),
    );
    expect(useSessionStore.getState().runtimeSessionId).toBe("session-new");
  });
});

describe("SchemaBrowser Apple HIG 工作台契约与快捷键隔离", () => {
  it("保持 re-export ResultTable 兼容 browse-view 引用", () => {
    expect(typeof ResultTable).toBe("function");
  });

  it("⌥⌘S / ⌥⌘B / ⌃⌘S 绝不误触发 ⌘S 保存 SQL，仅精确 ⌘S 触发保存", async () => {
    const saveSpy = vi.fn().mockResolvedValue("saved");
    useSessionStore.setState({
      saveTabToFile: saveSpy,
      tabs: [
        {
          id: "tab-1",
          title: "demo.sql",
          sqlText: "SELECT 42",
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
          filePath: "/tmp/demo.sql",
        },
      ],
    });

    const isMac = /mac|iphone|ipad|ipod/i.test(
      navigator.platform || navigator.userAgent || "",
    );
    const mod = isMac ? { metaKey: true, ctrlKey: false } : { metaKey: false, ctrlKey: true };

    render(<SchemaBrowser connection={connection} />);

    // ⌥⌘S（含 macOS Option 产生的扩展字符 ß）：切换连接侧栏，绝不保存 SQL
    fireEvent.keyDown(window, {
      ...mod,
      altKey: true,
      key: isMac ? "ß" : "s",
      code: "KeyS",
    });
    expect(useSettingsStore.getState().sidebarCollapsed).toBe(true);
    expect(saveSpy).not.toHaveBeenCalled();

    // ⌥⌘B：折叠对象树侧栏，绝不保存 SQL
    expect(
      screen.getByRole("complementary", { name: "数据库对象浏览器" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, {
      ...mod,
      altKey: true,
      key: isMac ? "∫" : "b",
      code: "KeyB",
    });
    expect(
      screen.queryByRole("complementary", { name: "数据库对象浏览器" }),
    ).not.toBeInTheDocument();
    expect(saveSpy).not.toHaveBeenCalled();

    // ⌃⌘S（双修饰键）：绝不触发保存 SQL
    fireEvent.keyDown(window, {
      metaKey: true,
      ctrlKey: true,
      altKey: false,
      key: "s",
      code: "KeyS",
    });
    expect(saveSpy).not.toHaveBeenCalled();

    // 精确主修饰键 + S：触发保存当前 SQL 文件
    fireEvent.keyDown(window, {
      ...mod,
      altKey: false,
      shiftKey: false,
      key: "s",
      code: "KeyS",
    });
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith("tab-1", "/tmp/demo.sql"),
    );
  });

  it("点击表时显式传递 { database, schema } 目标给 selectTable（P0-01）", async () => {
    const selectTableSpy = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ selectTable: selectTableSpy });

    render(<SchemaBrowser connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "users" }));

    await waitFor(() =>
      expect(selectTableSpy).toHaveBeenCalledWith("users", {
        database: "app",
        schema: null,
      }),
    );
  });

  it("关闭存在未提交草稿的浏览 Tab 触发 confirmDiscardTabChanges，提交中时直接阻断", async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    const closeTabSpy = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({
      closeTab: closeTabSpy,
      tabs: [
        {
          id: "tab-browse",
          title: "users",
          sqlText: "",
          initialSql: "",
          rowSet: null,
          loadingData: false,
          queryRunning: false,
          currentQueryId: null,
          queryErrorMsg: null,
          selectedTable: "users",
          transaction: null,
          browse: {
            connectionId: "c1",
            database: "app",
            schema: null,
            table: "users",
            filters: [],
            order: null,
            page: 0,
            pageSize: 100,
            total: 1,
            hasNextPage: false,
            editable: true,
            pkColumns: ["id"],
            // 故意关闭 editMode 但保留未提交草稿（P0-06 核心回归点）
            editMode: false,
            pendingEdits: [
              {
                rowKey: '["1"]',
                kind: "update",
                original: { id: "1", name: "old" },
                values: { name: "new" },
              },
            ],
            submitting: false,
          },
          multiResults: null,
          activeResultIndex: 0,
          lastErrorKey: null,
          filePath: null,
        },
      ],
      activeTabId: "tab-browse",
    });

    render(<SchemaBrowser connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭 users" }));

    await waitFor(() =>
      expect(useConfirmStore.getState().current).not.toBeNull(),
    );
    expect(useConfirmStore.getState().current?.message).toContain("未提交的表格编辑");
    // 取消后不关闭
    useConfirmStore.getState().respond(false);
    await waitFor(() =>
      expect(useConfirmStore.getState().current).toBeNull(),
    );
    expect(closeTabSpy).not.toHaveBeenCalled();

    // 模拟提交中状态：必须弹出阻断提示且无论如何不得关闭
    act(() => {
      useSessionStore.setState((s) => ({
        tabs: s.tabs.map((t) =>
          t.browse ? { ...t, browse: { ...t.browse, submitting: true } } : t,
        ),
      }));
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭 users" }));
    await waitFor(() =>
      expect(useConfirmStore.getState().current?.hideCancel).toBe(true),
    );
    useConfirmStore.getState().respond(true);
    await waitFor(() =>
      expect(useConfirmStore.getState().current).toBeNull(),
    );
    expect(closeTabSpy).not.toHaveBeenCalled();
  });

  it("SSH 主机指纹不匹配告警仅提供前往设置信任主机的只读跳转", () => {
    useSessionStore.setState({
      errorMsg: translateError("error.ssh.host_key_mismatch"),
    });
    render(<SchemaBrowser connection={connection} />);

    const jumpBtn = screen.getByRole("button", { name: "前往设置 → 信任主机" });
    fireEvent.click(jumpBtn);
    expect(useSettingsStore.getState().requestedSettingsTab).toBe(
      "trusted-hosts",
    );
  });

  it("跨库浏览 app.users 后切换侧栏至 analytics，新建表以 analytics 为目标而非 app", async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    useSessionStore.setState({
      databases: [
        { name: "app", isCurrent: true },
        { name: "analytics", isCurrent: false },
      ],
      selectedDb: "analytics",
      expandedDb: "analytics",
      tabs: [
        {
          id: "tab-browse-app",
          title: "users",
          sqlText: "",
          initialSql: "",
          rowSet: null,
          loadingData: false,
          queryRunning: false,
          currentQueryId: null,
          queryErrorMsg: null,
          selectedTable: "users",
          transaction: null,
          browse: {
            connectionId: "c1",
            database: "app",
            schema: null,
            table: "users",
            filters: [],
            order: null,
            page: 0,
            pageSize: 100,
            total: 1,
            hasNextPage: false,
            editable: true,
            pkColumns: ["id"],
            editMode: false,
            pendingEdits: [],
            submitting: false,
          },
          multiResults: null,
          activeResultIndex: 0,
          lastErrorKey: null,
          filePath: null,
        },
      ],
      activeTabId: "tab-browse-app",
    });

    render(<SchemaBrowser connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "新建表" }));

    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveTextContent("analytics"),
    );
  });

  it("收藏 Popover 存在未保存草稿时按 Esc 触发确认拦截，取消后保留草稿、确认后关闭", async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    render(<SchemaBrowser connection={connection} />);

    fireEvent.click(screen.getByRole("button", { name: "收藏" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "新建收藏" })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "新建收藏" }));
    const titleInput = screen.getByLabelText("收藏标题");
    fireEvent.change(titleInput, { target: { value: "每日巡检" } });

    // 按 Esc 关闭 Popover：必须拦截并弹出确认，不得静默丢弃草稿
    fireEvent.keyDown(titleInput, { key: "Escape" });

    await waitFor(() =>
      expect(useConfirmStore.getState().current).not.toBeNull(),
    );
    expect(useConfirmStore.getState().current?.title).toBe(
      "放弃未保存的收藏草稿",
    );

    // 点取消：Popover 仍打开且用户输入保留
    act(() => {
      useConfirmStore.getState().respond(false);
    });
    await waitFor(() =>
      expect(useConfirmStore.getState().current).toBeNull(),
    );
    expect(screen.getByLabelText("收藏标题")).toHaveValue("每日巡检");

    // 再次按 Esc 并确认放弃：Popover 正常关闭
    fireEvent.keyDown(screen.getByLabelText("收藏标题"), { key: "Escape" });
    await waitFor(() =>
      expect(useConfirmStore.getState().current).not.toBeNull(),
    );
    act(() => {
      useConfirmStore.getState().respond(true);
    });
    await waitFor(() =>
      expect(
        screen.queryByLabelText("收藏标题"),
      ).not.toBeInTheDocument(),
    );
  });

  it("对象树展开表时展示表级触发器列表（TriggerTreeList）", () => {
    useSessionStore.setState({
      triggersByTable: {
        users: [
          {
            name: "trg_users_ai",
            timing: "AFTER",
            event: "INSERT",
            statement: "BEGIN INSERT INTO audit VALUES (NEW.id); END",
          },
        ],
      },
    });

    render(<SchemaBrowser connection={connection} />);
    expect(screen.getByText("触发器")).toBeInTheDocument();
    expect(screen.getByText("trg_users_ai")).toBeInTheDocument();
    expect(screen.getByText("AFTER INSERT")).toBeInTheDocument();
  });

  it("双击非浏览查询 Tab 标题可内联重命名并在回车后更新 Tab 标题", () => {
    render(<SchemaBrowser connection={connection} />);

    fireEvent.doubleClick(screen.getByText("查询 1"));
    const input = screen.getByLabelText("重命名 查询 1");
    fireEvent.change(input, { target: { value: "用户巡检" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByText("用户巡检")).toBeInTheDocument();
    expect(useSessionStore.getState().tabs[0]?.title).toBe("用户巡检");
  });
});
