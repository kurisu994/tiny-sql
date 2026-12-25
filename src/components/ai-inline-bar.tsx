"use client";

import { useEffect, useMemo, useState } from "react";
import { EyeIcon, SendIcon, SparklesIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatAiContextPreview } from "@/lib/ai-context";
import {
  aiApi,
  translateAiError,
  type AiAssistMode,
  type AiAssistResult,
  type AiTableSchema,
} from "@/lib/api/ai";
import type { DriverKind } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";

export interface AiInlineBarProps {
  open: boolean;
  mode: AiAssistMode;
  driver: DriverKind;
  currentSql: string;
  errorMessage: string | null;
  explainSummary: string | null;
  tables: AiTableSchema[];
  onModeChange: (mode: AiAssistMode) => void;
  /** 仅将 AI 返回 SQL 填入编辑器，严禁自动执行 */
  onApplySql: (sql: string) => void;
  onClose: () => void;
}

const MODE_OPTIONS: { value: AiAssistMode; label: string }[] = [
  { value: "generate", label: "生成 / 改写" },
  { value: "diagnose", label: "诊断修复" },
  { value: "optimize", label: "索引优化" },
];

const DEFAULT_PROMPTS: Record<AiAssistMode, string> = {
  generate: "",
  diagnose: "请结合表结构分析报错原因，并给出最小修正后的 SQL。",
  optimize: "请结合执行计划与表结构，分析慢查询原因并给出索引或改写建议。",
};

/**
 * BYOK 内联 SQL 副驾驶条（FR-265）：
 * - 仅在 `aiEnabled === true` 时挂载
 * - 三种模式均必须在发送前展示「发送上下文预览」，用户确认后再请求 AI
 * - 返回 SQL 仅预览与「填入编辑器」，绝不自动执行
 */
export function AiInlineBar({
  open,
  mode,
  driver,
  currentSql,
  errorMessage,
  explainSummary,
  tables,
  onModeChange,
  onApplySql,
  onClose,
}: AiInlineBarProps) {
  const { aiEnabled, aiProvider, aiBaseUrl, aiModel } = useSettingsStore();
  const [prompt, setPrompt] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiAssistResult | null>(null);

  useEffect(() => {
    setPreviewOpen(false);
    setError(null);
    setResult(null);
  }, [mode, open]);

  const effectivePrompt = prompt.trim() || DEFAULT_PROMPTS[mode];

  const previewText = useMemo(
    () =>
      formatAiContextPreview({
        mode,
        driver,
        prompt: effectivePrompt,
        currentSql,
        errorMessage,
        explainSummary,
        tables,
      }),
    [mode, driver, effectivePrompt, currentSql, errorMessage, explainSummary, tables],
  );

  if (!aiEnabled || !open) return null;

  function handleOpenPreview() {
    if (mode === "generate" && !effectivePrompt) {
      setError("请先输入你的 SQL 需求（例如：按用户汇总近 7 天订单金额）");
      return;
    }
    setError(null);
    setPreviewOpen(true);
  }

  async function handleConfirmSend() {
    if (!previewOpen) return;
    setLoading(true);
    setError(null);
    try {
      const response = await aiApi.assist({
        enabled: aiEnabled,
        provider: aiProvider,
        baseUrl: aiBaseUrl.trim(),
        model: aiModel.trim(),
        driver,
        mode,
        prompt: effectivePrompt,
        currentSql,
        errorMessage,
        explainSummary,
        tables,
      });
      setResult(response);
      setPreviewOpen(false);
    } catch (e) {
      setError(translateAiError(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      data-testid="ai-inline-bar"
      className="mt-2 rounded-md border border-blue-200 bg-blue-50/50 p-2.5 text-xs dark:border-blue-900 dark:bg-blue-950/30"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1 font-medium text-blue-700 dark:text-blue-300">
          <SparklesIcon className="size-3.5" />
          AI 副驾驶
        </span>
        <div className="flex overflow-hidden rounded border border-blue-200 bg-white dark:border-blue-800 dark:bg-neutral-900">
          {MODE_OPTIONS.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => onModeChange(item.value)}
              className={cn(
                "px-2 py-0.5 text-xs",
                mode === item.value
                  ? "bg-blue-600 font-medium text-white"
                  : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
          仅发送已缓存 DDL 与 SQL，不含业务行数据
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭 AI 副驾驶"
          className="ml-auto rounded p-0.5 text-neutral-400 hover:bg-neutral-200/70 hover:text-neutral-700 dark:hover:bg-neutral-800"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <input
          type="text"
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            setPreviewOpen(false);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleOpenPreview();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder={
            mode === "generate"
              ? "描述想编写的查询或复杂 JOIN（按 Enter 先预览上下文）…"
              : mode === "diagnose"
                ? "补充报错说明（可选，直接点右侧预览上下文）…"
                : "补充关注的性能维度（可选，直接点右侧预览上下文）…"
          }
          aria-label="AI 需求描述"
          className="flex-1 rounded border border-neutral-300 bg-white px-2.5 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={handleOpenPreview}
        >
          <EyeIcon className="size-3.5" />
          预览发送上下文
        </Button>
      </div>

      {(!aiBaseUrl.trim() || !aiModel.trim()) && (
        <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
          尚未完整配置接口 Base URL 或模型名称，请前往「设置 → AI 助手」填写。
        </p>
      )}

      {error && (
        <p className="mt-1.5 rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">
          {error}
        </p>
      )}

      {previewOpen && (
        <div
          data-testid="ai-context-preview"
          className="mt-2 rounded border border-neutral-200 bg-white p-2 dark:border-neutral-700 dark:bg-neutral-900"
        >
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium text-neutral-700 dark:text-neutral-200">
              发送上下文预览
            </span>
            <span className="text-[11px] text-neutral-400">
              共 {tables.length} 张表结构
            </span>
          </div>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded bg-neutral-50 p-2 font-mono text-[11px] text-neutral-700 dark:bg-neutral-950 dark:text-neutral-300">
            {previewText}
          </pre>
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => setPreviewOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={loading}
              onClick={() => void handleConfirmSend()}
            >
              <SendIcon className="size-3.5" />
              {loading ? "请求中…" : "确认发送"}
            </Button>
          </div>
        </div>
      )}

      {result && (
        <div
          data-testid="ai-result-card"
          className="mt-2 rounded border border-emerald-200 bg-white p-2 dark:border-emerald-900 dark:bg-neutral-900"
        >
          <p className="whitespace-pre-wrap text-xs text-neutral-700 dark:text-neutral-200">
            {result.explanation}
          </p>
          {result.sql && (
            <div className="mt-2">
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-neutral-50 p-2 font-mono text-[11px] text-neutral-800 dark:bg-neutral-950 dark:text-neutral-200">
                {result.sql}
              </pre>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-neutral-400">
                  仅填入编辑器，不自动执行；执行仍受本地写确认与只读保护。
                </span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onApplySql(result.sql ?? "")}
                >
                  填入编辑器
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
