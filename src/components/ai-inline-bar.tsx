"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  SendIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  /** 当前标签页 ID（切换标签页时自动作废旧预览与在途结果） */
  tabId?: string;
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
 * BYOK 内联 SQL 副驾驶指令舱（Apple Spotlight 风格 / FR-265）：
 * - 仅在 `aiEnabled === true` 时挂载；
 * - 切换模式、标签页、SQL 或模型配置时自动作废旧预览与在途响应；
 * - 三种模式均须先经「预览发送上下文」再「确认发送」，返回 SQL 仅「填入编辑器」绝不自动执行。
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
  tabId,
}: AiInlineBarProps) {
  const { aiEnabled, aiProvider, aiBaseUrl, aiModel, openSettingsTo } =
    useSettingsStore();
  const [prompt, setPrompt] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiAssistResult | null>(null);
  const [copied, setCopied] = useState(false);
  // 请求代次：防止切 Tab / 切模式 / 改模型后迟到的 AI 响应覆盖当前上下文
  const requestGenRef = useRef(0);
  // 记录刚刚点击「填入编辑器」写入的 SQL，避免填回编辑器立刻清掉结果解释卡片
  const lastAppliedSqlRef = useRef<string | null>(null);

  useEffect(() => {
    requestGenRef.current += 1;
    lastAppliedSqlRef.current = null;
    setPreviewOpen(false);
    setError(null);
    setResult(null);
    setLoading(false);
  }, [mode, open, tabId, aiProvider, aiBaseUrl, aiModel]);

  useEffect(() => {
    setPreviewOpen(false);
    if (lastAppliedSqlRef.current !== null && currentSql === lastAppliedSqlRef.current) {
      lastAppliedSqlRef.current = null;
      return;
    }
    // 编辑 SQL 时同步作废在途请求并复位 loading，避免旧请求被丢弃后按钮永久禁用
    requestGenRef.current += 1;
    setLoading(false);
    setError(null);
    setResult(null);
  }, [currentSql]);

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

  const providerLabel = aiProvider === "ollama" ? "Ollama" : "OpenAI Compatible";
  const missingConfig = !aiBaseUrl.trim() || !aiModel.trim();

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
    const gen = ++requestGenRef.current;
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
      if (gen !== requestGenRef.current) return;
      setResult(response);
      setPreviewOpen(false);
    } catch (e) {
      if (gen !== requestGenRef.current) return;
      setError(translateAiError(e));
    } finally {
      if (gen === requestGenRef.current) {
        setLoading(false);
      }
    }
  }

  async function handleCopySql(sql: string) {
    try {
      await navigator.clipboard?.writeText(sql);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  return (
    <div
      data-testid="ai-inline-bar"
      className="mx-3 my-2 rounded-xl border border-border bg-card p-3 text-xs shadow-md"
    >
      {/* 顶栏：标题 + Apple Segmented 模式切换 + Provider/Model 胶囊 + 设置入口 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
          <SparklesIcon
            className="size-3.5 text-primary-accent"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          AI 副驾驶
        </span>

        <div
          role="group"
          aria-label="AI 协助模式"
          className="inline-flex items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
        >
          {MODE_OPTIONS.map((item) => {
            const active = mode === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => onModeChange(item.value)}
                className={cn(
                  "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                  active
                    ? "bg-background text-foreground shadow-2xs dark:bg-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => openSettingsTo("ai")}
          title={
            missingConfig
              ? "点击打开「设置 → AI 助手」配置模型与接口"
              : `${providerLabel} · ${aiModel.trim()} · ${aiBaseUrl.trim()}`
          }
          className="inline-flex max-w-64 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Settings2Icon className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="truncate">
            {providerLabel}
            {aiModel.trim() ? ` · ${aiModel.trim()}` : " · 未配置模型"}
          </span>
        </button>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭 AI 副驾驶"
          title="关闭 AI 副驾驶 (Esc)"
          className="ml-auto inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <XIcon className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* 准确隐私声明 */}
      <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheckIcon
          className="mt-0.5 size-3 shrink-0 text-success"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span>
          本功能不会自动发送查询结果行。发送内容可能包含当前 SQL、需求描述、报错信息、执行计划和表结构摘要，请在发送前检查其中的敏感信息。
        </span>
      </p>

      {/* Spotlight 输入框与上下文预览按钮（统一 28px 高度齐平） */}
      <div className="mt-2.5 flex items-center gap-2">
        <Input
          type="text"
          sizeVariant="sm"
          value={prompt}
          onChange={(e) => {
            setPrompt(e.target.value);
            setPreviewOpen(false);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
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
          className="flex-1"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={handleOpenPreview}
        >
          <EyeIcon className="size-3.5" strokeWidth={1.75} />
          预览发送上下文
        </Button>
      </div>

      {/* 缺失配置快捷直达设置 */}
      {missingConfig && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-subtle px-2.5 py-1.5 text-[11px] text-warning-foreground">
          <span>
            尚未完整配置接口 Base URL 或模型名称，请前往「设置 → AI 助手」填写。
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openSettingsTo("ai")}
          >
            <Settings2Icon className="size-3" strokeWidth={1.75} />
            打开 AI 设置
          </Button>
        </div>
      )}

      {/* 错误反馈 */}
      {error && (
        <div
          role="alert"
          className="mt-2 flex items-start gap-1.5 rounded-lg border border-danger/25 bg-danger-subtle px-2.5 py-1.5 text-xs text-danger-foreground"
        >
          <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
          <span>{error}</span>
        </div>
      )}

      {/* 第一步：发送上下文预览 */}
      {previewOpen && (
        <div
          data-testid="ai-context-preview"
          className="mt-2.5 rounded-xl border border-border bg-muted/45 p-2.5"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">发送上下文预览</span>
            <Badge variant="muted" size="xs" className="tabular-nums">
              共 {tables.length} 张表结构
            </Badge>
          </div>
          <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-background p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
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
              <SendIcon className="size-3.5" strokeWidth={1.75} />
              {loading ? "请求中…" : "确认发送"}
            </Button>
          </div>
        </div>
      )}

      {/* 第二步：AI 建议卡片（仅填回，不自动执行） */}
      {result && (
        <div
          data-testid="ai-result-card"
          className="mt-2.5 rounded-xl border border-success/30 bg-success-subtle/35 p-2.5"
        >
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
            {result.explanation}
          </p>
          {result.sql && (
            <div className="mt-2">
              <div className="relative">
                <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-background p-2.5 pr-16 font-mono text-[11px] leading-relaxed text-foreground">
                  {result.sql}
                </pre>
                <button
                  type="button"
                  onClick={() => void handleCopySql(result.sql ?? "")}
                  aria-label="复制建议 SQL"
                  className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md border border-border bg-card/90 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {copied ? (
                    <>
                      <CheckIcon className="size-3 text-success" strokeWidth={2} />
                      已复制
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3" strokeWidth={1.75} />
                      复制
                    </>
                  )}
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">
                  仅填入编辑器，不自动执行；执行仍受本地写确认与只读保护。
                </span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    const nextSql = result.sql ?? "";
                    lastAppliedSqlRef.current = nextSql;
                    onApplySql(nextSql);
                  }}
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
