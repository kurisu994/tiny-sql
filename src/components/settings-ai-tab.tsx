"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRoundIcon, SparklesIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { aiApi, translateAiError } from "@/lib/api/ai";
import { isTauriRuntime } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import {
  useSettingsStore,
  type AiProvider,
} from "@/stores/settings-store";

const selectClass = cn(
  "rounded border border-neutral-300 bg-white px-2 py-1 text-sm",
  "dark:border-neutral-700 dark:bg-neutral-900",
);

const inputClass = cn(
  "w-full rounded border border-neutral-300 bg-white px-2.5 py-1 text-sm",
  "dark:border-neutral-700 dark:bg-neutral-900",
);

/**
 * 设置弹窗「AI 助手」标签页（FR-265）：
 * - 总开关默认关闭（aiEnabled = false）
 * - 非敏感配置（provider / baseUrl / model）存 localStorage
 * - API Key 仅通过 `ai_set_api_key` 加密落盘到 `secrets.enc`，绝不写入 localStorage
 */
export function SettingsAiTab() {
  const { aiEnabled, aiProvider, aiBaseUrl, aiModel, update } =
    useSettingsStore();
  const [hasKey, setHasKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);

  const loadKeyStatus = useCallback(async () => {
    if (!isTauriRuntime()) {
      setHasKey(false);
      return;
    }
    setLoadingKey(true);
    try {
      const configured = await aiApi.getKeyStatus();
      setHasKey(configured);
    } catch {
      setHasKey(false);
    } finally {
      setLoadingKey(false);
    }
  }, []);

  useEffect(() => {
    void loadKeyStatus();
  }, [loadKeyStatus]);

  function handleProviderChange(nextProvider: AiProvider) {
    const trimmedUrl = aiBaseUrl.trim();
    const patch: Partial<{ aiProvider: AiProvider; aiBaseUrl: string }> = {
      aiProvider: nextProvider,
    };
    if (nextProvider === "ollama" && (!trimmedUrl || trimmedUrl === "https://api.openai.com/v1")) {
      patch.aiBaseUrl = "http://127.0.0.1:11434";
    } else if (nextProvider === "openai_compatible" && trimmedUrl === "http://127.0.0.1:11434") {
      patch.aiBaseUrl = "https://api.openai.com/v1";
    }
    update(patch);
  }

  async function saveApiKey() {
    const value = apiKeyDraft.trim();
    if (!value) {
      setKeyError("请输入有效的 API Key；如需删除请点「清除密钥」");
      return;
    }
    setSavingKey(true);
    setKeyError(null);
    setKeyStatusMsg(null);
    try {
      await aiApi.setApiKey(value);
      setApiKeyDraft("");
      setHasKey(true);
      setKeyStatusMsg("API Key 已加密保存至 secrets.enc");
    } catch (e) {
      setKeyError(translateAiError(e));
    } finally {
      setSavingKey(false);
    }
  }

  async function clearApiKey() {
    setSavingKey(true);
    setKeyError(null);
    setKeyStatusMsg(null);
    try {
      await aiApi.setApiKey("");
      setApiKeyDraft("");
      setHasKey(false);
      setKeyStatusMsg("已清除已保存的 API Key");
    } catch (e) {
      setKeyError(translateAiError(e));
    } finally {
      setSavingKey(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 py-1">
      <div className="flex items-start justify-between gap-6 border-b border-neutral-100 py-2 dark:border-neutral-800">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <SparklesIcon className="size-4 text-blue-600 dark:text-blue-400" />
            启用 BYOK AI 副驾驶
          </div>
          <p className="mt-0.5 text-xs text-neutral-500">
            默认完全关闭。仅发送表结构 DDL 摘要与 SQL，绝不读取或发送业务表行数据；发送前可预览上下文，返回 SQL 不自动执行。
          </p>
        </div>
        <div className="shrink-0 pt-0.5">
          <input
            type="checkbox"
            role="switch"
            aria-label="启用 BYOK AI 副驾驶"
            checked={aiEnabled}
            onChange={(e) => update({ aiEnabled: e.target.checked })}
            className="size-4 accent-blue-600"
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-6 border-b border-neutral-100 py-2 dark:border-neutral-800">
        <div className="min-w-0">
          <div className="text-sm font-medium">服务商</div>
          <p className="mt-0.5 text-xs text-neutral-500">
            支持任意 OpenAI 兼容接口或本地 Ollama（Ollama 可免填 API Key）。
          </p>
        </div>
        <select
          aria-label="AI 服务商"
          className={selectClass}
          value={aiProvider}
          onChange={(e) => handleProviderChange(e.target.value as AiProvider)}
        >
          <option value="openai_compatible">OpenAI 兼容接口</option>
          <option value="ollama">本地 Ollama</option>
        </select>
      </div>

      <div className="grid grid-cols-1 gap-3 border-b border-neutral-100 py-2 sm:grid-cols-2 dark:border-neutral-800">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
            接口 Base URL
          </span>
          <input
            type="text"
            inputMode="url"
            spellCheck={false}
            aria-label="AI Base URL"
            placeholder={
              aiProvider === "ollama"
                ? "http://127.0.0.1:11434"
                : "https://api.openai.com/v1"
            }
            value={aiBaseUrl}
            onChange={(e) => update({ aiBaseUrl: e.target.value })}
            className={inputClass}
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
            模型名称
          </span>
          <input
            type="text"
            spellCheck={false}
            aria-label="AI 模型名称"
            placeholder={
              aiProvider === "ollama" ? "qwen2.5-coder:7b" : "gpt-4o-mini"
            }
            value={aiModel}
            onChange={(e) => update({ aiModel: e.target.value })}
            className={inputClass}
          />
        </label>
      </div>

      <div className="py-1">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <KeyRoundIcon className="size-3.5 text-neutral-500" />
            API Key（加密存储于 secrets.enc）
          </span>
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-[11px]",
              hasKey
                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                : "bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400",
            )}
          >
            {loadingKey ? "检测中…" : hasKey ? "已保存密钥" : "未配置"}
          </span>
        </div>
        <p className="mt-0.5 text-xs text-neutral-500">
          密钥绝不写入 localStorage；
          {aiProvider === "ollama"
            ? "本地 Ollama 默认无需密钥。"
            : "使用 OpenAI 兼容接口前请先保存密钥。"}
        </p>

        <div className="mt-2 flex items-center gap-2">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label="AI API Key"
            placeholder={hasKey ? "输入新密钥以替换（已加密保存）" : "sk-..."}
            value={apiKeyDraft}
            onChange={(e) => {
              setApiKeyDraft(e.target.value);
              if (keyError) setKeyError(null);
            }}
            className={cn(inputClass, "flex-1")}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={savingKey || !isTauriRuntime()}
            onClick={() => void saveApiKey()}
          >
            {savingKey ? "保存中…" : "保存密钥"}
          </Button>
          {hasKey && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={savingKey || !isTauriRuntime()}
              onClick={() => void clearApiKey()}
            >
              <Trash2Icon />
              清除密钥
            </Button>
          )}
        </div>
        {keyError && (
          <p className="mt-1 text-xs text-destructive">{keyError}</p>
        )}
        {keyStatusMsg && (
          <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
            {keyStatusMsg}
          </p>
        )}
      </div>
    </div>
  );
}
