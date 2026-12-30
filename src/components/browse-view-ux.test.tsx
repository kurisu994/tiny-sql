import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => React.ReactNode;
  }) => <div>{data.map((item, i) => itemContent(i, item))}</div>,
}));

import { BrowseView } from "@/components/browse-view";
import type { StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore, type QueryTab } from "@/stores/session-store";

const mysqlConn: StoredConnection = {
  id: "c1",
  name: "local-mysql",
  driver: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: "",
  database: "shop",
  readOnly: false,
  ssh: { enabled: false, hops: [] },
  ssl: { mode: "disabled", caPath: "", clientCertPath: "", clientKeyPath: "" },
  advanced: {
    keepAliveEnabled: false,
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

function makeTab(patch: Partial<NonNullable<QueryTab["browse"]>> = {}): QueryTab {
  return {
    id: "tab-users",
    title: "users",
    sqlText: "",
    initialSql: "",
    rowSet: {
      columns: ["id", "name"],
      rows: [
        ["1", "alice"],
        ["2", "bob"],
      ],
      truncated: false,
    },
    loadingData: false,
    queryRunning: false,
    currentQueryId: null,
    queryErrorMsg: null,
    selectedTable: "users",
    transaction: null,
    browse: {
      connectionId: "c1",
      database: "shop",
      schema: null,
      table: "users",
      filters: [],
      order: null,
      page: 0,
      pageSize: 100,
      total: 350,
      hasNextPage: true,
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

describe("BrowseView UX（DML 预览、页码直跳与只读双击引导）", () => {
  beforeEach(() => {
    useConfirmStore.getState().cancelAll();
    useSessionStore.setState({
      openId: "c1",
      status: "connected",
      activeConnection: mysqlConn,
      selectedDb: "shop",
      selectedSchema: null,
      tables: [{ name: "users", tableType: "BASE TABLE", rows: 350, comment: null }],
      constraintsByTable: { users: [] },
    });
  });

  it("提交编辑前将按方言生成的 DML SQL 预览传入 confirm-store", async () => {
    const commitSpy = vi.fn().mockResolvedValue(true);
    const setEditModeSpy = vi.fn();
    useSessionStore.setState({
      browseCommitEdits: commitSpy,
      browseSetEditMode: setEditModeSpy,
    });

    const tab = makeTab({
      editMode: true,
      pendingEdits: [
        {
          rowKey: '"1"',
          kind: "update",
          original: { id: "1", name: "alice" },
          values: { name: "alice_v2" },
        },
        {
          rowKey: '"2"',
          kind: "delete",
          original: { id: "2", name: "bob" },
          values: {},
        },
      ],
    });

    render(<BrowseView tab={tab} connectionId="c1" />);
    fireEvent.click(screen.getByRole("button", { name: "提交变更" }));

    await waitFor(() =>
      expect(useConfirmStore.getState().current).not.toBeNull(),
    );
    const req = useConfirmStore.getState().current;
    expect(req?.sql).toContain(
      "UPDATE `shop`.`users` SET `name` = 'alice_v2' WHERE `id` = '1';",
    );
    expect(req?.sql).toContain(
      "DELETE FROM `shop`.`users` WHERE `id` = '2';",
    );

    act(() => {
      useConfirmStore.getState().respond(true);
    });
    await waitFor(() => expect(commitSpy).toHaveBeenCalledWith("tab-users"));
  });

  it("底部分页栏支持输入页码直跳并自动钳位到 1..totalPages", async () => {
    const setPageSpy = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ browseSetPage: setPageSpy });

    render(<BrowseView tab={makeTab()} connectionId="c1" />);

    const jumpInput = screen.getByLabelText("跳转到页码") as HTMLInputElement;
    expect(jumpInput.value).toBe("1");

    // 350 行 / 100 每页 = 共 4 页；输入 99 自动钳位到第 4 页（0 起下标为 3）
    fireEvent.change(jumpInput, { target: { value: "99" } });
    fireEvent.keyDown(jumpInput, { key: "Enter" });

    await waitFor(() => expect(setPageSpy).toHaveBeenCalledWith("tab-users", 3));
    expect(jumpInput.value).toBe("4");
  });

  it("非编辑态双击可编辑表单元格显示温和提示条，点击「进入编辑」切换编辑模式", () => {
    const setEditModeSpy = vi.fn();
    useSessionStore.setState({ browseSetEditMode: setEditModeSpy });

    render(<BrowseView tab={makeTab()} connectionId="c1" />);

    expect(
      screen.queryByText(/当前为只读浏览模式，进入编辑模式后可修改单元格/),
    ).toBeNull();

    fireEvent.doubleClick(screen.getByTitle("alice"));
    expect(
      screen.getByText(/当前为只读浏览模式，进入编辑模式后可修改单元格/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "进入编辑" }));
    expect(setEditModeSpy).toHaveBeenCalledWith("tab-users", true);
  });

  it("进入编辑模式后右上角按钮显示「退出编辑」，点击后退出编辑模式", () => {
    const setEditModeSpy = vi.fn();
    useSessionStore.setState({ browseSetEditMode: setEditModeSpy });

    const { rerender } = render(<BrowseView tab={makeTab({ editMode: false })} connectionId="c1" />);
    expect(screen.getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "退出编辑" })).toBeNull();

    rerender(<BrowseView tab={makeTab({ editMode: true })} connectionId="c1" />);
    const exitBtn = screen.getByRole("button", { name: "退出编辑" });
    expect(exitBtn).toBeInTheDocument();
    fireEvent.click(exitBtn);
    expect(setEditModeSpy).toHaveBeenCalledWith("tab-users", false);
  });
});
