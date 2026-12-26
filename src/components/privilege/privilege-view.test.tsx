import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { PrivilegeView } from "@/components/privilege-view";
import { MASKED_PASSWORD_LITERAL } from "@/lib/privilege";
import type { StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

function makeConn(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: "c1",
    name: "prod-mysql",
    driver: "mysql",
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "app",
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
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useConfirmStore.getState().cancelAll();
  useSessionStore.setState({
    openId: "c1",
    activeConnection: makeConn(),
    databases: [{ name: "app", isCurrent: true }],
  });
});

describe("PrivilegeView", () => {
  it("P0-05：新建用户弹窗与确认框仅显示脱敏密码，实际执行使用真实密码", async () => {
    const confirmMock = vi.fn().mockResolvedValue(true);
    useConfirmStore.setState({ confirm: confirmMock });

    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_list_accounts") {
        return {
          driver: "mysql",
          readOnly: false,
          accounts: [{ name: "root", host: "localhost", canLogin: true }],
        };
      }
      if (cmd === "db_query") return { columns: [], rows: [] };
      if (cmd === "db_show_grants") return ["GRANT USAGE ON *.* TO 'app_ro'@'%'"];
      return [];
    });

    render(<PrivilegeView />);
    const createTrigger = await screen.findByRole("button", { name: /新建用户/ });
    fireEvent.click(createTrigger);

    fireEvent.change(screen.getByPlaceholderText("例如 app_reader"), {
      target: { value: "app_ro" },
    });
    fireEvent.change(screen.getByPlaceholderText("输入强密码（不含单引号或反斜杠）"), {
      target: { value: "TopSecretPwd99" },
    });

    // 弹窗实时预览必须脱敏，严禁泄露明文密码
    const preview = screen.getByTestId("create-user-sql-preview");
    expect(preview.textContent).toContain(MASKED_PASSWORD_LITERAL);
    expect(preview.textContent).not.toContain("TopSecretPwd99");

    fireEvent.click(screen.getByRole("button", { name: "预览并创建" }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    const confirmArg = confirmMock.mock.calls[0][0];
    expect(confirmArg.sql).toContain(MASKED_PASSWORD_LITERAL);
    expect(confirmArg.sql).not.toContain("TopSecretPwd99");

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "db_query",
        expect.objectContaining({
          id: "c1",
          sql: "CREATE USER 'app_ro'@'%' IDENTIFIED BY 'TopSecretPwd99';",
          allowWrite: true,
        }),
      ),
    );
  });

  it("PostgreSQL 模式只展示角色属性与引导，不穿帮显示 SHOW GRANTS", async () => {
    useSessionStore.setState({
      openId: "pg1",
      activeConnection: makeConn({ id: "pg1", name: "pg-main", driver: "postgresql" }),
    });
    vi.mocked(invoke).mockResolvedValue({
      driver: "postgresql",
      readOnly: true,
      accounts: [{ name: "postgres", host: null, canLogin: true }],
    });

    render(<PrivilegeView />);
    expect(await screen.findByText("postgres")).toBeInTheDocument();
    expect(screen.queryByText(/SHOW GRANTS/)).not.toBeInTheDocument();
    expect(screen.getByText(/PostgreSQL 角色只读视图/)).toBeInTheDocument();
  });

  it("SQLite 模式展示嵌入式数据库专属空状态，不调用 db_list_accounts", () => {
    useSessionStore.setState({
      openId: "sq1",
      activeConnection: makeConn({ id: "sq1", name: "local.db", driver: "sqlite" }),
    });

    render(<PrivilegeView />);
    expect(screen.getByText(/SQLite 不提供服务端账号与权限系统/)).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith("db_list_accounts", expect.anything());
  });

  it("快速切换账号时按真实 IPC 载荷与请求代次丢弃过期的 SHOW GRANTS 响应", async () => {
    let resolveAlice!: (rows: string[]) => void;
    const alicePromise = new Promise<string[]>((resolve) => {
      resolveAlice = resolve;
    });
    const requestedNames: string[] = [];

    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "db_list_accounts") {
        return {
          driver: "mysql",
          readOnly: false,
          accounts: [
            { name: "alice", host: "%", canLogin: true },
            { name: "bob", host: "%", canLogin: true },
          ],
        };
      }
      if (cmd === "db_show_grants") {
        const name = (args as { input?: { name?: string } })?.input?.name ?? "";
        requestedNames.push(name);
        if (name === "alice") return alicePromise;
        return ["GRANT SELECT ON `shop`.* TO 'bob'@'%'"];
      }
      return [];
    });

    render(<PrivilegeView />);
    const aliceBtn = await screen.findByRole("button", { name: /alice/ });
    const bobBtn = screen.getByRole("button", { name: /bob/ });

    fireEvent.click(aliceBtn);
    fireEvent.click(bobBtn);

    expect(
      await screen.findByText("GRANT SELECT ON `shop`.* TO 'bob'@'%'"),
    ).toBeInTheDocument();
    expect(requestedNames).toEqual(["alice", "bob"]);

    // 迟到的 alice 响应不得覆盖当前选中的 bob 权限展示
    resolveAlice(["GRANT ALL PRIVILEGES ON *.* TO 'alice'@'%'"]);
    await new Promise((r) => setTimeout(r, 20));
    expect(
      screen.getByText("GRANT SELECT ON `shop`.* TO 'bob'@'%'"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("GRANT ALL PRIVILEGES ON *.* TO 'alice'@'%'"),
    ).not.toBeInTheDocument();
  });

  it("授权执行期间切换到新账号后，原账号 GRANT 完成不得覆盖新账号权限", async () => {
    const confirmMock = vi.fn().mockResolvedValue(true);
    useConfirmStore.setState({ confirm: confirmMock });

    let resolveGrantQuery!: (res: unknown) => void;
    const grantQueryPromise = new Promise((resolve) => {
      resolveGrantQuery = resolve;
    });
    let showGrantsAliceCount = 0;

    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "db_list_accounts") {
        return {
          driver: "mysql",
          readOnly: false,
          accounts: [
            { name: "alice", host: "%", canLogin: true },
            { name: "bob", host: "%", canLogin: true },
          ],
        };
      }
      if (cmd === "db_show_grants") {
        const name = (args as { input?: { name?: string } })?.input?.name ?? "";
        if (name === "alice") {
          showGrantsAliceCount += 1;
          return ["GRANT SELECT ON *.* TO 'alice'@'%'"];
        }
        return ["GRANT INSERT ON `orders`.* TO 'bob'@'%'"];
      }
      if (cmd === "db_query") return grantQueryPromise;
      return [];
    });

    render(<PrivilegeView />);
    fireEvent.click(await screen.findByRole("button", { name: /alice/ }));
    expect(
      await screen.findByText("GRANT SELECT ON *.* TO 'alice'@'%'"),
    ).toBeInTheDocument();

    // 切到「授予 / 收回权限」发起对 alice 的 GRANT（Radix Tabs 需 mouseDown + click 或 pointerDown）
    const manageTab = screen.getByRole("tab", { name: /授予 \/ 收回权限/ });
    fireEvent.mouseDown(manageTab);
    fireEvent.click(manageTab);
    fireEvent.click(await screen.findByRole("button", { name: "预览并授予 GRANT" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("db_query", expect.anything()));

    // 在 alice 的 GRANT 在途期间切换到 bob
    fireEvent.click(screen.getByRole("button", { name: /bob/ }));
    expect(
      await screen.findByText("GRANT INSERT ON `orders`.* TO 'bob'@'%'"),
    ).toBeInTheDocument();

    // alice 的 GRANT 完成后不得再去拉 alice 的 grants 覆盖 bob
    resolveGrantQuery({ columns: [], rows: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect(showGrantsAliceCount).toBe(1);
    expect(
      screen.getByText("GRANT INSERT ON `orders`.* TO 'bob'@'%'"),
    ).toBeInTheDocument();
  });

  it("单库模式拒绝手输通配符 * 并禁用授权按钮", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "db_list_accounts") {
        return {
          driver: "mysql",
          readOnly: false,
          accounts: [{ name: "alice", host: "%", canLogin: true }],
        };
      }
      if (cmd === "db_show_grants") return [];
      return [];
    });

    render(<PrivilegeView />);
    fireEvent.click(await screen.findByRole("button", { name: /alice/ }));
    const manageTab = await screen.findByRole("tab", { name: /授予 \/ 收回权限/ });
    fireEvent.mouseDown(manageTab);
    fireEvent.click(manageTab);

    // 关闭全局作用域开关，进入单库模式并输入 *
    fireEvent.click(await screen.findByRole("switch", { name: "全局作用域" }));
    const dbInput = await screen.findByLabelText("目标数据库名");
    fireEvent.change(dbInput, { target: { value: "*" } });

    expect(screen.getByText(/单库模式不允许输入通配符 \*/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "预览并授予 GRANT" })).toBeDisabled();
    expect(screen.queryByText(/ON \*\.\*/)).not.toBeInTheDocument();
  });
});
