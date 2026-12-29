"use client";

import { DatabaseIcon, LockIcon, NetworkIcon } from "lucide-react";

import {
  formatOperationPath,
  formatOperationTarget,
  type OperationTarget,
} from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { envLabel } from "@/lib/connection-meta";
import {
  driverLabel,
  type ConnectionEnv,
  type DriverKind,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 延迟格式化：<10ms 保留一位小数，避免内网延迟一律显示 0 ms。 */
function formatLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

function envBadgeVariant(env?: ConnectionEnv): "danger" | "warning" | "info" | null {
  switch (env) {
    case "prod":
      return "danger";
    case "staging":
      return "warning";
    case "dev":
      return "info";
    default:
      return null;
  }
}

export interface ConnectionIdentityBadgeProps {
  /** 可直接传 OperationTarget，也可通过下方独立属性覆写 */
  target?: OperationTarget | null;
  connectionName?: string;
  driver?: DriverKind;
  env?: ConnectionEnv;
  database?: string | null;
  schema?: string | null;
  table?: string | null;
  readonly?: boolean;
  /** SSH 跳数（>0 时展示 SSH×N 微标） */
  sshHopCount?: number;
  /** 实时往返延迟（毫秒，tabular-nums） */
  rttMs?: number | null;
  /**
   * 展示形态：
   * - header: 顶栏持久身份胶囊（默认）
   * - sheet: 确认/高危弹窗顶部摘要条
   * - compact: 紧凑内联徽章
   */
  variant?: "header" | "sheet" | "compact";
  className?: string;
}

/**
 * 全局持久连接身份徽章（Apple HIG §2.1B）：
 * - 生产环境永远保留完整「生产」文字，绝不缩成单个红点；
 * - 应用只读显式展示「应用只读」与锁图标，避免误导为数据库账号权限；
 * - 用于顶栏、对比台与危险确认 Sheet，让用户始终明确当前操作目标。
 */
export function ConnectionIdentityBadge({
  target,
  connectionName,
  driver,
  env,
  database,
  schema,
  table,
  readonly,
  sshHopCount,
  rttMs,
  variant = "header",
  className,
}: ConnectionIdentityBadgeProps) {
  const resolved: OperationTarget = {
    connectionId: target?.connectionId ?? null,
    runtimeSessionId: target?.runtimeSessionId ?? null,
    connectionName: connectionName ?? target?.connectionName ?? "",
    driver: driver ?? target?.driver,
    env: env ?? target?.env ?? "none",
    database: database !== undefined ? database : (target?.database ?? null),
    schema: schema !== undefined ? schema : (target?.schema ?? null),
    table: table !== undefined ? table : (target?.table ?? null),
    readonly: readonly !== undefined ? readonly : Boolean(target?.readonly),
  };

  if (!resolved.connectionName && !formatOperationPath(resolved)) {
    return null;
  }

  const envVariant = envBadgeVariant(resolved.env);
  const envText = envLabel(resolved.env);
  const path = formatOperationPath(resolved);
  const fullSummary = formatOperationTarget(resolved);
  const latencyText =
    typeof rttMs === "number" && Number.isFinite(rttMs)
      ? formatLatencyMs(rttMs)
      : "";

  return (
    <div
      data-slot="connection-identity-badge"
      data-variant={variant}
      data-env={resolved.env ?? "none"}
      title={fullSummary}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 overflow-hidden text-xs",
        variant === "header" &&
          "h-7 rounded-lg border border-border bg-card/85 px-2 shadow-2xs",
        variant === "sheet" &&
          "flex-wrap rounded-xl border border-border bg-muted/65 px-2.5 py-1.5",
        variant === "compact" && "gap-1 text-[11px]",
        className,
      )}
    >
      {envVariant && envText && (
        <Badge
          variant={envVariant}
          size="xs"
          className="font-semibold tracking-wide"
        >
          {envText}
        </Badge>
      )}

      {resolved.connectionName && (
        <span className="truncate font-medium text-foreground">
          {resolved.connectionName}
        </span>
      )}

      {resolved.driver && variant !== "compact" && (
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {driverLabel(resolved.driver)}
        </span>
      )}

      {path && (
        <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[11px] text-muted-foreground">
          <DatabaseIcon
            className="size-3 shrink-0 opacity-75"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="truncate">{path}</span>
        </span>
      )}

      {resolved.readonly && (
        <Badge
          variant="warning"
          size="xs"
          title="应用只读保护（非数据库账号权限）"
        >
          <LockIcon className="size-2.5" strokeWidth={2} aria-hidden="true" />
          应用只读
        </Badge>
      )}

      {typeof sshHopCount === "number" && sshHopCount > 0 && (
        <Badge variant="muted" size="xs" className="tabular-nums">
          <NetworkIcon className="size-2.5" strokeWidth={1.75} aria-hidden="true" />
          SSH×{sshHopCount}
        </Badge>
      )}

      {latencyText && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {latencyText}
        </span>
      )}
    </div>
  );
}
