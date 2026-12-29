"use client";

import { useId } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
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
 * 连接表单「高级」标签页组件（§6.1）：
 * 分组展示生效参数（保活 / 连接超时 / 读取超时 / 自动连接）与规划中参数（写超时 / 压缩），
 * 保留全部原生 checkbox / spinbutton 语义与表单单测契约。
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
    <div className="space-y-4">
      {/* 生效中的连接行为与保活参数 */}
      <div className="divide-y divide-border/75 rounded-xl border border-border bg-card shadow-2xs">
        <div className="px-4 py-2.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
          连接保活与启动行为
        </div>
        <div className="space-y-3 px-4 py-3">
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
            onEnabledChange={(checked) => set("readTimeoutEnabled", checked)}
            onValueChange={(value) => set("readTimeoutSeconds", value)}
          />
          <AdvancedToggle
            label="自动连接"
            checked={advanced.autoConnect}
            onChange={(checked) => set("autoConnect", checked)}
          />
        </div>
      </div>

      {/* 尚未接入驱动层的规划中参数（保持持久化兼容） */}
      <div className="divide-y divide-border/75 rounded-xl border border-border bg-card/65 shadow-2xs">
        <div className="px-4 py-2.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
          即将支持
        </div>
        <div className="space-y-3 px-4 py-3">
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
        </div>
      </div>
    </div>
  );
}

function PlannedBadge() {
  return (
    <Badge variant="muted" size="xs">
      规划中
    </Badge>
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
  const effectiveChecked = !planned && enabled;
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_7.5rem] items-center gap-3 text-[13px]">
      <input
        id={checkboxId}
        type="checkbox"
        checked={effectiveChecked}
        disabled={planned}
        onChange={(e) => onEnabledChange(e.target.checked)}
        className="size-4 accent-primary disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex items-center gap-2">
        <label
          htmlFor={checkboxId}
          className={cn(
            "font-medium",
            !effectiveChecked && "text-muted-foreground",
            planned && "cursor-not-allowed",
          )}
        >
          {label}
        </label>
        {planned && <PlannedBadge />}
      </div>
      <Input
        aria-label={label}
        type="number"
        min={1}
        sizeVariant="sm"
        value={value}
        disabled={!effectiveChecked}
        onChange={(e) =>
          onValueChange(normalizePositiveInt(e.target.value, value))
        }
        className="text-right font-mono tabular-nums"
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
  const effectiveChecked = !planned && checked;
  return (
    <div className="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-3 text-[13px]">
      <input
        id={checkboxId}
        type="checkbox"
        checked={effectiveChecked}
        disabled={planned}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 accent-primary disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex items-center gap-2">
        <label
          htmlFor={checkboxId}
          className={cn(
            "font-medium",
            !effectiveChecked && "text-muted-foreground",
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
    <div className="grid grid-cols-[1rem_minmax(0,1fr)_7.5rem] items-center gap-3 text-[13px]">
      <span aria-hidden="true" />
      <label
        htmlFor={inputId}
        className={cn("font-medium", !enabled && "text-muted-foreground")}
      >
        {label}
      </label>
      <Input
        id={inputId}
        type="number"
        min={1}
        sizeVariant="sm"
        value={value}
        disabled={!enabled}
        onChange={(e) =>
          onValueChange(normalizePositiveInt(e.target.value, value))
        }
        className="text-right font-mono tabular-nums"
      />
    </div>
  );
}

function normalizePositiveInt(value: string, fallback: number): number {
  const next = Number(value);
  if (!Number.isFinite(next) || next < 1) return fallback;
  return Math.floor(next);
}
