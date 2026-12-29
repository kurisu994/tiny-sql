import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { invoke } from "@tauri-apps/api/core";

import { CompareView } from "@/components/compare-view";
import { DataDiffView } from "@/components/data-diff-view";
import type { DataDiffResult } from "@/lib/api/data-diff";
import type { StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";

function makeConn(
  id: string,
  name: string,
  options: { readOnly?: boolean; driver?: StoredConnection["driver"] } = {},
): StoredConnection {
  return {
    id,
    name,
    driver: options.driver ?? "mysql",
    host: "127.0.0.1",
    port: options.driver === "postgresql" ? 5432 : 3306,
    user: "tester",
    password: "",
    database: "app",
    readOnly: options.readOnly ?? false,
    ssh: { enabled: false, hops: [] },
    ssl: { mode: "disabled", caPath: "", clientCertPath: "", clientKeyPath: "" },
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
}

const sampleDiff: DataDiffResult = {
  pkColumns: ["id"],
  sharedColumns: ["id", "name"],
  sourceTotal: 2,
  destTotal: 2,
  unchangedCount: 0,
  rows: [
    {
      key: "1",
      kind: "added",
      pkValues: ["1"],
      sourceValues: ["1", "Alice"],
      destValues: null,
      changedColumns: [],
    },
    {
      key: "2",
      kind: "deleted",
      pkValues: ["2"],
      sourceValues: null,
      destValues: ["2", "Bob"],
      changedColumns: [],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  useConfirmStore.getState().cancelAll();
  const c1 = makeConn("c1", "dev-db", { readOnly: false });
  const c2 = makeConn("c2", "prod-db", { readOnly: true });
  useConnectionStore.setState({ connections: [c1, c2] });
  useSessionStore.setState({
    openSessions: [
      { id: c1.id, sessionId: "s1", connection: c1 },
      { id: c2.id, sessionId: "s2", connection: c2 },
    ],
  });
});

describe("CompareView & DataDiffView", () => {
  it("支持三模式切换（结构对比 / 数据对比 / 表数据拷贝）", () => {
    vi.mocked(invoke).mockResolvedValue([]);
    render(<CompareView />);
    expect(screen.getByRole("tab", { name: /结构对比/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /数据对比/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /表数据拷贝/ })).toBeInTheDocument();
  });

  it("P0-02：PostgreSQL Schema 加载完成前禁止开始结构对比，加载后自动选中默认 Schema", async () => {
    const pg1 = makeConn("pg1", "pg-dev", { driver: "postgresql" });
    const pg2 = makeConn("pg2", "pg-prod", { driver: "postgresql" });
    useConnectionStore.setState({ connections: [pg1, pg2] });
    useSessionStore.setState({
      openSessions: [
        { id: pg1.id, sessionId: "ps1", connection: pg1 },
        { id: pg2.id, sessionId: "ps2", connection: pg2 },
      ],
    });

    let resolveLeftSchemas!: (list: { name: string; isDefault: boolean }[]) => void;
    const leftSchemasPromise = new Promise<{ name: string; isDefault: boolean }[]>(
      (resolve) => {
        resolveLeftSchemas = resolve;
      },
    );

    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "db_list_databases") return [{ name: "app", isCurrent: true }];
      if (cmd === "db_list_schemas") {
        const id = (args as { id?: string })?.id;
        if (id === "pg1") return leftSchemasPromise;
        return [{ name: "tenant", isDefault: true }];
      }
      return [];
    });

    render(<CompareView />);
    fireEvent.change(screen.getByLabelText("左侧（参考）连接"), {
      target: { value: "pg1" },
    });
    fireEvent.change(screen.getByLabelText("右侧（对照）连接"), {
      target: { value: "pg2" },
    });

    // pg1 的 listSchemas 仍在加载中，必须禁用「开始对比」，不得用回落 public 抢跑
    await waitFor(() =>
      expect(screen.getByText(/正在加载 Schema/)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /开始对比/ })).toBeDisabled();

    resolveLeftSchemas([{ name: "tenant", isDefault: true }]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /开始对比/ })).not.toBeDisabled(),
    );
    expect(screen.getByLabelText("左侧（参考） Schema")).toHaveValue("tenant");
  });

  it("P0-02：在途 Data Diff 响应在互换后清空，透明汇报隐藏已选行并拦截只读目标", async () => {
    let resolveCompare!: (res: DataDiffResult) => void;
    let compareCalls = 0;

    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_list_databases") return [{ name: "app", isCurrent: true }];
      if (cmd === "db_list_tables") {
        return [
          { name: "users", tableType: "BASE TABLE", comment: null },
          { name: "orders", tableType: "BASE TABLE", comment: null },
        ];
      }
      if (cmd === "db_data_diff_compare") {
        compareCalls += 1;
        if (compareCalls === 1) {
          return new Promise<DataDiffResult>((resolve) => {
            resolveCompare = resolve;
          });
        }
        return sampleDiff;
      }
      return [];
    });

    render(
      <DataDiffView
        initialLeft={{ connectionId: "c1", database: "app", schema: "", table: "users" }}
        initialRight={{ connectionId: "c2", database: "app", schema: "", table: "users" }}
      />,
    );

    expect(screen.getByText(/目标连接已设为应用只读/)).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /开始数据对比/ })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /开始数据对比/ }));
    expect(await screen.findByRole("button", { name: /对比中/ })).toBeDisabled();

    resolveCompare(sampleDiff);
    expect(await screen.findByText("Alice")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("选择主键 1"));
    fireEvent.click(screen.getByRole("button", { name: /- 删除/ }));

    expect(
      screen.getByText(/已选择 1 行（其中 1 行被当前筛选隐藏）/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /预览并同步 1 行/ })).toBeDisabled();

    fireEvent.click(screen.getByLabelText("互换源表与目标表"));
    expect(screen.queryByText("Alice")).not.toBeInTheDocument();
    expect(screen.queryByText(/已选择 1 行/)).not.toBeInTheDocument();
  });

  it("P0-02 & P1：Data Diff 确认弹窗期间目标重连则中止写入；同步成功后立刻清空旧差异防重复提交", async () => {
    const c1 = makeConn("c1", "dev-db", { readOnly: false });
    const c2 = makeConn("c2", "stage-db", { readOnly: false });
    useConnectionStore.setState({ connections: [c1, c2] });
    useSessionStore.setState({
      openSessions: [
        { id: c1.id, sessionId: "s1", connection: c1 },
        { id: c2.id, sessionId: "s2", connection: c2 },
      ],
    });

    let confirmResolver!: (ok: boolean) => void;
    const confirmMock = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          confirmResolver = resolve;
        }),
    );
    useConfirmStore.setState({ confirm: confirmMock });

    let compareCount = 0;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_list_databases") return [{ name: "app", isCurrent: true }];
      if (cmd === "db_list_tables") {
        return [{ name: "users", tableType: "BASE TABLE", comment: null }];
      }
      if (cmd === "db_data_diff_compare") {
        compareCount += 1;
        if (compareCount === 1) return sampleDiff;
        if (compareCount === 2) return sampleDiff;
        // 第三次（apply 之后的重比）模拟失败，验证旧 diff 与勾选已提前清空
        throw { key: "error.driver.query_failed" };
      }
      if (cmd === "db_data_diff_apply") return { applied: 1 };
      return [];
    });

    render(
      <DataDiffView
        initialLeft={{ connectionId: "c1", database: "app", schema: "", table: "users" }}
        initialRight={{ connectionId: "c2", database: "app", schema: "", table: "users" }}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /开始数据对比/ })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /开始数据对比/ }));
    expect(await screen.findByText("Alice")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("选择主键 1"));
    fireEvent.click(screen.getByRole("button", { name: /预览并同步 1 行/ }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));

    // 确认弹窗停留期间模拟目标重连导致 sessionId 变化：必须中止，绝不调用 db_data_diff_apply
    useSessionStore.setState({
      openSessions: [
        { id: c1.id, sessionId: "s1", connection: c1 },
        { id: c2.id, sessionId: "s2-reconnected", connection: c2 },
      ],
    });
    confirmResolver(true);

    expect(
      await screen.findByText(/目标连接已重新建立会话，原快照已失效/),
    ).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("db_data_diff_apply", expect.anything());

    // 重新对比并在确认后正常 apply；即使后续自动重比失败，旧 diff 和选择集也已清空，不能重复提交
    fireEvent.click(screen.getByRole("button", { name: /开始数据对比/ }));
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("选择主键 1"));
    fireEvent.click(screen.getByRole("button", { name: /预览并同步 1 行/ }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(2));
    confirmResolver(true);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("db_data_diff_apply", expect.anything()),
    );
    await waitFor(() => expect(screen.queryByText("Alice")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /预览并同步 1 行/ })).not.toBeInTheDocument();
  });

  it("对比台快捷打开连接：仅列兼容方言的未打开连接，显式点击调用 connection_open 且不在 <select> 隐式调用", async () => {
    const c1 = makeConn("c1", "dev-mysql", { driver: "mysql" });
    const c3 = makeConn("c3", "stage-mysql", { driver: "mysql" });
    const c4 = makeConn("c4", "other-pg", { driver: "postgresql" });
    const openSpy = vi.fn().mockResolvedValue(undefined);

    useConnectionStore.setState({ connections: [c1, c3, c4] });
    useSessionStore.setState({
      openId: c1.id,
      activeConnection: c1,
      openSessions: [{ id: c1.id, sessionId: "s1", connection: c1 }],
      open: openSpy,
    });

    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_list_databases") return [{ name: "app", isCurrent: true }];
      if (cmd === "connection_open") return "s3-opened";
      if (cmd === "db_server_version") return "8.0.36";
      return [];
    });

    render(<CompareView />);

    // 切换 <select> 绝不隐式触发 connection_open
    fireEvent.change(screen.getByLabelText("左侧（参考）连接"), {
      target: { value: "c1" },
    });
    expect(invoke).not.toHaveBeenCalledWith("connection_open", expect.anything());

    // 快捷栏仅显示同方言未打开连接 stage-mysql，不显示不同方言 other-pg
    const quickBtn = screen.getByRole("button", {
      name: "快捷打开连接 stage-mysql",
    });
    expect(quickBtn).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "快捷打开连接 other-pg" }),
    ).toBeNull();

    // 显式点击胶囊：调用 connection_open 并注册进 openSessions，留在对比台不跳走
    fireEvent.click(quickBtn);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("connection_open", {
        id: "c3",
        passphrase: null,
        rememberPassphrase: null,
      }),
    );
    await waitFor(() =>
      expect(
        useSessionStore.getState().openSessions.some((s) => s.id === "c3"),
      ).toBe(true),
    );
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("对比台快捷打开连接遇 invalid_passphrase 时走 sessionStore.open 唤起口令弹窗", async () => {
    const c1 = makeConn("c1", "dev-mysql", { driver: "mysql" });
    const cKey = makeConn("c-key", "ssh-key-mysql", { driver: "mysql" });
    const openSpy = vi.fn().mockResolvedValue(undefined);

    useConnectionStore.setState({ connections: [c1, cKey] });
    useSessionStore.setState({
      openId: c1.id,
      activeConnection: c1,
      openSessions: [{ id: c1.id, sessionId: "s1", connection: c1 }],
      open: openSpy,
    });

    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "connection_open") {
        throw "error.ssh.invalid_passphrase";
      }
      return [];
    });

    render(<CompareView />);
    fireEvent.click(
      screen.getByRole("button", { name: "快捷打开连接 ssh-key-mysql" }),
    );

    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith("c-key", undefined, cKey),
    );
  });
});
