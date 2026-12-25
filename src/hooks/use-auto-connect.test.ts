import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { useAutoConnect } from "@/hooks/use-auto-connect";
import type { StoredConnection } from "@/lib/tauri-api";
import { useConnectionStore } from "@/stores/connection-store";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore } from "@/stores/session-store";

function makeConn(id: string, autoConnect: boolean): StoredConnection {
  return {
    id,
    name: `conn-${id}`,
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
      compressionEnabled: false,
      autoConnect,
    },
  };
}

describe("useAutoConnect", () => {
  const openMock = vi.fn<
    (
      id: string,
      passphrase?: string,
      connection?: StoredConnection,
    ) => Promise<void>
  >();

  beforeEach(() => {
    openMock.mockReset();
    openMock.mockResolvedValue(undefined);
    useSecurityStore.setState({
      status: "disabled",
      canPersistPassphrase: false,
      initialized: false,
    });
    useConnectionStore.setState({
      connections: [],
      loading: false,
      initialized: false,
      error: null,
    });
    useSessionStore.setState({
      openId: null,
      activeConnection: null,
      status: "idle",
      passphraseFor: null,
      open: openMock,
    });
  });

  it("安全状态未初始化、锁定中或连接列表未首轮加载时不触发", () => {
    useConnectionStore.setState({
      connections: [makeConn("1", true)],
      initialized: true,
    });
    const { rerender } = renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();

    // 已初始化但锁定
    act(() => {
      useSecurityStore.setState({ initialized: true, status: "locked" });
    });
    rerender();
    expect(openMock).not.toHaveBeenCalled();

    // 已解锁但连接未首轮加载完成
    act(() => {
      useSecurityStore.setState({ initialized: true, status: "unlocked" });
      useConnectionStore.setState({ initialized: false });
    });
    rerender();
    expect(openMock).not.toHaveBeenCalled();
  });

  it("首轮加载为空列表时也会锁存，后续新建 autoConnect 连接不误触发", () => {
    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({ connections: [], initialized: true });
    const { rerender } = renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();

    // 用户后续新建一个勾选了 autoConnect 的连接
    act(() => {
      useConnectionStore.setState({
        connections: [makeConn("1", true)],
        initialized: true,
      });
    });
    rerender();
    expect(openMock).not.toHaveBeenCalled();
  });

  it("从锁定解锁且连接就绪后触发一次，刷新列表不二次触发", async () => {
    const conn1 = makeConn("1", true);
    const conn2 = makeConn("2", false);
    useSecurityStore.setState({ initialized: true, status: "locked" });
    useConnectionStore.setState({ connections: [conn1, conn2], initialized: false });

    const { rerender } = renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();

    act(() => {
      useSecurityStore.setState({ initialized: true, status: "unlocked" });
      useConnectionStore.setState({ connections: [conn1, conn2], initialized: true });
    });
    rerender();

    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    expect(openMock).toHaveBeenCalledWith("1", undefined, conn1);

    // 刷新/更新连接列表不二次触发
    act(() => {
      useConnectionStore.setState({
        connections: [conn1, makeConn("3", true)],
        initialized: true,
      });
    });
    rerender();
    await Promise.resolve();
    expect(openMock).toHaveBeenCalledTimes(1);
  });

  it("已有 openId 时跳过自动连接", () => {
    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({
      connections: [makeConn("1", true)],
      initialized: true,
    });
    useSessionStore.setState({ openId: "manual-conn" });

    renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();
  });

  it("status === connecting 且 openId === null 时不抢占手动连接", () => {
    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({
      connections: [makeConn("1", true)],
      initialized: true,
    });
    useSessionStore.setState({
      openId: null,
      status: "connecting",
      passphraseFor: null,
    });

    renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();
  });

  it("passphraseFor !== null 且 openId === null 时不抢占密码弹窗", () => {
    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({
      connections: [makeConn("1", true)],
      initialized: true,
    });
    useSessionStore.setState({
      openId: null,
      status: "idle",
      passphraseFor: "manual-1",
    });

    renderHook(() => useAutoConnect());
    expect(openMock).not.toHaveBeenCalled();
  });

  it("多条 autoConnect 中 #1 挂起期间用户手动打开 manual-99，#1 结束后不调用 #2", async () => {
    const c1 = makeConn("1", true);
    const c2 = makeConn("2", true);
    let resolveFirst!: () => void;

    openMock.mockImplementation((id) => {
      if (id === "1") {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve();
    });

    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({ connections: [c1, c2], initialized: true });

    renderHook(() => useAutoConnect());
    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));

    // #1 尚未完成期间用户手动切换到 manual-99
    act(() => {
      useSessionStore.setState({
        openId: "manual-99",
        activeConnection: makeConn("manual-99", false),
        status: "connected",
      });
    });

    await act(async () => {
      resolveFirst();
    });
    await Promise.resolve();

    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith("1", undefined, c1);
  });

  it("多条 autoConnect 按列表顺序串行打开", async () => {
    const c1 = makeConn("1", true);
    const c2 = makeConn("2", false);
    const c3 = makeConn("3", true);
    const order: string[] = [];

    let resolveFirst!: () => void;
    openMock.mockImplementation((id) => {
      order.push(`start:${id}`);
      if (id === "1") {
        return new Promise<void>((resolve) => {
          resolveFirst = () => {
            order.push(`end:${id}`);
            useSessionStore.setState({ status: "connected" });
            resolve();
          };
        });
      }
      order.push(`end:${id}`);
      useSessionStore.setState({ status: "connected" });
      return Promise.resolve();
    });

    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({ connections: [c1, c2, c3], initialized: true });

    renderHook(() => useAutoConnect());

    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["start:1"]);

    await act(async () => {
      resolveFirst();
    });
    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(2));
    expect(order).toEqual(["start:1", "end:1", "start:3", "end:3"]);
    expect(openMock).toHaveBeenNthCalledWith(1, "1", undefined, c1);
    expect(openMock).toHaveBeenNthCalledWith(2, "3", undefined, c3);
  });

  it("遇 passphraseFor !== null 时立即中止后续自动连接", async () => {
    const c1 = makeConn("1", true);
    const c2 = makeConn("2", true);
    openMock.mockImplementation(async (id) => {
      if (id === "1") {
        useSessionStore.setState({ status: "idle", passphraseFor: "1" });
      }
    });

    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({ connections: [c1, c2], initialized: true });

    renderHook(() => useAutoConnect());

    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith("1", undefined, c1);
  });

  it("遇 status === error 时立即中止后续自动连接", async () => {
    const c1 = makeConn("1", true);
    const c2 = makeConn("2", true);
    openMock.mockImplementation(async (id) => {
      if (id === "1") {
        useSessionStore.setState({ status: "error", passphraseFor: null });
      }
    });

    useSecurityStore.setState({ initialized: true, status: "disabled" });
    useConnectionStore.setState({ connections: [c1, c2], initialized: true });

    renderHook(() => useAutoConnect());

    await waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith("1", undefined, c1);
  });
});
