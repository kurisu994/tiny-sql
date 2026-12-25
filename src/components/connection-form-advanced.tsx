"use client";

import { useId } from "react";

import type { AdvancedConfig } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 连接表单「高级」标签页属性 */
export interface ConnectionFormAdvancedProps {
  /** 当前高级连接参数 */
  advanced: AdvancedConfig;
  /** 参数变更回调 */
  onChange: (advanced: AdvancedConfig) => void;
}

/**
 * 连接表单「高级」标签页组件。
 *
 * `keepAlive*`、`connectTimeout*` 与 `autoConnect` 可正常编辑；
 * 尚未接入后端 driver 的 `readTimeout*`、`writeTimeout*`、`compressionEnabled`
 * 保持字段持久化兼容，但在界面上置灰禁用并标注「规划中」。
 */
export function ConnectionFormAdvanced({
  advanced,
  onChange,
}: ConnectionFormAdvancedProps) {
  const set = <K extends keyof AdvancedConfig>(
    key: K,
    value: AdvancedConfig[K],
  ) => onChange({ ...advanced, [key]: value });

  return (
    <div className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
      <AdvancedNumberOption
        label="保持连接间隔（秒）"
        enabled={advanced.keepAliveEnabled}
        value={advanced.keepAliveIntervalSeconds}
        onEnabledChange={(checked) => set("keepAliveEnabled", checked)}
        onValueChange={(value) => set("keepAliveIntervalSeconds", value)}
      />
      <AdvancedNumberValue
        label="连续失败阈值（次）"
        enabled={advanced.keepAliveEnabled}
        value={advanced.keepAliveFailureThreshold}
        onValueChange={(value) => set("keepAliveFailureThreshold", value)}
      />
      <AdvancedNumberOption
        label="连接超时（秒）"
        enabled={advanced.connectTimeoutEnabled}
        value={advanced.connectTimeoutSeconds}
        onEnabledChange={(checked) => set("connectTimeoutEnabled", checked)}
        onValueChange={(value) => set("connectTimeoutSeconds", value)}
      />
      <AdvancedNumberOption
        label="读取超时（秒）"
        enabled={advanced.readTimeoutEnabled}
        value={advanced.readTimeoutSeconds}
        planned
        onEnabledChange={(checked) => set("readTimeoutEnabled", checked)}
        onValueChange={(value) => set("readTimeoutSeconds", value)}
      />
      <AdvancedNumberOption
        label="写入超时（秒）"
        enabled={advanced.writeTimeoutEnabled}
        value={advanced.writeTimeoutSeconds}
        planned
        onEnabledChange={(checked) => set("writeTimeoutEnabled", checked)}
        onValueChange={(value) => set("writeTimeoutSeconds", value)}
      />
      <AdvancedToggle
        label="使用压缩"
        checked={advanced.compressionEnabled}
        planned
        onChange={(checked) => set("compressionEnabled", checked)}
      />
      <AdvancedToggle
        label="自动连接"
        checked={advanced.autoConnect}
        onChange={(checked) => set("autoConnect", checked)}
      />
    </div>
  );
}

function PlannedBadge() {
  return (
    <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
      规划中
    </span>
  );
}

function AdvancedNumberOption({
  label,
  enabled,
  value,
  planned = false,
  onEnabledChange,
  onValueChange,
}: {
  label: string;
  enabled: boolean;
  value: number;
  planned?: boolean;
  onEnabledChange: (checked: boolean) => void;
  onValueChange: (value: number) => void;
}) {
  const checkboxId = useId();
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_8rem] items-center gap-3 text-sm">
      <input
        id={checkboxId}
        type="checkbox"
        checked={enabled}
        disabled={planned}
        onChange={(e) => onEnabledChange(e.target.checked)}
        className="size-4 accent-primary disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex items-center gap-2">
        <label
          htmlFor={checkboxId}
          className={cn(
            "font-medium",
            (!enabled || planned) && "text-muted-foreground",
            planned && "cursor-not-allowed",
          )}
        >
          {label}
        </label>
        {planned && <PlannedBadge />}
      </div>
      <input
        aria-label={label}
        type="number"
        min={1}
        value={value}
        disabled={planned || !enabled}
        onChange={(e) =>
          onValueChange(normalizePositiveInt(e.target.value, value))
        }
        className="h-8 rounded-md border border-neutral-300 px-2 text-right disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900"
      />
    </div>
  );
}

function AdvancedToggle({
  label,
  checked,
  planned = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  planned?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const checkboxId = useId();
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-3 text-sm">
      <input
        id={checkboxId}
        type="checkbox"
        checked={checked}
        disabled={planned}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-primary disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex items-center gap-2">
        <label
          htmlFor={checkboxId}
          className={cn(
            "font-medium",
            (!checked || planned) && "text-muted-foreground",
            planned && "cursor-not-allowed",
          )}
        >
          {label}
        </label>
        {planned && <PlannedBadge />}
      </div>
    </div>
  );
}

function AdvancedNumberValue({
  label,
  enabled,
  value,
  onValueChange,
}: {
  label: string;
  enabled: boolean;
  value: number;
  onValueChange: (value: number) => void;
}) {
  const inputId = useId();
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_8rem] items-center gap-3 text-sm">
      <span aria-hidden="true" />
      <label
        htmlFor={inputId}
        className={cn("font-medium", !enabled && "text-muted-foreground")}
      >
        {label}
      </label>
      <input
        id={inputId}
        type="number"
        min={1}
        value={value}
        disabled={!enabled}
        onChange={(e) =>
          onValueChange(normalizePositiveInt(e.target.value, value))
        }
        className="h-8 rounded-md border border-neutral-300 px-2 text-right disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900"
      />
    </div>
  );
}

function normalizePositiveInt(value: string, fallback: number): number {
  const next = Number(value);
  if (!Number.isFinite(next) || next < 1) return fallback;
  return Math.floor(next);
}
