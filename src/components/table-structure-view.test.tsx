import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { TableStructureView } from "@/components/table-structure-view";
import type { StoredConnection } from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

const mockInvoke = vi.mocked(invoke);

const pgConnection: StoredConnection = {
  id: "c1",
  name: "pg",
  driver: "postgresql",
  host: "127.0.0.1",
  port: 5432,
  user: "postgres",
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

beforeEach(() => {
  mockInvoke.mockReset();
  useSessionStore.setState({ activeConnection: pgConnection });
});

describe("TableStructureView", () => {
  it("VIEW 视图对象调用 db_get_view_definition，展示「视图定义 DDL」且不显示 PG 重建提示", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "db_list_columns") {
        return Promise.resolve([
          {
            name: "id",
            dataType: "integer",
            nullable: false,
            columnKey: "",
            defaultValue: null,
            comment: null,
          },
        ]);
      }
      if (cmd === "db_list_indexes" || cmd === "db_list_constraints" || cmd === "db_list_triggers") {
        return Promise.resolve([]);
      }
      if (cmd === "db_get_view_definition") {
        return Promise.resolve(
          'CREATE OR REPLACE VIEW "public"."v_users" AS\n SELECT id FROM users;',
        );
      }
      return Promise.resolve(undefined);
    });

    render(
      <TableStructureView
        connectionId="c1"
        driver="postgresql"
        database="app"
        schema="public"
        table="v_users"
        tableType="VIEW"
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("视图定义 DDL")).toBeInTheDocument(),
    );
    expect(mockInvoke).toHaveBeenCalledWith("db_get_view_definition", {
      id: "c1",
      database: "app",
      schema: "public",
      view: "v_users",
    });
    expect(
      screen.getByText(/CREATE OR REPLACE VIEW "public"\."v_users" AS/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/PostgreSQL DDL 由元数据重建/),
    ).not.toBeInTheDocument();
  });

  it("普通表加载 db_list_triggers 并渲染触发器卡片", async () => {
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "db_list_columns") {
        return Promise.resolve([
          {
            name: "id",
            dataType: "integer",
            nullable: false,
            columnKey: "PRI",
            defaultValue: null,
            comment: null,
          },
        ]);
      }
      if (cmd === "db_list_indexes" || cmd === "db_list_constraints") {
        return Promise.resolve([]);
      }
      if (cmd === "db_list_triggers") {
        return Promise.resolve([
          {
            name: "trg_audit_users",
            timing: "AFTER",
            event: "INSERT / UPDATE",
            statement: "CREATE TRIGGER trg_audit_users AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION audit_fn()",
          },
        ]);
      }
      return Promise.resolve(undefined);
    });

    render(
      <TableStructureView
        connectionId="c1"
        driver="postgresql"
        database="app"
        schema="public"
        table="users"
        tableType="BASE TABLE"
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("trg_audit_users")).toBeInTheDocument(),
    );
    expect(screen.getByText("AFTER")).toBeInTheDocument();
    expect(screen.getByText("INSERT / UPDATE")).toBeInTheDocument();
    expect(
      screen.getByText(/CREATE TRIGGER trg_audit_users AFTER INSERT ON users/),
    ).toBeInTheDocument();
  });
});
