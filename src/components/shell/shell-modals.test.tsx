import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CommandPalette } from "@/components/command-palette";
import { ImportCsvDialog } from "@/components/import-csv-dialog";
import { UnlockDialog } from "@/components/security-dialogs";
import { ShareDialog } from "@/components/share-dialog";
import type { StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore, type QueryTab } from "@/stores/session-store";
import { useSnippetStore } from "@/stores/snippet-store";

function makeConn(id: string, name: string): StoredConnection {
  return {
    id,
    name,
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
      writeTimeoutEnabled: true,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
  };
}

function makeBrowseTab(
  id: string,
  connectionId: string,
  database: string,
  table: string,
  patch: Partial<NonNullable<QueryTab["browse"]>> = {},
): QueryTab {
  return {
    id,
    title: table,
    sqlText: "",
    initialSql: "",
    rowSet: null,
    loadingData: false,
    queryRunning: false,
    currentQueryId: null,
    queryErrorMsg: null,
    selectedTable: table,
    transaction: null,
    browse: {
      connectionId,
      database,
      schema: null,
      table,
      filters: [],
      order: null,
      page: 0,
      pageSize: 100,
      total: 10,
      hasNextPage: false,
      editable: true,
      pkColumns: ["id"],
      editMode: false,
      pendingEdits: [],
      submitting: false,
      ...patch,
    },
    multiResults: null,
    activeResultIndex: 0,
    lastErrorKey: null,
    filePath: null,
  };
}

function makeDirtySqlTab(id: string, filePath: string | null = "/tmp/query.sql"): QueryTab {
  return {
    id,
    title: filePath ? "query.sql" : "查询 1",
    sqlText: "UPDATE users SET name = 'x'",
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
    filePath,
  };
}

const SAMPLE_COLUMNS = [
  {
    name: "id",
    dataType: "bigint",
    nullable: false,
    columnKey: "PRI",
    defaultValue: null,
    comment: null,
  },
  {
    name: "name",
    dataType: "varchar(64)",
    nullable: false,
    columnKey: "",
    defaultValue: null,
    comment: null,
  },
];

describe("Step 2 安全锁屏、命令面板、分享弹窗与 CSV 导入回归测试", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(openDialog).mockReset();
    useConfirmStore.getState().cancelAll();
    useSnippetStore.setState({ snippets: [] });
    useSessionStore.setState({
      openId: null,
      status: "idle",
      activeConnection: null,
      selectedDb: null,
      selectedSchema: null,
      tables: [],
      tabs: [],
      activeTabId: null,
    });
  });

  it("UnlockDialog 挂载为 lock 层级，且忘记主密码确认明确列出 5 类加密数据", async () => {
    render(<UnlockDialog />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-tier", "lock");
    expect(dialog).toHaveAttribute("data-modal-lock", "true");

    fireEvent.click(screen.getByRole("button", { name: "忘记主密码？" }));

    await waitFor(() => {
      expect(useConfirmStore.getState().current).not.toBeNull();
    });
    const currentConfirm = useConfirmStore.getState().current;
    expect(currentConfirm?.danger).toBe(true);
    expect(currentConfirm?.message).toContain("数据库连接配置");
    expect(currentConfirm?.message).toContain("SSH 私钥 passphrase");
    expect(currentConfirm?.message).toContain("SQL 收藏片段");
    expect(currentConfirm?.message).toContain("SQL 执行历史");
    expect(currentConfirm?.message).toContain("AI API Key");
  });

  it("UnlockDialog 在表格编辑提交中阻断重置，且 reset 失败时不误关活跃会话", async () => {
    const closeSpy = vi.fn(() => Promise.resolve());
    const resetSpy = vi.fn(() => Promise.reject("error.security.reset_failed"));
    useSecurityStore.setState({ reset: resetSpy });

    // 1. 存在 submitting 在途提交时，重置必须被 P0-06 阻断
    useSessionStore.setState({
      openId: "conn-1",
      status: "connected",
      tabs: [
        makeBrowseTab("t-sub", "conn-1", "app", "users", { submitting: true }),
      ],
      close: closeSpy,
    });

    render(<UnlockDialog />);
    fireEvent.click(screen.getByRole("button", { name: "忘记主密码？" }));

    await waitFor(() => {
      expect(useConfirmStore.getState().current?.title).toBe("正在提交表格编辑");
    });
    expect(useConfirmStore.getState().current?.hideCancel).toBe(true);
    act(() => {
      useConfirmStore.getState().respond(true);
    });
    expect(resetSpy).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();

    // 2. 无在途提交但 reset 失败时，绝不提前关闭活跃会话
    useSessionStore.setState({
      openId: "conn-1",
      status: "connected",
      tabs: [],
      close: closeSpy,
    });

    fireEvent.click(screen.getByRole("button", { name: "忘记主密码？" }));
    await waitFor(() => {
      expect(useConfirmStore.getState().current?.title).toBe(
        "忘记主密码并永久重置",
      );
    });
    act(() => {
      useConfirmStore.getState().respond(true);
    });

    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("CommandPalette 切换连接时遵守 P0-06 未保存离开确认，取消时不切换会话", async () => {
    const conn1 = makeConn("c1", "旧连接");
    const conn2 = makeConn("c2", "目标连接");
    const openSpy = vi.fn(() => Promise.resolve());

    useConnectionStore.setState({ connections: [conn1, conn2] });
    useSessionStore.setState({
      openId: "c1",
      status: "connected",
      activeConnection: conn1,
      tabs: [makeDirtySqlTab("sql-1")],
      activeTabId: "sql-1",
      open: openSpy,
    });

    render(<CommandPalette open={true} onOpenChange={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /目标连接/ }));

    await waitFor(() => {
      expect(useConfirmStore.getState().current?.title).toBe(
        "切换到「目标连接」",
      );
    });
    act(() => {
      useConfirmStore.getState().respond(false);
    });
    await Promise.resolve();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("ImportCsvDialog 严格绑定发起导入时捕获的 tabId，异步切换 tab 后仍只刷新原 tab 一次", async () => {
    const browseRefresh = vi.fn(() => Promise.resolve());
    const tabOrigin = makeBrowseTab("tab-origin", "conn-1", "app", "users");
    const tabOther = makeBrowseTab("tab-other", "conn-1", "app", "orders");

    useSessionStore.setState({
      openId: "conn-1",
      status: "connected",
      activeConnection: null,
      tabs: [tabOrigin, tabOther],
      activeTabId: "tab-origin",
      browseRefresh,
    });

    vi.mocked(openDialog).mockResolvedValueOnce("/tmp/users.csv");
    let resolveImport!: (value: { inserted: number; failedRows: number[] }) => void;
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "csv_import_preview") {
        return Promise.resolve({
          headers: ["id", "name"],
          rows: [["1", "alice"]],
          totalRows: 1,
        });
      }
      if (cmd === "db_import_csv") {
        return new Promise((resolve) => {
          resolveImport = resolve;
        });
      }
      return Promise.resolve(null);
    });

    const onImported = vi.fn();
    render(
      <ImportCsvDialog
        open={true}
        connectionId="conn-1"
        driver="mysql"
        database="app"
        schema={null}
        table="users"
        tableColumns={SAMPLE_COLUMNS}
        onOpenChange={() => {}}
        onImported={onImported}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择文件…" }));
    const importBtn = await screen.findByRole("button", { name: "导入 1 行" });
    await waitFor(() => expect(importBtn).toBeEnabled());
    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "db_import_csv",
        expect.objectContaining({ id: "conn-1" }),
      );
    });

    // 模拟异步导入进行中，活跃 tab 被切换到了其他表
    useSessionStore.setState({ activeTabId: "tab-other" });

    resolveImport({ inserted: 1, failedRows: [] });

    await waitFor(() => {
      expect(browseRefresh).toHaveBeenCalledTimes(1);
    });
    expect(browseRefresh).toHaveBeenCalledWith("tab-origin");
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it("ImportCsvDialog 切换首行表头时立即清空旧预览并禁用导入，直到新预览成功", async () => {
    vi.mocked(openDialog).mockResolvedValueOnce("/tmp/users.csv");
    let previewCall = 0;
    let rejectReload!: (err: unknown) => void;

    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "csv_import_preview") {
        previewCall += 1;
        if (previewCall === 1) {
          return Promise.resolve({
            headers: ["id", "name"],
            rows: [["1", "alice"]],
            totalRows: 1,
          });
        }
        return new Promise((_, reject) => {
          rejectReload = reject;
        });
      }
      return Promise.resolve(null);
    });

    render(
      <ImportCsvDialog
        open={true}
        connectionId="conn-1"
        driver="mysql"
        database="app"
        schema={null}
        table="users"
        tableColumns={SAMPLE_COLUMNS}
        onOpenChange={() => {}}
        onImported={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择文件…" }));
    const importBtn = await screen.findByRole("button", { name: "导入 1 行" });
    expect(importBtn).toBeEnabled();

    // 切换首行是表头：在途重载期间立即清空旧映射并禁用导入按钮
    fireEvent.click(screen.getByRole("checkbox", { name: /首行是表头/ }));
    expect(screen.getByText(/正在解析 CSV 预览/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入 0 行" })).toBeDisabled();

    // 重载失败后仍保持禁用，绝不允许用过期映射提交
    rejectReload("error.io.read_failed");
    await waitFor(() => {
      expect(
        screen.queryByText(/正在解析 CSV 预览/),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "导入 0 行" })).toBeDisabled();
  });

  it("ShareDialog 关闭重开后清空导出与导入口令及明文显隐状态", () => {
    const conn = makeConn("c1", "主库");
    const { rerender } = render(
      <ShareDialog
        open={true}
        connections={[conn]}
        onOpenChange={() => {}}
        onImported={async () => {}}
      />,
    );

    const pwdInput = screen.getByPlaceholderText(
      "为本次导出文件设置独立加密口令",
    ) as HTMLInputElement;
    fireEvent.change(pwdInput, { target: { value: "super-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "显示分享口令" }));
    expect(pwdInput.value).toBe("super-secret");
    expect(pwdInput.type).toBe("text");

    // 关闭弹窗再重新打开：口令必须清空且回到密码掩码态
    rerender(
      <ShareDialog
        open={false}
        connections={[conn]}
        onOpenChange={() => {}}
        onImported={async () => {}}
      />,
    );
    rerender(
      <ShareDialog
        open={true}
        connections={[conn]}
        onOpenChange={() => {}}
        onImported={async () => {}}
      />,
    );

    const reopenedInput = screen.getByPlaceholderText(
      "为本次导出文件设置独立加密口令",
    ) as HTMLInputElement;
    expect(reopenedInput.value).toBe("");
    expect(reopenedInput.type).toBe("password");
  });
});
