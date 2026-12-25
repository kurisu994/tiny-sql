import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { AiInlineBar } from "@/components/ai-inline-bar";
import { SettingsAiTab } from "@/components/settings-ai-tab";
import {
  buildAiTableSchemas,
  formatAiContextPreview,
  summarizeExplainNodes,
} from "@/lib/ai-context";
import type { ColumnMeta, ConstraintMeta, TableMeta } from "@/lib/tauri-api";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

const tables: TableMeta[] = [
  { name: "users", tableType: "BASE TABLE", rows: 1200, comment: "用户" },
  { name: "orders", tableType: "BASE TABLE", rows: 5400, comment: "订单" },
  { name: "audit_logs", tableType: "BASE TABLE", rows: 9000, comment: null },
];

const columnsByTable: Record<string, ColumnMeta[]> = {
  users: [
    {
      name: "id",
      dataType: "bigint",
      nullable: false,
      columnKey: "PRI",
      defaultValue: null,
      comment: null,
    },
    {
      name: "email",
      dataType: "varchar(255)",
      nullable: false,
      columnKey: "UNI",
      defaultValue: null,
      comment: null,
    },
  ],
  orders: [
    {
      name: "order_id",
      dataType: "uuid",
      nullable: false,
      columnKey: "",
      defaultValue: null,
      comment: null,
    },
    {
      name: "user_id",
      dataType: "bigint",
      nullable: false,
      columnKey: "MUL",
      defaultValue: null,
      comment: null,
    },
  ],
};

const constraintsByTable: Record<string, ConstraintMeta[]> = {
  orders: [
    {
      name: "orders_pkey",
      constraintType: "PRIMARY KEY",
      columns: ["order_id"],
      reference: null,
    },
    {
      name: "fk_orders_user",
      constraintType: "FOREIGN KEY",
      columns: ["user_id"],
      reference: "public.users(id)",
    },
  ],
};

describe("buildAiTableSchemas", () => {
  it("仅从已缓存列与外键元数据构表，且不包含行数据", () => {
    const schemas = buildAiTableSchemas({
      tables,
      columnsByTable,
      constraintsByTable,
      selectedTable: "orders",
      currentSql: "SELECT * FROM orders JOIN users ON users.id = orders.user_id",
    });

    // audit_logs 没有缓存列定义，不构造空表
    expect(schemas.map((s) => s.tableName)).toEqual(["orders", "users"]);

    expect(schemas[0]).toEqual({
      tableName: "orders",
      columns: [
        {
          name: "order_id",
          dataType: "uuid",
          nullable: false,
          isPrimaryKey: true,
        },
        {
          name: "user_id",
          dataType: "bigint",
          nullable: false,
          isPrimaryKey: false,
        },
      ],
      foreignKeys: ["fk_orders_user: (user_id) -> public.users(id)"],
    });

    expect(schemas[1]?.columns[0]?.isPrimaryKey).toBe(true);
  });

  it("剥离 ColumnMeta.defaultValue / comment 与任何运行时附加行数据属性，绝不泄露进上下文或预览", () => {
    const poisonedTable = Object.assign(
      {
        name: "secrets_tbl",
        tableType: "BASE TABLE",
        rows: 987654,
        comment: "TABLE_SECRET_COMMENT",
      },
      {
        rowsData: [["CELL_SECRET_1", "CELL_SECRET_2"]],
        sampleRows: [{ token: "TOP_SECRET_ROW_VALUE" }],
      },
    );
    const poisonedColumn = Object.assign(
      {
        name: "api_token",
        dataType: "varchar(64)",
        nullable: false,
        columnKey: "",
        defaultValue: "DEFAULT_SECRET_LITERAL",
        comment: "COLUMN_SECRET_COMMENT",
      },
      {
        rows: [["ATTACHED_ROW_DATA"]],
        sampleValue: "LEAKED_SAMPLE",
      },
    );

    const schemas = buildAiTableSchemas({
      tables: [poisonedTable],
      columnsByTable: { secrets_tbl: [poisonedColumn] },
      constraintsByTable: {},
      selectedTable: "secrets_tbl",
    });

    const schemaJson = JSON.stringify(schemas);
    const preview = formatAiContextPreview({
      mode: "generate",
      driver: "mysql",
      prompt: "查询结构",
      currentSql: "SELECT api_token FROM secrets_tbl",
      tables: schemas,
    });

    for (const forbidden of [
      "DEFAULT_SECRET_LITERAL",
      "COLUMN_SECRET_COMMENT",
      "TABLE_SECRET_COMMENT",
      "987654",
      "CELL_SECRET_1",
      "TOP_SECRET_ROW_VALUE",
      "ATTACHED_ROW_DATA",
      "LEAKED_SAMPLE",
    ]) {
      expect(schemaJson).not.toContain(forbidden);
      expect(preview).not.toContain(forbidden);
    }
    expect(schemas).toEqual([
      {
        tableName: "secrets_tbl",
        columns: [
          {
            name: "api_token",
            dataType: "varchar(64)",
            nullable: false,
            isPrimaryKey: false,
          },
        ],
        foreignKeys: [],
      },
    ]);
  });

  it("优先纳入选中表与 SQL 引用表并受 maxTables 限制", () => {
    const schemas = buildAiTableSchemas({
      tables,
      columnsByTable,
      constraintsByTable,
      selectedTable: null,
      currentSql: "SELECT * FROM users",
      maxTables: 1,
    });
    expect(schemas).toHaveLength(1);
    expect(schemas[0]?.tableName).toBe("users");
  });
});

describe("summarizeExplainNodes", () => {
  it("递归格式化 EXPLAIN 树与只读提示", () => {
    const text = summarizeExplainNodes([
      {
        label: "Nested Loop · rows=100",
        children: [
          {
            label: "Seq Scan · orders · rows=5400",
            hint: "顺序扫描",
            children: [],
          },
        ],
      },
    ]);
    expect(text).toContain("- Nested Loop · rows=100");
    expect(text).toContain("  - Seq Scan · orders · rows=5400 [顺序扫描]");
  });
});

describe("formatAiContextPreview", () => {
  it("生成包含隐私声明、DDL 摘要、报错与计划的可读预览", () => {
    const schemas = buildAiTableSchemas({
      tables,
      columnsByTable,
      constraintsByTable,
      selectedTable: "orders",
    });

    const diagnosePreview = formatAiContextPreview({
      mode: "diagnose",
      driver: "postgresql",
      prompt: "修复字段名错误",
      currentSql: "SELECT uid FROM orders",
      errorMessage: 'column "uid" does not exist',
      tables: schemas,
    });
    expect(diagnosePreview).toContain("报错诊断修复");
    expect(diagnosePreview).toContain("不包含任何业务表行数据");
    expect(diagnosePreview).toContain('column "uid" does not exist');
    expect(diagnosePreview).toContain("TABLE orders (");
    expect(diagnosePreview).toContain("fk_orders_user: (user_id) -> public.users(id)");

    const optimizePreview = formatAiContextPreview({
      mode: "optimize",
      driver: "mysql",
      prompt: "",
      currentSql: "SELECT * FROM orders WHERE user_id = 1",
      explainSummary: "- orders · type=ALL · rows=5400 [全表扫描]",
      tables: [],
    });
    expect(optimizePreview).toContain("EXPLAIN 索引优化建议");
    expect(optimizePreview).toContain("type=ALL");
    expect(optimizePreview).toContain("当前无已缓存表结构");
  });
});

describe("BYOK AI UI 安全边界与预览流程", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockReset();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  });

  it("aiEnabled 默认为 false 时 AiInlineBar 不渲染", () => {
    render(
      createElement(AiInlineBar, {
        open: true,
        mode: "generate",
        driver: "mysql",
        currentSql: "SELECT 1",
        errorMessage: null,
        explainSummary: null,
        tables: [],
        onModeChange: vi.fn(),
        onApplySql: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(screen.queryByTestId("ai-inline-bar")).toBeNull();
  });

  it("三种模式均先展示发送上下文预览再请求，且返回 SQL 仅填入不执行", async () => {
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      aiEnabled: true,
      aiProvider: "ollama",
      aiBaseUrl: "http://127.0.0.1:11434",
      aiModel: "qwen2.5-coder:7b",
    });

    vi.mocked(invoke).mockResolvedValue({
      sql: "SELECT u.id FROM users u JOIN orders o ON o.user_id = u.id;",
      explanation: "已按外键关联生成查询。",
    });

    const onApplySql = vi.fn();
    const schemas = buildAiTableSchemas({
      tables,
      columnsByTable,
      constraintsByTable,
      selectedTable: "orders",
    });

    render(
      createElement(AiInlineBar, {
        open: true,
        mode: "diagnose",
        driver: "postgresql",
        currentSql: "SELECT uid FROM orders",
        errorMessage: 'column "uid" does not exist',
        explainSummary: "- Seq Scan · orders",
        tables: schemas,
        onModeChange: vi.fn(),
        onApplySql,
        onClose: vi.fn(),
      }),
    );

    // 未点预览前不直接发送请求
    expect(screen.queryByTestId("ai-context-preview")).toBeNull();
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "预览发送上下文" }));
    const preview = screen.getByTestId("ai-context-preview");
    expect(preview).toHaveTextContent("发送上下文预览");
    expect(preview).toHaveTextContent("不包含任何业务表行数据");
    expect(preview).toHaveTextContent('column "uid" does not exist');
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认发送" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledTimes(1);
    });
    expect(invoke).toHaveBeenCalledWith("ai_assist", {
      input: expect.objectContaining({
        enabled: true,
        mode: "diagnose",
        tables: schemas,
      }),
    });

    // 返回 SQL 仅预览，需手动点击「填入编辑器」且不触发执行
    expect(onApplySql).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "填入编辑器" }));
    expect(onApplySql).toHaveBeenCalledWith(
      "SELECT u.id FROM users u JOIN orders o ON o.user_id = u.id;",
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("SettingsAiTab 保存 API Key 走 ai_set_api_key 且不写入 localStorage", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ai_get_key_status") return Promise.resolve(false);
      if (cmd === "ai_set_api_key") return Promise.resolve(undefined);
      return Promise.resolve(null);
    });

    render(createElement(SettingsAiTab));

    const keyInput = screen.getByLabelText("AI API Key");
    fireEvent.change(keyInput, { target: { value: "sk-secret-12345" } });
    fireEvent.click(screen.getByRole("button", { name: "保存密钥" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("ai_set_api_key", {
        apiKey: "sk-secret-12345",
      });
    });

    const storedRaw = localStorage.getItem("tiny-sql:settings") ?? "";
    expect(storedRaw).not.toContain("sk-secret-12345");
  });
});
