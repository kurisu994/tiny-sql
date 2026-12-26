import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { TopologyGraph } from "@/components/topology-graph";
import type { StoredConnection } from "@/lib/tauri-api";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

const connection: StoredConnection = {
  id: "c1",
  name: "prod",
  driver: "postgresql",
  host: "db.internal",
  port: 5432,
  user: "postgres",
  password: "",
  database: "app",
  ssh: {
    enabled: true,
    hops: [
      {
        host: "bastion.internal",
        port: 22,
        username: "deploy",
        authType: "password",
        password: "",
      },
    ],
  },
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

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
});

describe("TopologyGraph SSH RTT", () => {
  it("显示累计协议 RTT 且标签不含 SSH 前缀", () => {
    render(
      <TopologyGraph
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{
          0: {
            status: "connected",
            reason: null,
            rttState: "measured",
            rttMs: 12.6,
          },
        }}
      />,
    );

    expect(screen.getByText("13 ms")).toHaveAttribute(
      "title",
      expect.stringContaining("不是 ICMP"),
    );
    expect(screen.queryByText("SSH 13 ms")).not.toBeInTheDocument();
    expect(screen.getByText("PostgreSQL")).toBeInTheDocument();
  });

  it("RTT 超时独立显示且不把节点改成断开", () => {
    render(
      <TopologyGraph
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{
          0: {
            status: "connected",
            reason: null,
            rttState: "timeout",
            rttMs: null,
          },
        }}
      />,
    );

    expect(screen.getByText("超时")).toBeInTheDocument();
    expect(screen.queryByText("SSH 超时")).not.toBeInTheDocument();
    expect(screen.getAllByText("正常")).toHaveLength(3);
  });

  it("数据库节点显示 SELECT 1 累计延迟", () => {
    render(
      <TopologyGraph
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{
          0: {
            status: "connected",
            reason: null,
            rttState: "measured",
            rttMs: 12.6,
          },
        }}
        databaseRtt={{ rttState: "measured", rttMs: 18.2 }}
      />,
    );

    expect(screen.getByText("18 ms")).toHaveAttribute(
      "title",
      expect.stringContaining("SELECT 1"),
    );
  });

  it("拖动画布会平移内容", () => {
    render(
      <TopologyGraph
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{}}
      />,
    );
    const canvas = screen.getByTestId("topology-canvas");
    const content = screen.getByTestId("topology-canvas-content");
    fireEvent.pointerDown(canvas, { button: 0, clientX: 120, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 80, clientY: 10 });
    expect(content.style.transform).toBe("translate(-40px, 0px)");
  });
});

describe("TopologyGraph 三模式联动（auto / expanded / compact）", () => {
  it("collapsible + auto 在健康连接时默认展示 34px 紧凑脉冲条，可手动展开/收起", () => {
    render(
      <TopologyGraph
        collapsible
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{
          0: {
            status: "connected",
            reason: null,
            rttState: "measured",
            rttMs: 12.6,
          },
        }}
        databaseRtt={{ rttState: "measured", rttMs: 18.2 }}
      />,
    );

    expect(screen.getByTestId("topology-compact-strip")).toBeInTheDocument();
    expect(screen.queryByTestId("topology-canvas")).not.toBeInTheDocument();
    expect(screen.getByText("13 ms")).toHaveAttribute(
      "title",
      expect.stringContaining("不是 ICMP"),
    );
    expect(screen.getByText("18 ms")).toHaveAttribute(
      "title",
      expect.stringContaining("SELECT 1"),
    );

    // 点击展开按钮后切换至交互画布
    fireEvent.click(screen.getByRole("button", { name: "展开拓扑画布" }));
    expect(screen.getByTestId("topology-canvas")).toBeInTheDocument();

    // 点击收起按钮回到紧凑脉冲条
    fireEvent.click(screen.getByRole("button", { name: "收起为紧凑拓扑条" }));
    expect(screen.getByTestId("topology-compact-strip")).toBeInTheDocument();
  });

  it("collapsible + auto 在跳点故障时自动展开诊断画布并展示中文归因", () => {
    render(
      <TopologyGraph
        collapsible
        connection={connection}
        sessionStatus="error"
        hopStatuses={{
          0: {
            status: "failed",
            reason: "error.ssh.auth_failed",
            rttState: "idle",
            rttMs: null,
          },
        }}
      />,
    );

    expect(screen.getByTestId("topology-canvas")).toBeInTheDocument();
    expect(screen.getByText(/SSH 认证失败/)).toBeInTheDocument();
  });

  it("点击模式切换胶囊会持久化更新 settings-store.topologyMode", () => {
    render(
      <TopologyGraph
        collapsible
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{}}
      />,
    );

    expect(screen.getByTestId("topology-compact-strip")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(useSettingsStore.getState().topologyMode).toBe("expanded");
    expect(screen.getByTestId("topology-canvas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "紧凑" }));
    expect(useSettingsStore.getState().topologyMode).toBe("compact");
    expect(screen.getByTestId("topology-compact-strip")).toBeInTheDocument();
  });

  it("放大画布至 150% 时平移边界按缩放后尺寸计算，缩回 100% 自动重钳位", () => {
    render(
      <TopologyGraph
        connection={connection}
        sessionStatus="connected"
        hopStatuses={{}}
      />,
    );

    const canvas = screen.getByTestId("topology-canvas");
    const content = screen.getByTestId("topology-canvas-content");
    Object.defineProperty(canvas, "clientWidth", {
      configurable: true,
      value: 300,
    });
    Object.defineProperty(canvas, "clientHeight", {
      configurable: true,
      value: 80,
    });
    Object.defineProperty(content, "offsetWidth", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(content, "offsetHeight", {
      configurable: true,
      value: 48,
    });

    // 连点放大 4 次达到上限 1.5 (150%)：scaledWidth = 600，minX = 80 - 600 = -520
    const zoomIn = screen.getByRole("button", { name: "放大拓扑" });
    fireEvent.click(zoomIn);
    fireEvent.click(zoomIn);
    fireEvent.click(zoomIn);
    fireEvent.click(zoomIn);
    expect(screen.getByText("150%")).toBeInTheDocument();

    // 向左大幅拖拽应能到达 -520px（若未乘 scale 会被误锁在 -320px）
    fireEvent.pointerDown(canvas, { button: 0, clientX: 600, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 0, clientY: 10 });
    fireEvent.pointerUp(window);
    expect(content.style.transform).toBe("translate(-520px, 0px) scale(1.5)");

    // 缩小 4 次至 90%（1.5 -> 1.35 -> 1.2 -> 1.05 -> 0.9）时自动按新尺寸重钳位（minX = 80 - 360 = -280）
    const zoomOut = screen.getByRole("button", { name: "缩小拓扑" });
    fireEvent.click(zoomOut);
    fireEvent.click(zoomOut);
    fireEvent.click(zoomOut);
    fireEvent.click(zoomOut);
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(content.style.transform).toBe("translate(-280px, 0px) scale(0.9)");
  });
});
