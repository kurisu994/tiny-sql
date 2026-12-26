import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import type { StoredConnection } from "@/lib/tauri-api";
import { ConnectionForm } from "@/components/connection-form";
import { useSettingsStore } from "@/stores/settings-store";

describe("ConnectionForm", () => {
  beforeEach(() => {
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

  it("高级页未实现项（读取/写入超时与压缩）置灰禁用并标注规划中，其余项仍可编辑", () => {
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

    expect(readCheckbox).toBeDisabled();
    expect(readInput).toBeDisabled();
    expect(writeCheckbox).toBeDisabled();
    expect(writeCheckbox).toBeChecked();
    expect(writeInput).toBeDisabled();
    expect(compressionCheckbox).toBeDisabled();
    expect(screen.getAllByText("规划中")).toHaveLength(3);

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
});
