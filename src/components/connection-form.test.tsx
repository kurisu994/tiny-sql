import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const eventListeners = new Map<string, Array<(event: { payload: unknown }) => void>>();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: (event: { payload: unknown }) => void) => {
    const list = eventListeners.get(event) ?? [];
    list.push(cb);
    eventListeners.set(event, list);
    return Promise.resolve(() => {
      const cur = eventListeners.get(event) ?? [];
      eventListeners.set(
        event,
        cur.filter((item) => item !== cb),
      );
    });
  }),
}));

import { invoke } from "@tauri-apps/api/core";
import { ConnectionDialogs } from "@/components/connection-dialogs";
import { SSH_KEYBOARD_INTERACTIVE_EVENT } from "@/lib/api/ssh";
import type { StoredConnection } from "@/lib/tauri-api";
import { ConnectionForm } from "@/components/connection-form";
import { useSettingsStore } from "@/stores/settings-store";

describe("ConnectionForm", () => {
  beforeEach(() => {
    eventListeners.clear();
    vi.mocked(invoke).mockReset();
  });

  it("新建模式渲染标题与字段", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);
    expect(screen.getByText("新建连接")).toBeInTheDocument();
    expect(screen.getByText("连接名称")).toBeInTheDocument();
    expect(screen.getByText("主机")).toBeInTheDocument();
    expect(screen.getByText("分组（可选）")).toBeInTheDocument();
  });

  it("编辑模式显示连接名与删除按钮", () => {
    const conn: StoredConnection = {
      id: "1",
      name: "prod-db",
      driver: "mysql",
      host: "h",
      port: 3306,
      user: "u",
      password: "",
      database: "",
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
    render(<ConnectionForm editing={conn} onDone={() => {}} />);
    expect(screen.getByText(/编辑连接：prod-db/)).toBeInTheDocument();
    expect(screen.getByText("删除")).toBeInTheDocument();
  });

  it("切换 PostgreSQL 时更新默认端口与用户并解锁 SSL 标签页", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.change(screen.getByLabelText("数据库类型"), {
      target: { value: "postgresql" },
    });

    expect(screen.getByLabelText("端口")).toHaveValue(5432);
    expect(screen.getByLabelText("用户")).toHaveValue("postgres");
    expect(
      screen.getByText(/可在「SSL」标签页配置 TLS 模式与 CA\/客户端证书路径/),
    ).toBeInTheDocument();

    const sslTab = screen.getByRole("tab", { name: "SSL" });
    expect(sslTab).toBeEnabled();

    fireEvent.mouseDown(sslTab, { button: 0, ctrlKey: false });
    expect(screen.getByLabelText("SSL 模式")).toBeEnabled();

    // 切回常规页并切换为 SQLite 时仍保持禁用 SSH 与 SSL
    fireEvent.mouseDown(screen.getByRole("tab", { name: "常规" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.change(screen.getByLabelText("数据库类型"), {
      target: { value: "sqlite" },
    });
    expect(screen.getByRole("tab", { name: "SSL" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "SSH" })).toBeDisabled();
  });

  it("新建连接使用 60 秒与连续 3 次 keepalive 默认值", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "高级" }), {
      button: 0,
      ctrlKey: false,
    });

    expect(
      screen.getByRole("checkbox", { name: "保持连接间隔（秒）" }),
    ).toBeChecked();
    expect(
      screen.getByRole("spinbutton", { name: "保持连接间隔（秒）" }),
    ).toHaveValue(60);
    expect(
      screen.getByRole("spinbutton", { name: "连续失败阈值（次）" }),
    ).toHaveValue(3);
  });

  it("高级页读取超时已解锁可编辑，未实现项（写入超时与压缩）仍置灰禁用并标注规划中", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "高级" }), {
      button: 0,
      ctrlKey: false,
    });

    const readCheckbox = screen.getByRole("checkbox", { name: "读取超时（秒）" });
    const readInput = screen.getByRole("spinbutton", { name: "读取超时（秒）" });
    const writeCheckbox = screen.getByRole("checkbox", { name: "写入超时（秒）" });
    const writeInput = screen.getByRole("spinbutton", { name: "写入超时（秒）" });
    const compressionCheckbox = screen.getByRole("checkbox", { name: "使用压缩" });

    expect(readCheckbox).toBeEnabled();
    expect(readCheckbox).not.toBeChecked();
    expect(readInput).toBeDisabled();
    fireEvent.click(readCheckbox);
    expect(readCheckbox).toBeChecked();
    expect(readInput).toBeEnabled();
    fireEvent.change(readInput, { target: { value: "45" } });
    expect(readInput).toHaveValue(45);

    expect(writeCheckbox).toBeDisabled();
    expect(writeCheckbox).not.toBeChecked();
    expect(writeInput).toBeDisabled();
    expect(compressionCheckbox).toBeDisabled();
    expect(compressionCheckbox).not.toBeChecked();
    expect(screen.getAllByText("规划中")).toHaveLength(2);

    // 可编辑项保持可用且可切换
    const autoConnect = screen.getByRole("checkbox", { name: "自动连接" });
    expect(autoConnect).toBeEnabled();
    expect(autoConnect).not.toBeChecked();
    fireEvent.click(autoConnect);
    expect(autoConnect).toBeChecked();

    expect(
      screen.getByRole("checkbox", { name: "连接超时（秒）" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("spinbutton", { name: "连接超时（秒）" }),
    ).toBeEnabled();
  });

  it("SSH 选择 keyboardInteractive 认证时隐藏密码与私钥路径并展示 OTP 提示", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSH" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByLabelText("通过 SSH 跳板连接"));
    fireEvent.click(screen.getByRole("button", { name: "+ 添加跳板" }));

    fireEvent.change(screen.getByLabelText("认证方式"), {
      target: { value: "keyboardInteractive" },
    });

    expect(screen.queryByLabelText("SSH 密码")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("私钥路径（支持 ~）"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("私钥 passphrase（仅测试）"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/JumpServer \/ Teleport \/ PAM \+ TOTP/),
    ).toBeInTheDocument();
  });

  it("SSH 选择 agent 认证时隐藏密码、私钥路径与测试 passphrase 输入框", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSH" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByLabelText("通过 SSH 跳板连接"));
    fireEvent.click(screen.getByRole("button", { name: "+ 添加跳板" }));

    fireEvent.change(screen.getByLabelText("认证方式"), {
      target: { value: "agent" },
    });

    expect(screen.queryByLabelText("SSH 密码")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("私钥路径（支持 ~）"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("私钥 passphrase（仅测试）"),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/SSH_AUTH_SOCK/)).toBeInTheDocument();
  });

  it("可从 SSH Config 单次导入多跳链路并展示非致命 warnings", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ssh_config_list_hosts") {
        return Promise.resolve(["prod-db", "staging-db"]);
      }
      if (cmd === "ssh_config_resolve_host") {
        return Promise.resolve({
          alias: "prod-db",
          hops: [
            {
              host: "bastion.internal",
              port: 2222,
              username: "ops",
              authType: "agent",
              password: null,
              privateKeyPath: null,
            },
          ],
          warnings: ["检测到 Include 指令，未自动展开"],
        });
      }
      return Promise.resolve(null);
    });

    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSH" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "从 SSH Config 导入" }));

    const hostBtn = await screen.findByRole("button", { name: /prod-db/ });
    fireEvent.click(hostBtn);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ssh_config_resolve_host", {
        alias: "prod-db",
      }),
    );

    expect(await screen.findByDisplayValue("bastion.internal")).toBeInTheDocument();
    expect(screen.getByDisplayValue("ops")).toBeInTheDocument();
    expect(screen.getByLabelText("通过 SSH 跳板连接")).toBeChecked();
    expect(
      screen.getByText("检测到 Include 指令，未自动展开"),
    ).toBeInTheDocument();
  });

  it("保存时携带归一化后的 group 字段", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "connection_create") {
        return Promise.resolve({ id: "new-1" });
      }
      if (cmd === "connection_list") {
        return Promise.resolve([]);
      }
      return Promise.resolve(null);
    });

    const onDone = vi.fn();
    render(<ConnectionForm editing={null} onDone={onDone} />);

    fireEvent.change(screen.getByLabelText("连接名称"), {
      target: { value: "核心账务" },
    });
    fireEvent.change(screen.getByLabelText("分组（可选）"), {
      target: { value: " 核心业务 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "connection_create",
        expect.objectContaining({
          input: expect.objectContaining({
            name: "核心账务",
            group: "核心业务",
          }),
        }),
      ),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it("测试连接会转发仅用于本次握手的私钥 passphrase", async () => {
    vi.mocked(invoke).mockResolvedValue({
      tunnelMs: 320,
      connectMs: 45,
      pingMs: 12,
      totalMs: 380,
    });
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSH" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByLabelText("通过 SSH 跳板连接"));
    fireEvent.click(screen.getByRole("button", { name: "+ 添加跳板" }));
    fireEvent.change(screen.getByLabelText("认证方式"), {
      target: { value: "privateKey" },
    });
    fireEvent.change(screen.getByLabelText("私钥 passphrase（仅测试）"), {
      target: { value: "test-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "connection_test",
        expect.objectContaining({ passphrase: "test-secret" }),
      ),
    );
  });

  it("测试连接成功后显示延迟与各段耗时", async () => {
    vi.mocked(invoke).mockResolvedValue({
      tunnelMs: 318.4,
      connectMs: 45.2,
      pingMs: 12.6,
      totalMs: 376.2,
    });
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    expect(await screen.findByText("✓ 连接成功 · 延迟 13 ms")).toBeInTheDocument();
    expect(
      screen.getByText("SSH 隧道 318 ms · 建立连接 45 ms · 总计 376 ms"),
    ).toBeInTheDocument();
  });

  it("直连没有隧道段，且不足 10ms 的延迟保留一位小数", async () => {
    vi.mocked(invoke).mockResolvedValue({
      tunnelMs: null,
      connectMs: 8.32,
      pingMs: 0.44,
      totalMs: 9.1,
    });
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    expect(await screen.findByText("✓ 连接成功 · 延迟 0.4 ms")).toBeInTheDocument();
    expect(screen.getByText("建立连接 8.3 ms · 总计 9.1 ms")).toBeInTheDocument();
  });

  it("测试连接遇 MITM 指纹不匹配时提供跳转信任主机设置，且修改字段后清除旧测试结果", async () => {
    useSettingsStore.setState({ requestedSettingsTab: null });
    vi.mocked(invoke).mockRejectedValueOnce("error.ssh.host_key_mismatch");
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    const jumpBtn = await screen.findByRole("button", {
      name: "信任主机设置",
    });
    fireEvent.click(jumpBtn);
    expect(useSettingsStore.getState().requestedSettingsTab).toBe(
      "trusted-hosts",
    );

    // 修改主机字段后旧测试结果应自动失效清除
    fireEvent.change(screen.getByLabelText("主机"), {
      target: { value: "10.0.0.2" },
    });
    expect(
      screen.queryByRole("button", { name: "信任主机设置" }),
    ).not.toBeInTheDocument();
  });

  it("在途测试连接被字段或测试 passphrase 修改作废后，迟到成功不会覆盖新测试的 MITM 告警", async () => {
    let resolveFirst!: (val: unknown) => void;
    let rejectSecond!: (err: unknown) => void;
    let callCount = 0;

    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd !== "connection_test") return Promise.resolve(null);
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise((_, reject) => {
        rejectSecond = reject;
      });
    });

    render(<ConnectionForm editing={null} onDone={() => {}} />);

    // 发起第 1 次测试（挂起中）
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(callCount).toBe(1));

    // 修改主机使第 1 次在途测试失效，再发起第 2 次测试
    fireEvent.change(screen.getByLabelText("主机"), {
      target: { value: "10.0.0.99" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(callCount).toBe(2));

    // 第 2 次测试先返回 MITM 错误
    rejectSecond("error.ssh.host_key_mismatch");
    expect(
      await screen.findByRole("button", { name: "信任主机设置" }),
    ).toBeInTheDocument();

    // 第 1 次迟到成功返回，绝不能覆盖 MITM 告警
    resolveFirst({
      tunnelMs: null,
      connectMs: 10,
      pingMs: 2,
      totalMs: 12,
    });
    await Promise.resolve();
    expect(
      screen.getByRole("button", { name: "信任主机设置" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/连接成功/)).not.toBeInTheDocument();

    // 切到 SSH 页修改 testPassphrase 同样清除旧测试状态
    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSH" }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(screen.getByLabelText("通过 SSH 跳板连接"));
    fireEvent.click(screen.getByRole("button", { name: "+ 添加跳板" }));
    fireEvent.change(screen.getByLabelText("认证方式"), {
      target: { value: "privateKey" },
    });
    fireEvent.change(screen.getByLabelText("私钥 passphrase（仅测试）"), {
      target: { value: "new-pass" },
    });
    expect(
      screen.queryByRole("button", { name: "信任主机设置" }),
    ).not.toBeInTheDocument();
  });

  it("ConnectionDialogs 响应 SSH keyboard-interactive 挑战并正确处理 echo 掩码与取消", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    render(<ConnectionDialogs />);

    await waitFor(() =>
      expect(
        eventListeners.get(SSH_KEYBOARD_INTERACTIVE_EVENT)?.length ?? 0,
      ).toBe(1),
    );

    const emitKi = (payload: unknown) => {
      act(() => {
        for (const cb of eventListeners.get(SSH_KEYBOARD_INTERACTIVE_EVENT) ?? []) {
          cb({ payload });
        }
      });
    };

    emitKi({
      challengeId: "chg-1",
      connectionId: "conn-1",
      hopIndex: 0,
      host: "bastion.internal",
      port: 22,
      username: "ops",
      name: "2FA",
      instructions: "请输入 OTP 与确认理由",
      prompts: [
        { prompt: "Verification code:", echo: false },
        { prompt: "Reason:", echo: true },
      ],
    });

    const otpInput = await screen.findByLabelText("Verification code:");
    const reasonInput = screen.getByLabelText("Reason:");
    expect(otpInput).toHaveAttribute("type", "password");
    expect(otpInput).toHaveAttribute("autocomplete", "off");
    expect(reasonInput).toHaveAttribute("type", "text");
    expect(reasonInput).toHaveAttribute("autocomplete", "off");

    fireEvent.change(otpInput, { target: { value: "654321" } });
    fireEvent.change(reasonInput, { target: { value: "deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "提交验证" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "ssh_keyboard_interactive_response",
        {
          challengeId: "chg-1",
          answers: ["654321", "deploy"],
        },
      ),
    );

    // 取消时必须回传 answers: null
    emitKi({
      challengeId: "chg-2",
      connectionId: "conn-1",
      hopIndex: 1,
      host: "inner.internal",
      port: 22,
      username: "ops",
      name: "",
      instructions: "",
      prompts: [{ prompt: "PIN:", echo: false }],
    });

    expect(await screen.findByLabelText("PIN:")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "ssh_keyboard_interactive_response",
        {
          challengeId: "chg-2",
          answers: null,
        },
      ),
    );
  });

  it("支持从连接串一键解析填充 MySQL / PostgreSQL(含 SSL) / SQLite，并对非法串给出内联报错", () => {
    render(<ConnectionForm editing={null} onDone={() => {}} />);

    // 新建模式自动聚焦连接名称输入框
    expect(screen.getByLabelText("连接名称")).toHaveFocus();

    const uriInput = screen.getByLabelText("从连接串填充");

    // 1. 粘贴 PostgreSQL 连接串（含 IPv6、编码密码与 sslmode）立即解析填充
    fireEvent.paste(uriInput, {
      clipboardData: {
        getData: () =>
          "postgresql://ops:p%40ss@[::1]:5433/analytics?sslmode=verify-full",
      },
    });
    expect(screen.getByLabelText("数据库类型")).toHaveValue("postgresql");
    expect(screen.getByLabelText("主机")).toHaveValue("::1");
    expect(screen.getByLabelText("端口")).toHaveValue(5433);
    expect(screen.getByLabelText("用户")).toHaveValue("ops");
    expect(screen.getByLabelText("密码")).toHaveValue("p@ss");
    expect(screen.getByLabelText("默认数据库（可空）")).toHaveValue("analytics");
    expect(screen.getByRole("status")).toHaveTextContent("verify_identity");

    // 验证 SSL 标签页已同步更新为 verify_identity
    fireEvent.mouseDown(screen.getByRole("tab", { name: "SSL" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByLabelText("SSL 模式")).toHaveValue("verify_identity");

    // 2. 切回常规页点击「解析填充」按钮解析 SQLite 连接串
    fireEvent.mouseDown(screen.getByRole("tab", { name: "常规" }), {
      button: 0,
      ctrlKey: false,
    });
    const uriInputAgain = screen.getByLabelText("从连接串填充");
    fireEvent.change(uriInputAgain, {
      target: { value: "sqlite:///tmp/demo.sqlite3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析填充" }));
    expect(screen.getByLabelText("数据库类型")).toHaveValue("sqlite");
    expect(screen.getByLabelText("数据库文件")).toHaveValue("/tmp/demo.sqlite3");

    // 3. 非法连接串返回结构化错误提示，不抛异常
    fireEvent.change(uriInputAgain, {
      target: { value: "redis://127.0.0.1:6379" },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析填充" }));
    expect(screen.getByRole("alert")).toHaveTextContent("不支持的连接协议");
  });

  it("编辑历史连接时即使原配置 writeTimeoutEnabled 为 true，规划中项仍强制渲染为未勾选", () => {
    const legacyConn: StoredConnection = {
      id: "legacy-1",
      name: "legacy",
      driver: "mysql",
      host: "127.0.0.1",
      port: 3306,
      user: "root",
      password: "",
      database: "",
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
        compressionEnabled: true,
        autoConnect: false,
      },
    };
    render(<ConnectionForm editing={legacyConn} onDone={() => {}} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "高级" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByRole("checkbox", { name: "写入超时（秒）" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "使用压缩" })).not.toBeChecked();
  });
});
