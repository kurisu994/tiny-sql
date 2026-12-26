"use client";

import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  InfoIcon,
  Loader2Icon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import type { OperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CopyMode } from "@/lib/table-copy";
import type { CopyPreviewResult, DriverKind } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 第 2 步卡片：列映射与数据量预览 */
export function CopyPreviewSection({
  loading,
  error,
  preview,
  leftDriver,
  rightDriver,
}: {
  loading: boolean;
  error: string | null;
  preview: CopyPreviewResult | null;
  leftDriver?: DriverKind;
  rightDriver?: DriverKind;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-3.5 shadow-2xs">
      <div className="mb-2 flex items-center gap-2">
        <Badge variant="secondary" size="xs" className="tabular-nums">
          2
        </Badge>
        <h3 className="text-xs font-semibold text-foreground">列映射与数据量预览</h3>
        {loading && (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Loader2Icon className="size-3 animate-spin" />
            分析结构…
          </span>
        )}
      </div>

      {error ? (
        <p className="text-xs text-danger-foreground">{error}</p>
      ) : !preview ? (
        <p className="text-xs text-muted-foreground">
          选择源表与目标表后自动按同名列计算映射与预估行数。
        </p>
      ) : preview.crossDriver ? (
        <div className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning-subtle px-2.5 py-2 text-xs text-warning-foreground">
          <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
          方言不同（{leftDriver} → {rightDriver}），不支持跨方言拷贝表数据。
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
            <Badge variant="muted" size="sm">
              源表 {preview.sourceTotal ?? "未知"} 行
            </Badge>
            <Badge variant="muted" size="sm">
              目标已有 {preview.destTotal ?? "未知"} 行
            </Badge>
            <Badge
              variant={preview.mappings.length > 0 ? "info" : "danger"}
              size="sm"
            >
              命中 {preview.mappings.length} 个同名列
            </Badge>
          </div>
          {preview.mappings.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {preview.mappings.map((m) => (
                <span
                  key={`${m.source}-${m.dest}`}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-foreground"
                >
                  <span>{m.source}</span>
                  {m.source !== m.dest && (
                    <>
                      <span className="text-muted-foreground">→</span>
                      <span>{m.dest}</span>
                    </>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-danger-foreground">
              源表与目标表没有可映射的同名列，无法拷贝。
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** 第 3 步卡片：追加 vs 先清空再插入写入模式选择器 */
export function CopyModeSection({
  mode,
  disabled,
  replaceSql,
  onChange,
}: {
  mode: CopyMode;
  disabled: boolean;
  replaceSql?: string | null;
  onChange: (next: CopyMode) => void;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-3.5 shadow-2xs">
      <div className="mb-2.5 flex items-center gap-2">
        <Badge variant="secondary" size="xs" className="tabular-nums">
          3
        </Badge>
        <h3 className="text-xs font-semibold text-foreground">写入模式</h3>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("append")}
          className={cn(
            "flex flex-col gap-1 rounded-xl border p-3 text-left transition-all",
            mode === "append"
              ? "border-primary bg-primary-subtle/50 ring-1 ring-primary/30"
              : "border-border hover:bg-accent/50",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              追加（Append）
            </span>
            <Badge variant="info" size="xs">
              安全默认
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            保留目标表原有记录，分页批量追加写入映射列数据。
          </p>
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("replace")}
          className={cn(
            "flex flex-col gap-1 rounded-xl border p-3 text-left transition-all",
            mode === "replace"
              ? "border-destructive bg-danger-subtle/50 ring-1 ring-destructive/30"
              : "border-border hover:bg-accent/50",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              先清空再插入（Replace）
            </span>
            <Badge variant="danger" size="xs">
              高危
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            先清空目标表再写入；若中途取消或失败，目标表可能处于部分写入状态。
          </p>
          {mode === "replace" && replaceSql && (
            <code className="mt-1 block truncate rounded bg-background/80 px-2 py-1 font-mono text-[10px] text-danger-foreground">
              {replaceSql}
            </code>
          )}
        </button>
      </div>
    </section>
  );
}

/** 第 4 步卡片：目标身份核验、手输令牌与流式执行控制 */
export function CopyExecuteSection({
  destTargetIdentity,
  expected,
  confirmTarget,
  tokenMatched,
  destReadOnly,
  running,
  cancelling,
  copied,
  mode,
  canRun,
  queryId,
  statusMessage,
  onConfirmTargetChange,
  onRun,
  onCancel,
}: {
  destTargetIdentity: OperationTarget | null;
  expected: string;
  confirmTarget: string;
  tokenMatched: boolean;
  destReadOnly: boolean;
  running: boolean;
  cancelling: boolean;
  copied: number;
  mode: CopyMode;
  canRun: boolean;
  queryId: string | null;
  statusMessage: { tone: "success" | "error"; text: string } | null;
  onConfirmTargetChange: (value: string) => void;
  onRun: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-3.5 shadow-2xs">
      <div className="mb-2.5 flex items-center gap-2">
        <Badge variant="secondary" size="xs" className="tabular-nums">
          4
        </Badge>
        <h3 className="text-xs font-semibold text-foreground">目标确认与执行</h3>
      </div>

      <div className="flex flex-col gap-2.5">
        {destTargetIdentity && (
          <ConnectionIdentityBadge target={destTargetIdentity} variant="sheet" />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">请输入目标令牌确认：</span>
          <code className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-xs font-medium text-foreground select-all">
            {expected || "—"}
          </code>
          <div className="relative flex items-center">
            <Input
              sizeVariant="sm"
              value={confirmTarget}
              disabled={running || !expected || destReadOnly}
              onChange={(e) => onConfirmTargetChange(e.target.value)}
              placeholder={expected || "先选择目标表"}
              aria-label="手输目标确认令牌"
              className="w-56 pr-7 font-mono text-xs"
            />
            {tokenMatched && (
              <CheckCircle2Icon
                className="pointer-events-none absolute right-2 size-3.5 text-success"
                strokeWidth={2}
              />
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {running && queryId && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={cancelling}
                onClick={onCancel}
              >
                <SquareIcon className="size-3" strokeWidth={2} />
                {cancelling ? "取消中…" : "取消"}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={mode === "replace" ? "destructive" : "default"}
              disabled={!canRun}
              onClick={onRun}
            >
              {running ? (
                <>
                  <Loader2Icon className="size-3.5 animate-spin" />
                  <span className="tabular-nums">拷贝中… {copied} 行</span>
                </>
              ) : (
                <>
                  <PlayIcon className="size-3.5" strokeWidth={1.75} />
                  预览并拷贝
                </>
              )}
            </Button>
          </div>
        </div>

        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <InfoIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          分页拷贝或清空后插入若中途中断，目标表已写入批次不会自动回滚，请确认后再执行。
        </p>

        {statusMessage && (
          <p
            className={cn(
              "rounded-lg px-2.5 py-1.5 text-xs",
              statusMessage.tone === "success"
                ? "bg-success-subtle text-success-foreground"
                : "bg-danger-subtle text-danger-foreground",
            )}
          >
            {statusMessage.text}
          </p>
        )}
      </div>
    </section>
  );
}
