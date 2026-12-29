import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/components/sql-code-editor", () => ({
  SqlCodeEditor: () => <div data-testid="sql-editor" />,
}));
vi.mock("@/components/result-table", () => ({
  ResultTable: () => <div data-testid="result-table" />,
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { AiInlineBar } from "@/components/ai-inline-bar";
import { HistoryPanel } from "@/components/history-panel";
import { WelcomeStage } from "@/components/shell/welcome-stage";
import { SnippetParamDialog } from "@/components/snippet-param-dialog";
import { WorkbenchDialogsHost } from "@/components/workbench/dialogs-host";
import { QueryPane } from "@/components/workbench/query-pane";
import { TabStrip } from "@/components/workbench/tab-strip";
import { WorkspaceToolbar } from "@/components/workbench/workspace-toolbar";
import {
  DUMP_IMPORT_PROGRESS_EVENT,
  importDumpWithProgress,
  type DumpImportProgressPayload,
} from "@/lib/api/dump-import";
import type { StoredConnection } from "@/lib/tauri-api";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";
import { useSnippetStore } from "@/stores/snippet-store";

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  localStorage.clear();
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    aiEnabled: true,
    aiProvider: "ollama",
    aiBaseUrl: "http://127.0.0.1:11434",
    aiModel: "qwen2.5-coder:7b",
  });
});

describe("Step 5 回归测试（AI 请求在途改 SQL & 参数字典原型安全）", () => {
  it("AiInlineBar 在请求在途时修改 currentSql 会复位 loading 并允许重新预览发送", async () => {
    const pending: { resolve: ((value: unknown) => void) | null } = {
      resolve: null,
    };
    vi.mocked(invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );

    const { rerender } = render(
      <AiInlineBar
        open={true}
        mode="diagnose"
        driver="mysql"
        currentSql="SELECT * FROM users"
        errorMessage="syntax error"
        explainSummary={null}
        tables={[]}
        onModeChange={vi.fn()}
        onApplySql={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览发送上下文" }));
    fireEvent.click(screen.getByRole("button", { name: "确认发送" }));
    expect(screen.getByRole("button", { name: "请求中…" })).toBeDisabled();

    // 在请求返回前用户编辑了 SQL：必须立刻取消 loading 并收起旧预览
    rerender(
      <AiInlineBar
        open={true}
        mode="diagnose"
        driver="mysql"
        currentSql="SELECT id FROM users"
        errorMessage="syntax error"
        explainSummary={null}
        tables={[]}
        onModeChange={vi.fn()}
        onApplySql={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const previewBtn = screen.getByRole("button", { name: "预览发送上下文" });
    expect(previewBtn).not.toBeDisabled();

    // 即使旧请求随后完成，也必须被代次守卫丢弃，且按钮依然可用
    pending.resolve?.({ sql: "SELECT stale;", explanation: "stale" });
    await waitFor(() =>
      expect(screen.queryByTestId("ai-result-card")).not.toBeInTheDocument(),
    );
    fireEvent.click(previewBtn);
    expect(screen.getByRole("button", { name: "确认发送" })).not.toBeDisabled();
  });

  it("SnippetParamDialog 支持 :constructor / :toString 等 Object.prototype 同名参数而不崩溃", () => {
    render(
      <SnippetParamDialog
        snippet={{
          id: "s-proto",
          title: "原型键安全测试",
          sql: "SELECT * FROM items WHERE kind = :constructor AND label = :toString",
          description: "",
          connectionId: null,
          updatedAt: "2026-12-26T00:00:00Z",
        }}
        params={["constructor", "toString"]}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(":constructor")).toBeInTheDocument();
    expect(screen.getByText(":toString")).toBeInTheDocument();
    expect(screen.getByText(/尚有 2 项未填/)).toBeInTheDocument();

    const inputs = screen.getAllByRole("textbox");
    fireEvent.change(inputs[0], { target: { value: "'a'" } });
    fireEvent.change(inputs[1], { target: { value: "'b'" } });

    expect(
      screen.getByText("SELECT * FROM items WHERE kind = 'a' AND label = 'b'"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/未填/)).not.toBeInTheDocument();
  });
});

describe("v0.10 工作台增强回归（历史筛选收藏、查询耗时状态栏、取消连接与导入进度）", () => {
  const sampleConn: StoredConnection = {
    id: "c1",
    name: "dev-mysql",
    driver: "mysql",
    host: "127.0.0.1",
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
      writeTimeoutEnabled: false,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
  };

  it("HistoryPanel 支持「当前连接」「仅失败」筛选胶囊与一键存为收藏", async () => {
    useSnippetStore.getState().reset();
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "history_list") {
        return Promise.resolve([
          {
            id: "h1",
            connectionId: "c1",
            connectionName: "主库",
            driver: "mysql",
            database: "app",
            schema: null,
            sql: "SELECT * FROM users",
            executedAt: "2026-12-28T10:00:00Z",
            success: true,
          },
          {
            id: "h2",
            connectionId: "c2",
            connectionName: "备库",
            driver: "mysql",
            database: "analytics",
            schema: null,
            sql: "SELECT * FROM broken_table",
            executedAt: "2026-12-28T09:00:00Z",
            success: false,
          },
        ]);
      }
      if (cmd === "snippet_upsert") {
        return Promise.resolve({
          id: "snip-1",
          title: "SELECT * FROM users",
          sql: "SELECT * FROM users",
          connectionId: "c1",
          description: "来自 SQL 历史（主库 · app）",
          updatedAt: "2026-12-29T00:00:00Z",
        });
      }
      return Promise.resolve(undefined);
    });

    render(
      <HistoryPanel
        currentConnectionId="c1"
        onPick={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("SELECT * FROM users")).toBeInTheDocument(),
    );

    // 切到「当前连接」仅展示 c1 记录
    fireEvent.click(screen.getByRole("button", { name: "当前连接" }));
    expect(screen.getByText("SELECT * FROM users")).toBeInTheDocument();
    expect(
      screen.queryByText("SELECT * FROM broken_table"),
    ).not.toBeInTheDocument();

    // 切到「仅失败」仅展示失败记录
    fireEvent.click(screen.getByRole("button", { name: "仅失败" }));
    expect(screen.getByText("SELECT * FROM broken_table")).toBeInTheDocument();
    expect(screen.queryByText("SELECT * FROM users")).not.toBeInTheDocument();

    // 切回「全部」并点击第一条的「存为收藏」
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    const saveBtns = screen.getAllByRole("button", { name: "存为收藏" });
    fireEvent.click(saveBtns[0]);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "snippet_upsert",
        expect.objectContaining({
          input: expect.objectContaining({
            sql: "SELECT * FROM users",
            connectionId: "c1",
          }),
        }),
      ),
    );
    expect(await screen.findByText(/已存为收藏/)).toBeInTheDocument();
  });

  it("WorkspaceToolbar 在连接中态展示「取消连接」按钮并触发回调", () => {
    const onCancelConnect = vi.fn();
    render(
      <WorkspaceToolbar
        connection={sampleConn}
        status="connecting"
        runtimeSessionId={null}
        selectedDb={null}
        selectedSchema={null}
        activeTable={null}
        databaseRtt={{ rttState: "idle", rttMs: null }}
        workspace="browse"
        onWorkspaceChange={vi.fn()}
        schemaSidebarCollapsed={false}
        onToggleSchemaSidebar={vi.fn()}
        lostHops={[]}
        errorMsg={null}
        pendingDbSwitch={null}
        onReconnect={vi.fn()}
        onDisconnect={vi.fn()}
        onCancelConnect={onCancelConnect}
        onSwitchDatabase={vi.fn()}
      />,
    );

    const cancelBtn = screen.getByRole("button", { name: "取消连接" });
    fireEvent.click(cancelBtn);
    expect(onCancelConnect).toHaveBeenCalledTimes(1);
  });

  it("QueryPane 状态栏展示查询行数耗时摘要与 SQL Dump 流式导入进度及取消按钮", () => {
    const onCancelImport = vi.fn();
    const { rerender } = render(
      <QueryPane
        connection={sampleConn}
        connected={true}
        readOnly={false}
        selectedDb="app"
        selectedSchema={null}
        sqlNamespaces={["app"]}
        tables={[]}
        columnsByTable={{}}
        activeTab={{
          id: "t1",
          title: "查询 1",
          sqlText: "SELECT * FROM users",
          initialSql: "SELECT 1",
          rowSet: {
            columns: ["id"],
            rows: [["1"], ["2"]],
            truncated: false,
          },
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
          lastExecutionMs: 2.42,
        }}
        aiEnabled={false}
        aiOpen={false}
        aiMode="generate"
        aiTables={[]}
        explainTree={null}
        explainTruncated={false}
        explainSummary={null}
        formatting={false}
        exporting={false}
        statusNotice={null}
        onDismissNotice={vi.fn()}
        onSqlChange={vi.fn()}
        onSelectionChange={vi.fn()}
        onRunCurrent={vi.fn()}
        onRunAll={vi.fn()}
        onCancel={vi.fn()}
        onFormat={vi.fn()}
        onExplain={vi.fn()}
        onCloseExplain={vi.fn()}
        onOpenAi={vi.fn()}
        onToggleAi={vi.fn()}
        onAiModeChange={vi.fn()}
        onCloseAi={vi.fn()}
        onBeginTransaction={vi.fn()}
        onCommitTransaction={vi.fn()}
        onRollbackTransaction={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    expect(screen.getByText("2 行 · 2.4 ms")).toBeInTheDocument();

    // 导入进行中时切换为进度与取消导入按钮
    rerender(
      <QueryPane
        connection={sampleConn}
        connected={true}
        readOnly={false}
        selectedDb="app"
        selectedSchema={null}
        sqlNamespaces={["app"]}
        tables={[]}
        columnsByTable={{}}
        activeTab={null}
        aiEnabled={false}
        aiOpen={false}
        aiMode="generate"
        aiTables={[]}
        explainTree={null}
        explainTruncated={false}
        explainSummary={null}
        formatting={false}
        exporting={false}
        dumpImportProgress={{
          queryId: "q-dump-1",
          executed: 50,
          bytesRead: 512,
          totalBytes: 1024,
          percent: 50,
        }}
        onCancelImportDump={onCancelImport}
        statusNotice={null}
        onDismissNotice={vi.fn()}
        onSqlChange={vi.fn()}
        onSelectionChange={vi.fn()}
        onRunCurrent={vi.fn()}
        onRunAll={vi.fn()}
        onCancel={vi.fn()}
        onFormat={vi.fn()}
        onExplain={vi.fn()}
        onCloseExplain={vi.fn()}
        onOpenAi={vi.fn()}
        onToggleAi={vi.fn()}
        onAiModeChange={vi.fn()}
        onCloseAi={vi.fn()}
        onBeginTransaction={vi.fn()}
        onCommitTransaction={vi.fn()}
        onRollbackTransaction={vi.fn()}
        onExport={vi.fn()}
      />,
    );

    expect(screen.getByText("正在导入 SQL：已执行 50 条 · 50%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消导入" }));
    expect(onCancelImport).toHaveBeenCalledTimes(1);
  });

  it("WelcomeStage 快捷直连按 lastUsedAt 倒序优先展示前 4 条", () => {
    const connections: StoredConnection[] = [
      { ...sampleConn, id: "c1", name: "从未用过 A", lastUsedAt: null },
      {
        ...sampleConn,
        id: "c2",
        name: "较早使用",
        lastUsedAt: "2026-12-20T00:00:00Z",
      },
      { ...sampleConn, id: "c3", name: "从未用过 B", lastUsedAt: null },
      {
        ...sampleConn,
        id: "c4",
        name: "最近使用",
        lastUsedAt: "2026-12-29T00:00:00Z",
      },
      { ...sampleConn, id: "c5", name: "从未用过 C", lastUsedAt: null },
    ];
    render(
      <WelcomeStage
        connections={connections}
        loading={false}
        onStartCreate={vi.fn()}
        onOpenSession={vi.fn()}
        onOpenPalette={vi.fn()}
        onOpenShare={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const names = ["最近使用", "较早使用", "从未用过 A", "从未用过 B"];
    const elements = names.map((label) => screen.getByText(label));
    for (let i = 0; i < elements.length - 1; i += 1) {
      expect(
        elements[i].compareDocumentPosition(elements[i + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(screen.queryByText("从未用过 C")).not.toBeInTheDocument();
  });

  it("importDumpWithProgress 仅转发匹配 queryId 的进度事件并在结束后释放 listener", async () => {
    const unlistenSpy = vi.fn();
    let capturedCb: ((event: { payload: DumpImportProgressPayload }) => void) | null =
      null;
    vi.mocked(listen).mockImplementation((eventName, cb) => {
      if (eventName === DUMP_IMPORT_PROGRESS_EVENT) {
        capturedCb = cb as (event: { payload: DumpImportProgressPayload }) => void;
      }
      return Promise.resolve(unlistenSpy);
    });
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_import_dump") {
        capturedCb?.({
          payload: {
            queryId: "other-query",
            executed: 99,
            bytesRead: 999,
            totalBytes: 1000,
          },
        });
        capturedCb?.({
          payload: {
            queryId: "q-target",
            executed: 25,
            bytesRead: 500,
            totalBytes: 1000,
          },
        });
        return { executed: 25, failedAt: null, failedPreview: null };
      }
      return undefined;
    });

    const received: DumpImportProgressPayload[] = [];
    const res = await importDumpWithProgress(
      "c1",
      {
        database: "app",
        schema: null,
        path: "/tmp/seed.sql",
        queryId: "q-target",
      },
      (payload) => received.push(payload),
    );

    expect(res.executed).toBe(25);
    expect(invoke).toHaveBeenCalledWith("db_import_dump", {
      id: "c1",
      input: {
        database: "app",
        schema: null,
        path: "/tmp/seed.sql",
        queryId: "q-target",
      },
    });
    expect(received).toEqual([
      {
        queryId: "q-target",
        executed: 25,
        bytesRead: 500,
        totalBytes: 1000,
      },
    ]);
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
  });

  it("WorkbenchDialogsHost 父组件因高频重渲染传入新内联回调时，不会重复拉取或卸载 AlterTableDialog", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "db_list_columns") {
        return Promise.resolve([
          {
            name: "id",
            dataType: "bigint",
            nullable: false,
            columnKey: "PRI",
            defaultValue: null,
            comment: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });

    const target = { database: "app", schema: null, table: "users" };
    const { rerender } = render(
      <WorkbenchDialogsHost
        connection={sampleConn}
        selectedDb="app"
        selectedSchema={null}
        cloneTarget={{ database: null, schema: null, table: null }}
        createTableOpen={false}
        onCreateTableOpenChange={() => {}}
        cloneOpen={false}
        onCloneOpenChange={() => {}}
        backupOpen={false}
        onBackupOpenChange={() => {}}
        alterTableTarget={target}
        onCloseAlterTable={() => {}}
        snippetParamTarget={null}
        onCloseSnippetParam={() => {}}
        onBlockedMessage={() => {}}
      />,
    );

    expect(await screen.findByText("修改表结构")).toBeInTheDocument();
    // 模拟用户添加新列后，父组件因 RTT 采样重渲染并传入全新的内联回调
    fireEvent.click(screen.getByRole("button", { name: "添加列" }));
    const colInputsBefore = screen.getAllByPlaceholderText("列名");
    fireEvent.change(colInputsBefore[colInputsBefore.length - 1], {
      target: { value: "nickname" },
    });

    rerender(
      <WorkbenchDialogsHost
        connection={sampleConn}
        selectedDb="app"
        selectedSchema={null}
        cloneTarget={{ database: null, schema: null, table: null }}
        createTableOpen={false}
        onCreateTableOpenChange={() => {}}
        cloneOpen={false}
        onCloneOpenChange={() => {}}
        backupOpen={false}
        onBackupOpenChange={() => {}}
        alterTableTarget={target}
        onCloseAlterTable={() => {}}
        snippetParamTarget={null}
        onCloseSnippetParam={() => {}}
        onBlockedMessage={() => {}}
      />,
    );

    expect(screen.getByDisplayValue("nickname")).toBeInTheDocument();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "db_list_columns"),
    ).toHaveLength(1);
  });

  it("TabStrip 右键点击「重命名」后输入框保持挂载与焦点，不会因菜单关闭自动失焦", async () => {
    const renameSpy = vi.fn();
    const tab = {
      id: "tab-ctx-1",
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
      lastExecutionMs: null,
    };

    render(
      <TabStrip
        connection={sampleConn}
        connected={true}
        tabs={[tab]}
        activeTabId={tab.id}
        activeTab={tab}
        onSelectTab={vi.fn()}
        onNewTab={vi.fn()}
        onRenameTab={renameSpy}
        onCloseTab={vi.fn()}
        onOpenFileDialog={vi.fn()}
        onOpenRecentFile={vi.fn()}
        onSaveTab={vi.fn()}
        onPickHistorySql={vi.fn()}
        onOpenHistoryInNewTab={vi.fn()}
        onRequestSnippetParams={vi.fn()}
        onBlockedMessage={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("tab", { name: "查询 1" }));
    const renameItem = await screen.findByRole("menuitem", { name: "重命名" });
    fireEvent.click(renameItem);

    const renameInput = await screen.findByLabelText("重命名 查询 1");
    expect(renameInput).toBeInTheDocument();
    expect(renameInput).toHaveFocus();

    fireEvent.change(renameInput, { target: { value: "日报查询" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(renameSpy).toHaveBeenCalledWith("tab-ctx-1", "日报查询");
  });
});
