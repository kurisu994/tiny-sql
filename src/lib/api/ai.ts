// 隐私优先 BYOK AI 副驾驶（FR-265）前后端 IPC 封装，由 tauri-api.ts 统一 re-export。

import { invoke } from "@tauri-apps/api/core";

import { translateError } from "@/lib/tauri-api";
import type { AiProvider } from "@/stores/settings-store";

/** AI 辅助模式：生成/改写 SQL、报错诊断修复、EXPLAIN 索引优化建议 */
export type AiAssistMode = "generate" | "diagnose" | "optimize";

/** 传给后端的列结构定义（严格不含行数据） */
export interface AiColumnSchema {
  name: string;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
}

/** 传给后端的表结构定义（严格只含元数据与外键） */
export interface AiTableSchema {
  tableName: string;
  columns: AiColumnSchema[];
  foreignKeys: string[];
}

/** AI 辅助请求参数（与后端 AiAssistInput 对齐） */
export interface AiAssistInput {
  enabled: boolean;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  driver: string;
  mode: AiAssistMode;
  prompt: string;
  currentSql: string;
  errorMessage?: string | null;
  explainSummary?: string | null;
  tables: AiTableSchema[];
}

/** AI 辅助返回结果（与后端 AiAssistResult 对齐） */
export interface AiAssistResult {
  sql: string | null;
  explanation: string;
}

/** AI 相关稳定 i18n key 中文映射 */
export const AI_ERROR_ZH: Record<string, string> = {
  "error.ai.disabled": "AI 副驾驶默认关闭，请在设置中启用",
  "error.ai.invalid_config": "AI 接口地址或模型配置不合法",
  "error.ai.missing_key": "未配置 API Key，请在设置中填写",
  "error.ai.request_failed": "AI 服务请求失败，请检查地址、密钥或本地服务状态",
};

/** 翻译 AI 相关错误，优先匹配 AI 专属 key，再回落全局 translateError */
export function translateAiError(error: unknown): string {
  const key =
    typeof error === "string"
      ? error
      : typeof error === "object" &&
          error !== null &&
          "key" in error &&
          typeof Reflect.get(error, "key") === "string"
        ? (Reflect.get(error, "key") as string)
        : null;
  if (key && key in AI_ERROR_ZH) {
    return AI_ERROR_ZH[key];
  }
  return translateError(error);
}

/** BYOK AI 副驾驶 Tauri command 封装 */
export const aiApi = {
  /** 查询 secrets.enc 中是否已保存 API Key（不返回明文） */
  getKeyStatus: () => invoke<boolean>("ai_get_key_status"),
  /** 保存或清空（传入空串）API Key 到加密存储 secrets.enc */
  setApiKey: (apiKey: string) => invoke<void>("ai_set_api_key", { apiKey }),
  /** 发起 AI SQL 辅助请求（仅传递结构元数据与 SQL） */
  assist: (input: AiAssistInput) =>
    invoke<AiAssistResult>("ai_assist", {
      input: {
        enabled: input.enabled,
        provider: input.provider,
        baseUrl: input.baseUrl,
        model: input.model,
        driver: input.driver,
        mode: input.mode,
        prompt: input.prompt,
        currentSql: input.currentSql,
        errorMessage: input.errorMessage ?? null,
        explainSummary: input.explainSummary ?? null,
        tables: input.tables,
      },
    }),
};
