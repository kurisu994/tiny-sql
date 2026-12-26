import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import { AiInlineBar } from "@/components/ai-inline-bar";
import { SnippetParamDialog } from "@/components/snippet-param-dialog";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  localStorage.clear();
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    aiEnabled: true,
    aiProvider: "ollama",
    aiBaseUrl: "http://127.0.0.1:11434",
    aiModel: "qwen2.5-coder:7b",
  });
});

describe("Step 5 回归测试（AI 请求在途改 SQL & 参数字典原型安全）", () => {
  it("AiInlineBar 在请求在途时修改 currentSql 会复位 loading 并允许重新预览发送", async () => {
    const pending: { resolve: ((value: unknown) => void) | null } = {
      resolve: null,
    };
    vi.mocked(invoke).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.resolve = resolve;
        }),
    );

    const { rerender } = render(
      <AiInlineBar
        open={true}
        mode="diagnose"
        driver="mysql"
        currentSql="SELECT * FROM users"
        errorMessage="syntax error"
        explainSummary={null}
        tables={[]}
        onModeChange={vi.fn()}
        onApplySql={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览发送上下文" }));
    fireEvent.click(screen.getByRole("button", { name: "确认发送" }));
    expect(screen.getByRole("button", { name: "请求中…" })).toBeDisabled();

    // 在请求返回前用户编辑了 SQL：必须立刻取消 loading 并收起旧预览
    rerender(
      <AiInlineBar
        open={true}
        mode="diagnose"
        driver="mysql"
        currentSql="SELECT id FROM users"
        errorMessage="syntax error"
        explainSummary={null}
        tables={[]}
        onModeChange={vi.fn()}
        onApplySql={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const previewBtn = screen.getByRole("button", { name: "预览发送上下文" });
    expect(previewBtn).not.toBeDisabled();

    // 即使旧请求随后完成，也必须被代次守卫丢弃，且按钮依然可用
    pending.resolve?.({ sql: "SELECT stale;", explanation: "stale" });
    await waitFor(() =>
      expect(screen.queryByTestId("ai-result-card")).not.toBeInTheDocument(),
    );
    fireEvent.click(previewBtn);
    expect(screen.getByRole("button", { name: "确认发送" })).not.toBeDisabled();
  });

  it("SnippetParamDialog 支持 :constructor / :toString 等 Object.prototype 同名参数而不崩溃", () => {
    render(
      <SnippetParamDialog
        snippet={{
          id: "s-proto",
          title: "原型键安全测试",
          sql: "SELECT * FROM items WHERE kind = :constructor AND label = :toString",
          description: "",
          connectionId: null,
          updatedAt: "2026-12-26T00:00:00Z",
        }}
        params={["constructor", "toString"]}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(":constructor")).toBeInTheDocument();
    expect(screen.getByText(":toString")).toBeInTheDocument();
    expect(screen.getByText(/尚有 2 项未填/)).toBeInTheDocument();

    const inputs = screen.getAllByRole("textbox");
    fireEvent.change(inputs[0], { target: { value: "'a'" } });
    fireEvent.change(inputs[1], { target: { value: "'b'" } });

    expect(
      screen.getByText("SELECT * FROM items WHERE kind = 'a' AND label = 'b'"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/未填/)).not.toBeInTheDocument();
  });
});
