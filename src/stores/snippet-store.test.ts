import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { useSnippetStore } from "@/stores/snippet-store";

describe("useSnippetStore", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    useSnippetStore.getState().reset();
  });

  it("load 拉取收藏列表并置位 initialized", async () => {
    vi.mocked(invoke).mockResolvedValue([
      {
        id: "s1",
        title: "探活",
        sql: "SELECT 1",
        connectionId: null,
        description: "",
        updatedAt: "2026-12-25T09:00:00Z",
      },
    ]);

    await useSnippetStore.getState().load();

    expect(invoke).toHaveBeenCalledWith("snippet_list");
    expect(useSnippetStore.getState().initialized).toBe(true);
    expect(useSnippetStore.getState().snippets).toHaveLength(1);
    expect(useSnippetStore.getState().error).toBeNull();
  });

  it("upsert 与 remove 同步更新 store 列表", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      id: "s2",
      title: "查订单",
      sql: "SELECT * FROM orders WHERE id = :id",
      connectionId: "c1",
      description: "按主键查",
      updatedAt: "2026-12-25T10:00:00Z",
    });

    const created = await useSnippetStore.getState().upsert({
      title: "查订单",
      sql: "SELECT * FROM orders WHERE id = :id",
      connectionId: "c1",
      description: "按主键查",
    });

    expect(created?.id).toBe("s2");
    expect(useSnippetStore.getState().snippets.map((s) => s.id)).toEqual(["s2"]);

    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await useSnippetStore.getState().remove("s2");
    expect(invoke).toHaveBeenCalledWith("snippet_delete", { id: "s2" });
    expect(useSnippetStore.getState().snippets).toEqual([]);
  });

  it("后端返回错误 key 时翻译并保存 error，不抛未捕获异常", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("error.snippet.empty_title");
    const saved = await useSnippetStore.getState().upsert({
      title: "",
      sql: "SELECT 1",
    });
    expect(saved).toBeNull();
    expect(useSnippetStore.getState().error).toBe("SQL 收藏标题不能为空");
  });
});
