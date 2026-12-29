import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { ErView } from "@/components/er-view";
import { buildErExportSvg } from "@/lib/er-export";
import { metadataCache } from "@/lib/metadata-cache";
import type { StoredConnection, TableOverview } from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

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

const tables: TableOverview[] = [
  {
    name: "orders",
    comment: "订单表",
    columns: [
      { name: "user_id", dataType: "bigint(20)", nullable: false, columnKey: "MUL", defaultValue: null, comment: "下单用户" },
      { name: "id", dataType: "bigint(20)", nullable: false, columnKey: "PRI", defaultValue: null, comment: null },
    ],
    constraints: [
      { name: "PRIMARY", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
      { name: "fk_user", constraintType: "FOREIGN KEY", columns: ["user_id"], reference: "app.users(id)" },
    ],
  },
  {
    name: "users",
    comment: null,
    columns: [
      { name: "id", dataType: "bigint(20)", nullable: false, columnKey: "PRI", defaultValue: null, comment: null },
    ],
    constraints: [
      { name: "PRIMARY", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
    ],
  },
];

beforeEach(() => {
  // jsdom 没有 ResizeObserver / 布局尺寸，补最小实现让画布逻辑跑通
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  metadataCache.clear();
  vi.mocked(invoke).mockResolvedValue(tables);
  useSessionStore.setState({
    openId: "c1",
    activeConnection: connection,
    selectedDb: "app",
    selectedSchema: null,
    selectTable: vi.fn(),
  });
});

describe("ErView", () => {
  it("实体按表头 + 列清单渲染，主键排在最上", async () => {
    render(<ErView />);
    const orders = await screen.findByTestId("er-entity-orders");
    const columns = [...orders.querySelectorAll("[data-column]")].map(
      (el) => el.getAttribute("data-column"),
    );
    expect(columns).toEqual(["id", "user_id"]);
    expect(orders).toHaveTextContent("订单表");
    expect(orders).toHaveTextContent("bigint(20)");
    expect(orders).toHaveTextContent("下单用户");
  });

  it("外键画出连线，点击后显示引用明细", async () => {
    const { container } = render(<ErView />);
    await screen.findByTestId("er-entity-orders");
    const edge = container.querySelector("[data-edge]");
    expect(edge).not.toBeNull();
    fireEvent.click(edge!);
    await waitFor(() =>
      expect(screen.getByTestId("er-edge-detail").textContent).toContain(
        "orders.user_id → users.id",
      ),
    );
  });

  it("折叠后只留表头", async () => {
    render(<ErView />);
    const orders = await screen.findByTestId("er-entity-orders");
    expect(orders.querySelectorAll("[data-column]")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("折叠为表头"));
    await waitFor(() =>
      expect(
        screen.getByTestId("er-entity-orders").querySelectorAll("[data-column]"),
      ).toHaveLength(0),
    );
  });

  it("缩放直接改画布 transform，不经 React 状态", async () => {
    render(<ErView />);
    await screen.findByTestId("er-entity-orders");
    const content = screen.getByTestId("er-canvas-content");
    const before = content.style.transform;
    fireEvent.wheel(screen.getByTestId("er-canvas"), { deltaY: -200, ctrlKey: true });
    await waitFor(() => expect(content.style.transform).not.toBe(before));
    expect(content.style.transform).toMatch(/scale\(/);
  });

  it("选中卡片后可通过显式按钮跳转表数据，且支持关系清单抽屉", async () => {
    const selectTable = vi.fn();
    const setWorkspace = vi.fn();
    useSessionStore.setState({ selectTable, setWorkspace });

    render(<ErView />);
    const orders = await screen.findByTestId("er-entity-orders");
    fireEvent.click(orders);

    const openBtn = await screen.findByLabelText("查看 orders 表数据");
    fireEvent.click(openBtn);
    expect(selectTable).toHaveBeenCalledWith("orders", { database: "app", schema: null });
    expect(setWorkspace).toHaveBeenCalledWith("browse");

    fireEvent.click(screen.getByLabelText("切换关系清单"));
    expect(screen.getByLabelText("表与外键关系清单")).toBeInTheDocument();
  });

  it("支持开启「推断关联」虚线展示虚拟边并在关系清单标出「命名推断」", async () => {
    const tablesWithoutFk: TableOverview[] = [
      {
        name: "users",
        comment: null,
        columns: [
          { name: "id", dataType: "bigint", nullable: false, columnKey: "PRI", defaultValue: null, comment: null },
        ],
        constraints: [
          { name: "PRIMARY", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
        ],
      },
      {
        name: "posts",
        comment: null,
        columns: [
          { name: "id", dataType: "bigint", nullable: false, columnKey: "PRI", defaultValue: null, comment: null },
          { name: "user_id", dataType: "bigint", nullable: false, columnKey: "", defaultValue: null, comment: null },
        ],
        constraints: [
          { name: "PRIMARY", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
        ],
      },
    ];
    vi.mocked(invoke).mockResolvedValueOnce(tablesWithoutFk);

    const { container } = render(<ErView />);
    await screen.findByTestId("er-entity-posts");

    // 默认关闭推断关联：无连线
    expect(container.querySelectorAll("[data-edge]")).toHaveLength(0);

    // 开启「推断关联」：渲染虚线虚拟边，且关系抽屉显示「命名推断」徽章
    fireEvent.click(screen.getByLabelText("显示命名推断关联"));
    await waitFor(() =>
      expect(container.querySelectorAll('[data-inferred="true"]')).toHaveLength(1),
    );
    const inferredPath = container.querySelector(
      '[data-inferred="true"] path[stroke-dasharray]',
    );
    expect(inferredPath?.getAttribute("stroke-dasharray")).toBe("5 4");

    fireEvent.click(screen.getByLabelText("切换关系清单"));
    expect(screen.getByText("命名推断")).toBeInTheDocument();
  });

  it("提供导出按钮，且 buildErExportSvg 生成不依赖 CSS 变量的自包含 SVG", async () => {
    render(<ErView />);
    await screen.findByTestId("er-entity-orders");
    expect(screen.getByRole("button", { name: "导出 ER 图" })).toBeEnabled();

    const lightSvg = buildErExportSvg(
      {
        nodes: [
          {
            id: "users",
            name: "users",
            comment: null,
            x: 40,
            y: 40,
            width: 220,
            height: 80,
            columns: [
              {
                name: "id",
                dataType: "bigint",
                nullable: false,
                comment: null,
                primary: true,
                foreign: false,
                unique: false,
                indexed: false,
              },
            ],
          },
          {
            id: "posts",
            name: "posts",
            comment: null,
            x: 340,
            y: 40,
            width: 220,
            height: 80,
            columns: [
              {
                name: "user_id",
                dataType: "bigint",
                nullable: false,
                comment: null,
                primary: false,
                foreign: false,
                unique: false,
                indexed: false,
              },
            ],
          },
        ],
        edges: [
          {
            id: "inferred:posts.user_id->users.id",
            from: "posts",
            to: "users",
            label: "推断",
            fromColumns: ["user_id"],
            toColumns: ["id"],
            inferred: true,
          },
        ],
        width: 640,
        height: 240,
      },
      { dark: false },
    );

    expect(lightSvg).toContain("<svg");
    expect(lightSvg).toContain("users");
    expect(lightSvg).toContain("stroke-dasharray=\"5 4\"");
    expect(lightSvg).not.toContain("var(--");

    const darkSvg = buildErExportSvg(
      { nodes: [], edges: [], width: 400, height: 200 },
      { dark: true },
    );
    expect(darkSvg).toContain("#161618");
    expect(darkSvg).not.toContain("var(--");

    // 回归：等长中文表名（用户 / 订单）或特殊符号表名生成的 clipPath id 必须唯一
    const cjkSvg = buildErExportSvg({
      nodes: [
        {
          id: "用户",
          name: "用户",
          comment: null,
          x: 20,
          y: 20,
          width: 200,
          height: 80,
          columns: [],
        },
        {
          id: "订单",
          name: "订单",
          comment: null,
          x: 260,
          y: 20,
          width: 200,
          height: 120,
          columns: [],
        },
      ],
      edges: [],
      width: 520,
      height: 200,
    });
    const clipIds = [...cjkSvg.matchAll(/clipPath id="([^"]+)"/g)].map((m) => m[1]);
    expect(clipIds).toEqual(["er-clip-0", "er-clip-1"]);
  });
});
