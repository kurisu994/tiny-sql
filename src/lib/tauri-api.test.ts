import { describe, expect, it } from "vitest";

import { translateError } from "@/lib/tauri-api";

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
});
