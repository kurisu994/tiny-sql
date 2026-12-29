import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { dbApi, translateError, workbenchDraftsApi } from "@/lib/tauri-api";

const mockInvoke = vi.mocked(invoke);

beforeEach(() => {
  mockInvoke.mockReset();
});

describe("translateError", () => {
  it("已知 i18n key 翻译成中文", () => {
    expect(translateError("error.driver.connect_failed")).toBe("数据库连接失败");
    expect(translateError("error.ssh.auth_failed")).toBe("SSH 认证失败");
    expect(translateError("error.driver.invalid_identifier")).toBe(
      "数据库名称或字符集配置不合法",
    );
  });

  it("未知 key 原样返回", () => {
    expect(translateError("some.unknown.key")).toBe("some.unknown.key");
  });

  it("非字符串错误转字符串", () => {
    expect(translateError(new Error("boom"))).toContain("boom");
  });

  it("结构化查询错误只翻译稳定 key 与安全行号", () => {
    expect(
      translateError({ key: "error.driver.query_failed", line: 7 }),
    ).toBe("SQL 执行失败（第 7 行）");
  });

  it("忽略结构化错误中的非法行号", () => {
    expect(
      translateError({ key: "error.driver.query_failed", line: "secret" }),
    ).toBe("SQL 执行失败");
  });

  it("结构化 SQL 错误携带脱敏 detail 时正确拼接，空白或非字符串 detail 自动忽略", () => {
    expect(
      translateError({
        key: "error.driver.query_failed",
        line: 3,
        detail: "Unknown column 'foo' in 'field list'",
      }),
    ).toBe("SQL 执行失败（第 3 行）：Unknown column 'foo' in 'field list'");
    expect(
      translateError({
        key: "error.driver.edit_apply_failed",
        editIndex: 1,
        detail: "UNIQUE constraint failed: users.email",
      }),
    ).toBe(
      "编辑提交失败，已整体回滚，未应用任何修改（第 2 条变更）：UNIQUE constraint failed: users.email",
    );
    expect(
      translateError({
        key: "error.driver.query_failed",
        detail: "   ",
      }),
    ).toBe("SQL 执行失败");
  });

  it("dbApi.importDump 可选透传 queryId", async () => {
    mockInvoke.mockResolvedValue({
      executed: 1,
      failedAt: null,
      failedPreview: null,
    });
    await dbApi.importDump("c1", "app", null, "/tmp/demo.sql", "q-imp-1");
    expect(mockInvoke).toHaveBeenCalledWith("db_import_dump", {
      id: "c1",
      input: {
        database: "app",
        schema: null,
        path: "/tmp/demo.sql",
        queryId: "q-imp-1",
      },
    });
  });

  it("翻译 BYOK AI 相关错误 key", () => {
    expect(translateError("error.ai.disabled")).toBe(
      "AI 副驾驶默认关闭，请在设置中启用",
    );
    expect(translateError("error.ai.invalid_config")).toBe(
      "AI 接口地址或模型配置不合法",
    );
    expect(translateError("error.ai.missing_key")).toBe(
      "未配置 API Key，请在设置中填写",
    );
    expect(translateError({ key: "error.ai.request_failed" })).toBe(
      "AI 服务请求失败，请检查地址、密钥或本地服务状态",
    );
  });

  it("翻译 SSH 交互式认证取消与查询超时错误 key", () => {
    expect(translateError("error.ssh.auth_cancelled")).toBe(
      "SSH 交互式认证已取消",
    );
    expect(translateError({ key: "error.driver.query_timeout" })).toBe(
      "SQL 查询执行超时，已自动取消",
    );
  });

  it("封装 workbenchDraftsApi / getViewDefinition / listTriggers 与 rawWhere IPC 参数", async () => {
    mockInvoke.mockResolvedValue(null);
    await workbenchDraftsApi.load("c1");
    expect(mockInvoke).toHaveBeenCalledWith("workbench_drafts_load", {
      connectionId: "c1",
    });

    await workbenchDraftsApi.save({
      connectionId: "c1",
      activeTabId: "t1",
      tabs: [{ id: "t1", title: "日报", sqlText: "SELECT 1", filePath: null }],
    });
    expect(mockInvoke).toHaveBeenCalledWith("workbench_drafts_save", {
      input: {
        connectionId: "c1",
        activeTabId: "t1",
        tabs: [
          { id: "t1", title: "日报", sqlText: "SELECT 1", filePath: null },
        ],
      },
    });

    await workbenchDraftsApi.clear("c1");
    expect(mockInvoke).toHaveBeenCalledWith("workbench_drafts_clear", {
      connectionId: "c1",
    });

    await dbApi.getViewDefinition("c1", "app", null, "v_users");
    expect(mockInvoke).toHaveBeenCalledWith("db_get_view_definition", {
      id: "c1",
      database: "app",
      schema: null,
      view: "v_users",
    });

    await dbApi.listTriggers("c1", "app", "public", "users");
    expect(mockInvoke).toHaveBeenCalledWith("db_list_triggers", {
      id: "c1",
      database: "app",
      schema: "public",
      table: "users",
    });

    await dbApi.browseTable({
      id: "c1",
      database: "app",
      schema: null,
      table: "users",
      filters: [{ column: "id", op: "in", value: "1,2" }],
      rawWhere: "  status = 'active'  ",
      order: null,
      limit: 100,
      offset: 0,
    });
    expect(mockInvoke).toHaveBeenCalledWith("db_browse_table", {
      id: "c1",
      input: {
        database: "app",
        schema: null,
        table: "users",
        filters: [{ column: "id", op: "in", value: "1,2" }],
        rawWhere: "status = 'active'",
        order: null,
        limit: 100,
        offset: 0,
      },
    });
  });
});
