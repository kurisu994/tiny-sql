import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { SettingsAiTab } from "@/components/settings-ai-tab";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

describe("SettingsAiTab 连通性测试与模型拉取", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockReset();
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      aiEnabled: false,
      aiProvider: "openai_compatible",
      aiBaseUrl: "https://api.openai.com/v1",
      aiModel: "gpt-4o-mini",
    });
  });

  it("保留既有控件语义，点击拉取模型后可选择可用模型并同步更新配置", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ai_get_key_status") return Promise.resolve(true);
      if (cmd === "ai_list_models") {
        return Promise.resolve(["gpt-4o", "gpt-4o-mini"]);
      }
      return Promise.resolve(null);
    });

    render(<SettingsAiTab />);

    expect(screen.getByLabelText("启用 BYOK AI 副驾驶")).toBeInTheDocument();
    expect(screen.getByLabelText("AI 服务商")).toBeInTheDocument();
    expect(screen.getByLabelText("AI Base URL")).toBeInTheDocument();
    expect(screen.getByLabelText("AI 模型名称")).toBeInTheDocument();
    expect(screen.getByLabelText("AI API Key")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存密钥" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "拉取模型" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ai_list_models", {
        input: {
          provider: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          apiKey: null,
        },
      }),
    );

    expect(await screen.findByText("已拉取 2 个可用模型")).toBeInTheDocument();
    const modelPicker = screen.getByLabelText("可选模型列表");
    fireEvent.change(modelPicker, { target: { value: "gpt-4o" } });
    expect(useSettingsStore.getState().aiModel).toBe("gpt-4o");
  });

  it("测试连通性支持使用未保存的临时 API Key 并展示延迟与模型匹配状态", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ai_get_key_status") return Promise.resolve(false);
      if (cmd === "ai_test_connection") {
        return Promise.resolve({
          ok: true,
          latencyMs: 38,
          models: ["gpt-4o-mini", "gpt-4.1"],
          modelMatched: true,
        });
      }
      return Promise.resolve(null);
    });

    render(<SettingsAiTab />);

    fireEvent.change(screen.getByLabelText("AI API Key"), {
      target: { value: "sk-temp-probe" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连通性" }));

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ai_test_connection", {
        input: {
          provider: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          apiKey: "sk-temp-probe",
        },
      }),
    );

    expect(
      await screen.findByText(/连通成功 · 耗时 38 ms · 发现 2 个模型/),
    ).toBeInTheDocument();
    expect(screen.getByText("模型可用")).toBeInTheDocument();

    // 临时测试的密钥绝不会写进 localStorage
    expect(localStorage.getItem("tiny-sql:settings") ?? "").not.toContain(
      "sk-temp-probe",
    );
  });

  it("模型不在服务端列表时给出警告徽章，请求失败时展示翻译后的中文错误", async () => {
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ai_get_key_status") return Promise.resolve(true);
      if (cmd === "ai_test_connection") {
        return Promise.resolve({
          ok: true,
          latencyMs: 25,
          models: ["gpt-4o"],
          modelMatched: false,
        });
      }
      if (cmd === "ai_list_models") {
        return Promise.reject({ key: "error.ai.invalid_config" });
      }
      return Promise.resolve(null);
    });

    render(<SettingsAiTab />);

    fireEvent.click(screen.getByRole("button", { name: "测试连通性" }));
    expect(
      await screen.findByText("列表中未找到当前模型"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(
      await screen.findByText("AI 接口地址或模型配置不合法"),
    ).toBeInTheDocument();
  });
});
