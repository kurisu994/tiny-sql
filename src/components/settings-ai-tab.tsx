"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  Loader2Icon,
  PlugZapIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  aiApi,
  translateAiError,
  type AiConnectionTestResult,
} from "@/lib/api/ai";
import { isTauriRuntime } from "@/lib/tauri-api";
import { useSettingsStore, type AiProvider } from "@/stores/settings-store";

/**
 * 设置中心「AI 助手」页（FR-265 / §6.4）：
 * - 总开关默认关闭（aiEnabled = false）；
 * - 非敏感配置（provider / baseUrl / model）存 localStorage；
 * - API Key 仅通过 `ai_set_api_key` 加密落盘到 `secrets.enc`，绝不写入 localStorage；
 * - 保留 `aria-label="AI API Key"` 与 `保存密钥` 按钮文案，兼容既有单测契约。
 */
export function SettingsAiTab() {
  const { aiEnabled, aiProvider, aiBaseUrl, aiModel, update } =
    useSettingsStore();
  const [hasKey, setHasKey] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [probeResult, setProbeResult] = useState<AiConnectionTestResult | null>(
    null,
  );
  const [probeMsg, setProbeMsg] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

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

  function clearProbeState() {
    setProbeResult(null);
    setProbeMsg(null);
    setProbeError(null);
  }

  function handleProviderChange(nextProvider: AiProvider) {
    const trimmedUrl = aiBaseUrl.trim();
    const patch: Partial<{ aiProvider: AiProvider; aiBaseUrl: string }> = {
      aiProvider: nextProvider,
    };
    if (
      nextProvider === "ollama" &&
      (!trimmedUrl || trimmedUrl === "https://api.openai.com/v1")
    ) {
      patch.aiBaseUrl = "http://127.0.0.1:11434";
    } else if (
      nextProvider === "openai_compatible" &&
      trimmedUrl === "http://127.0.0.1:11434"
    ) {
      patch.aiBaseUrl = "https://api.openai.com/v1";
    }
    setAvailableModels([]);
    clearProbeState();
    update(patch);
  }

  async function handleListModels() {
    setLoadingModels(true);
    clearProbeState();
    try {
      const models = await aiApi.listModels({
        provider: aiProvider,
        baseUrl: aiBaseUrl,
        model: aiModel,
        apiKey: apiKeyDraft.trim() || null,
      });
      setAvailableModels(models);
      setProbeMsg(
        models.length > 0
          ? `已拉取 ${models.length} 个可用模型`
          : "服务端未返回可用模型",
      );
    } catch (e) {
      setProbeError(translateAiError(e));
    } finally {
      setLoadingModels(false);
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    clearProbeState();
    try {
      const result = await aiApi.testConnection({
        provider: aiProvider,
        baseUrl: aiBaseUrl,
        model: aiModel,
        apiKey: apiKeyDraft.trim() || null,
      });
      setProbeResult(result);
      if (result.models.length > 0) {
        setAvailableModels(result.models);
      }
    } catch (e) {
      setProbeError(translateAiError(e));
    } finally {
      setTestingConn(false);
    }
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
    <div className="flex flex-col gap-4">
      {/* 隐私边界声明 */}
      <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/45 px-3.5 py-2.5 text-xs text-muted-foreground">
        <ShieldCheckIcon
          className="mt-0.5 size-4 shrink-0 text-primary dark:text-[#409CFF]"
          strokeWidth={1.75}
        />
        <p className="leading-relaxed">
          本功能不会自动发送业务表行数据。发送内容仅可能包含当前
          SQL、需求描述、报错信息、执行计划与已缓存表结构摘要；发送前需手动预览确认，返回
          SQL 不会自动执行。
        </p>
      </div>

      {/* 启用与服务商分组卡片 */}
      <div className="divide-y divide-border/75 rounded-xl border border-border bg-card shadow-2xs">
        <div className="flex items-center justify-between gap-5 px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
              <SparklesIcon
                className="size-3.5 text-primary dark:text-[#409CFF]"
                strokeWidth={1.75}
              />
              <span>启用 BYOK AI 副驾驶</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              默认完全关闭；开启后可在 SQL 编辑器按 ⌘I 唤起内联助手。
            </p>
          </div>
          <Switch
            aria-label="启用 BYOK AI 副驾驶"
            checked={aiEnabled}
            onCheckedChange={(checked) => update({ aiEnabled: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-5 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-foreground">服务商</div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              支持任意 OpenAI 兼容接口或本地 Ollama（Ollama 可免填 API Key）。
            </p>
          </div>
          <NativeSelect
            aria-label="AI 服务商"
            sizeVariant="sm"
            wrapperClassName="w-48 shrink-0"
            value={aiProvider}
            onChange={(e) => handleProviderChange(e.target.value as AiProvider)}
          >
            <option value="openai_compatible">OpenAI 兼容接口</option>
            <option value="ollama">本地 Ollama</option>
          </NativeSelect>
        </div>

        <div className="grid grid-cols-1 gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">
              接口 Base URL
            </span>
            <Input
              type="text"
              inputMode="url"
              spellCheck={false}
              sizeVariant="sm"
              aria-label="AI Base URL"
              placeholder={
                aiProvider === "ollama"
                  ? "http://127.0.0.1:11434"
                  : "https://api.openai.com/v1"
              }
              value={aiBaseUrl}
              onChange={(e) => {
                setAvailableModels([]);
                clearProbeState();
                update({ aiBaseUrl: e.target.value });
              }}
              className="font-mono"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-foreground">模型名称</span>
            <Input
              type="text"
              spellCheck={false}
              sizeVariant="sm"
              aria-label="AI 模型名称"
              placeholder={
                aiProvider === "ollama" ? "qwen2.5-coder:7b" : "gpt-4o-mini"
              }
              value={aiModel}
              onChange={(e) => {
                clearProbeState();
                update({ aiModel: e.target.value });
              }}
              className="font-mono"
            />
          </label>
        </div>

        {/* 连通性测试与模型列表拉取 */}
        <div className="space-y-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingModels || testingConn || !isTauriRuntime()}
              onClick={() => void handleListModels()}
            >
              {loadingModels ? (
                <Loader2Icon
                  data-icon="inline-start"
                  className="animate-spin"
                  strokeWidth={1.75}
                />
              ) : (
                <RefreshCwIcon data-icon="inline-start" strokeWidth={1.75} />
              )}
              {loadingModels ? "拉取中…" : "拉取模型"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={testingConn || loadingModels || !isTauriRuntime()}
              onClick={() => void handleTestConnection()}
            >
              {testingConn ? (
                <Loader2Icon
                  data-icon="inline-start"
                  className="animate-spin"
                  strokeWidth={1.75}
                />
              ) : (
                <PlugZapIcon data-icon="inline-start" strokeWidth={1.75} />
              )}
              {testingConn ? "测试中…" : "测试连通性"}
            </Button>

            {availableModels.length > 0 && (
              <NativeSelect
                aria-label="可选模型列表"
                sizeVariant="sm"
                wrapperClassName="min-w-44 flex-1 sm:max-w-60"
                value={
                  availableModels.includes(aiModel.trim()) ? aiModel.trim() : ""
                }
                onChange={(e) => {
                  if (e.target.value) {
                    clearProbeState();
                    update({ aiModel: e.target.value });
                  }
                }}
              >
                <option value="">从列表选择模型（{availableModels.length}）</option>
                {availableModels.map((modelId) => (
                  <option key={modelId} value={modelId}>
                    {modelId}
                  </option>
                ))}
              </NativeSelect>
            )}
          </div>

          {probeError && (
            <p className="flex items-center gap-1.5 text-xs text-danger-foreground">
              <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>{probeError}</span>
            </p>
          )}

          {probeMsg && !probeError && (
            <p className="flex items-center gap-1.5 text-xs text-success-foreground">
              <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>{probeMsg}</span>
            </p>
          )}

          {probeResult && !probeError && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-success-foreground">
                <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
                <span className="tabular-nums">
                  连通成功 · 耗时 {probeResult.latencyMs} ms
                  {probeResult.models.length > 0
                    ? ` · 发现 ${probeResult.models.length} 个模型`
                    : ""}
                </span>
              </span>
              {probeResult.modelMatched === true && (
                <Badge variant="success" size="xs">
                  模型可用
                </Badge>
              )}
              {probeResult.modelMatched === false && (
                <Badge variant="warning" size="xs">
                  列表中未找到当前模型
                </Badge>
              )}
            </div>
          )}
        </div>
      </div>

      {/* API Key 加密存储卡片 */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
            <KeyRoundIcon
              className="size-3.5 text-muted-foreground"
              strokeWidth={1.75}
            />
            API Key（加密存储于 secrets.enc）
          </span>
          <Badge variant={hasKey ? "success" : "muted"} size="xs">
            {loadingKey ? "检测中…" : hasKey ? "已保存密钥" : "未配置"}
          </Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          密钥绝不写入 localStorage；
          {aiProvider === "ollama"
            ? "本地 Ollama 默认无需密钥。"
            : "使用 OpenAI 兼容接口前请先保存密钥。"}
        </p>

        <div className="mt-3 flex items-center gap-2">
          <div className="relative flex-1">
            <Input
              type={showKey ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              sizeVariant="sm"
              aria-label="AI API Key"
              placeholder={hasKey ? "输入新密钥以替换（已加密保存）" : "sk-..."}
              value={apiKeyDraft}
              onChange={(e) => {
                setApiKeyDraft(e.target.value);
                if (keyError) setKeyError(null);
              }}
              className="pr-8 font-mono"
            />
            <button
              type="button"
              onClick={() => setShowKey((s) => !s)}
              tabIndex={-1}
              aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
              title={showKey ? "隐藏" : "显示"}
              className="absolute inset-y-0 right-0 flex items-center px-2 text-muted-foreground hover:text-foreground"
            >
              {showKey ? (
                <EyeOffIcon className="size-3.5" strokeWidth={1.75} />
              ) : (
                <EyeIcon className="size-3.5" strokeWidth={1.75} />
              )}
            </button>
          </div>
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
              <Trash2Icon data-icon="inline-start" strokeWidth={1.75} />
              清除密钥
            </Button>
          )}
        </div>
        {keyError && (
          <p className="mt-2 text-xs text-danger-foreground">{keyError}</p>
        )}
        {keyStatusMsg && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-success-foreground">
            <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
            {keyStatusMsg}
          </p>
        )}
      </div>
    </div>
  );
}
