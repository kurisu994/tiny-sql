"use client";

import { ArrowLeftRightIcon, ArrowRightIcon } from "lucide-react";

import type { SidePick } from "@/components/compare/compare-types";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import type { DatabaseMeta, SchemaMeta } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { OpenSessionInfo } from "@/stores/session-store";

export interface CompareTargetPickerProps {
  leftLabel: string;
  rightLabel: string;
  left: SidePick;
  right: SidePick;
  sessions: OpenSessionInfo[];
  leftDbs: DatabaseMeta[];
  rightDbs: DatabaseMeta[];
  leftSchemas: SchemaMeta[];
  rightSchemas: SchemaMeta[];
  /** 标记当前写入目标侧（用于在卡片右上展示清晰目标角标） */
  writeTargetSide?: "left" | "right";
  /** 对比或执行期间锁定选择与互换（P0-02） */
  disabled?: boolean;
  onChangeLeft: (next: SidePick) => void;
  onChangeRight: (next: SidePick) => void;
  onSwap: () => void;
}

/**
 * 紧凑单行双侧连接/库/Schema 选择器与「源 → 目标」身份头（Apple HIG §5.2）：
 * 内置一键 A ⇄ B 互换按钮与持久连接身份胶囊（含环境标签与应用只读标识）。
 */
export function CompareTargetPicker({
  leftLabel,
  rightLabel,
  left,
  right,
  sessions,
  leftDbs,
  rightDbs,
  leftSchemas,
  rightSchemas,
  writeTargetSide = "right",
  disabled = false,
  onChangeLeft,
  onChangeRight,
  onSwap,
}: CompareTargetPickerProps) {
  const leftSession = sessions.find((item) => item.id === left.connectionId) ?? null;
  const rightSession = sessions.find((item) => item.id === right.connectionId) ?? null;

  const leftTarget = leftSession
    ? createOperationTarget(leftSession.connection, {
        database: left.database || null,
        schema: leftSession.connection.driver === "postgresql" ? left.schema || "public" : null,
      })
    : null;
  const rightTarget = rightSession
    ? createOperationTarget(rightSession.connection, {
        database: right.database || null,
        schema: rightSession.connection.driver === "postgresql" ? right.schema || "public" : null,
      })
    : null;

  return (
    <div className="flex shrink-0 flex-col gap-2">
      {/* 顶部 Source → Target 身份流向胶囊：一眼识别环境、驱动与只读态 */}
      {(leftTarget || rightTarget) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-sidebar/60 px-2.5 py-1.5">
          {leftTarget ? (
            <ConnectionIdentityBadge target={leftTarget} variant="compact" />
          ) : (
            <span className="text-[11px] text-muted-foreground">未选左侧</span>
          )}
          <ArrowRightIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              writeTargetSide === "left" && "rotate-180 text-primary-accent",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
          {rightTarget ? (
            <ConnectionIdentityBadge target={rightTarget} variant="compact" />
          ) : (
            <span className="text-[11px] text-muted-foreground">未选右侧</span>
          )}
          <Badge variant="muted" size="xs" className="ml-auto">
            {writeTargetSide === "right" ? "同步目标：右侧" : "同步目标：左侧"}
          </Badge>
        </div>
      )}

      {/* A ⇄ B 双侧选择卡片 */}
      <div className="grid grid-cols-1 items-stretch gap-2 lg:grid-cols-[1fr_auto_1fr]">
        <SideCard
          label={leftLabel}
          isWriteTarget={writeTargetSide === "left"}
          pick={left}
          session={leftSession}
          sessions={sessions}
          databases={leftDbs}
          schemas={leftSchemas}
          disabled={disabled}
          onChange={onChangeLeft}
        />

        <div className="flex items-center justify-center">
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={disabled || (!left.connectionId && !right.connectionId)}
            aria-label="互换左右侧"
            title="互换左右侧（会清空当前对比结果与预览）"
            onClick={onSwap}
            className="rounded-full"
          >
            <ArrowLeftRightIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>

        <SideCard
          label={rightLabel}
          isWriteTarget={writeTargetSide === "right"}
          pick={right}
          session={rightSession}
          sessions={sessions}
          databases={rightDbs}
          schemas={rightSchemas}
          disabled={disabled}
          onChange={onChangeRight}
        />
      </div>
    </div>
  );
}

function SideCard({
  label,
  isWriteTarget,
  pick,
  session,
  sessions,
  databases,
  schemas,
  disabled,
  onChange,
}: {
  label: string;
  isWriteTarget: boolean;
  pick: SidePick;
  session: OpenSessionInfo | null;
  sessions: OpenSessionInfo[];
  databases: DatabaseMeta[];
  schemas: SchemaMeta[];
  disabled: boolean;
  onChange: (next: SidePick) => void;
}) {
  const isPg = session?.connection.driver === "postgresql";

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border bg-card p-2.5 shadow-2xs transition-colors",
        isWriteTarget ? "border-primary/35" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-tight text-foreground">
          {label}
        </span>
        {isWriteTarget && (
          <Badge variant="info" size="xs">
            写入目标
          </Badge>
        )}
      </div>

      <div
        className={cn(
          "grid gap-1.5",
          isPg ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1 sm:grid-cols-2",
        )}
      >
        <NativeSelect
          sizeVariant="sm"
          wrapperClassName="w-full"
          aria-label={`${label}连接`}
          disabled={disabled}
          value={pick.connectionId}
          onChange={(e) =>
            onChange({ connectionId: e.target.value, database: "", schema: "" })
          }
        >
          <option value="">选择已打开连接</option>
          {sessions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.connection.name}（{item.connection.driver}）
            </option>
          ))}
        </NativeSelect>

        <NativeSelect
          sizeVariant="sm"
          wrapperClassName="w-full"
          aria-label={`${label}数据库`}
          disabled={disabled || !pick.connectionId}
          value={pick.database}
          onChange={(e) =>
            onChange({ ...pick, database: e.target.value, schema: "" })
          }
        >
          <option value="">选择 database</option>
          {databases.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </NativeSelect>

        {isPg && (
          <NativeSelect
            sizeVariant="sm"
            wrapperClassName="w-full"
            aria-label={`${label} Schema`}
            disabled={disabled || !pick.database}
            value={pick.schema}
            onChange={(e) => onChange({ ...pick, schema: e.target.value })}
          >
            <option value="">选择 schema</option>
            {schemas.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </div>
    </div>
  );
}
