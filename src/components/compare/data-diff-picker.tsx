"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import { ArrowLeftRightIcon, ArrowRightIcon } from "lucide-react";

import type { DataDiffSide } from "@/components/data-diff-view";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { preferredDatabase } from "@/lib/databases";
import { baseTablesOnly } from "@/lib/schema-diff";
import {
  dbApi,
  type DatabaseMeta,
  type SchemaMeta,
  type TableMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { OpenSessionInfo } from "@/stores/session-store";

/**
 * 拉取 Data Diff 单侧的库、Schema 与基表元数据；
 * 所有异步请求带取消标记，防止切换连接或库时旧结果覆盖新作用域。
 */
export function useDataDiffSideMetadata(
  side: DataDiffSide,
  session: OpenSessionInfo | null,
  setSide: Dispatch<SetStateAction<DataDiffSide>>,
  setDatabases: Dispatch<SetStateAction<DatabaseMeta[]>>,
  setSchemas: Dispatch<SetStateAction<SchemaMeta[]>>,
  setTables: Dispatch<SetStateAction<TableMeta[]>>,
) {
  useEffect(() => {
    if (!side.connectionId) {
      setDatabases([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listDatabases(side.connectionId)
      .then((dbs) => {
        if (cancelled) return;
        setDatabases(dbs);
        setSide((cur) => {
          if (cur.connectionId !== side.connectionId || cur.database) return cur;
          const db = preferredDatabase(dbs);
          return db ? { ...cur, database: db } : cur;
        });
      })
      .catch(() => {
        if (!cancelled) setDatabases([]);
      });
    return () => {
      cancelled = true;
    };
  }, [side.connectionId, setDatabases, setSide]);

  useEffect(() => {
    if (!session || session.connection.driver !== "postgresql" || !side.database) {
      setSchemas([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listSchemas(side.connectionId, side.database)
      .then((list) => {
        if (cancelled) return;
        setSchemas(list);
        setSide((cur) => {
          if (
            cur.connectionId !== side.connectionId ||
            cur.database !== side.database ||
            cur.schema
          ) {
            return cur;
          }
          const def = list.find((s) => s.isDefault)?.name ?? list[0]?.name ?? "public";
          return { ...cur, schema: def };
        });
      })
      .catch(() => {
        if (!cancelled) setSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, side.connectionId, side.database, setSchemas, setSide]);

  useEffect(() => {
    if (!session || !side.database) {
      setTables([]);
      return;
    }
    const isPg = session.connection.driver === "postgresql";
    if (isPg && !side.schema) {
      setTables([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listTables(side.connectionId, side.database, isPg ? side.schema : null)
      .then((list) => {
        if (cancelled) return;
        setTables(baseTablesOnly(list));
      })
      .catch(() => {
        if (!cancelled) setTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, side.connectionId, side.database, side.schema, setTables]);
}

export interface DataDiffTargetPickerProps {
  left: DataDiffSide;
  right: DataDiffSide;
  leftSession: OpenSessionInfo | null;
  rightSession: OpenSessionInfo | null;
  sessions: OpenSessionInfo[];
  leftDbs: DatabaseMeta[];
  rightDbs: DatabaseMeta[];
  leftSchemas: SchemaMeta[];
  rightSchemas: SchemaMeta[];
  leftTables: TableMeta[];
  rightTables: TableMeta[];
  disabled: boolean;
  onChangeLeft: (next: DataDiffSide) => void;
  onChangeRight: (next: DataDiffSide) => void;
  onSwap: () => void;
}

/**
 * Data Diff 顶部的「源表 → 目标表」身份流向胶囊与 A ⇄ B 表级选择器。
 */
export function DataDiffTargetPicker({
  left,
  right,
  leftSession,
  rightSession,
  sessions,
  leftDbs,
  rightDbs,
  leftSchemas,
  rightSchemas,
  leftTables,
  rightTables,
  disabled,
  onChangeLeft,
  onChangeRight,
  onSwap,
}: DataDiffTargetPickerProps) {
  const leftIdentity = leftSession
    ? createOperationTarget(leftSession.connection, {
        database: left.database || null,
        schema:
          leftSession.connection.driver === "postgresql" ? left.schema || "public" : null,
        table: left.table || null,
      })
    : null;
  const rightIdentity = rightSession
    ? createOperationTarget(rightSession.connection, {
        database: right.database || null,
        schema:
          rightSession.connection.driver === "postgresql" ? right.schema || "public" : null,
        table: right.table || null,
      })
    : null;

  return (
    <div className="flex shrink-0 flex-col gap-2">
      {(leftIdentity || rightIdentity) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-sidebar/60 px-2.5 py-1.5">
          {leftIdentity ? (
            <ConnectionIdentityBadge target={leftIdentity} variant="compact" />
          ) : (
            <span className="text-[11px] text-muted-foreground">未选源表</span>
          )}
          <ArrowRightIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            strokeWidth={2}
            aria-hidden="true"
          />
          {rightIdentity ? (
            <ConnectionIdentityBadge target={rightIdentity} variant="compact" />
          ) : (
            <span className="text-[11px] text-muted-foreground">未选目标表</span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 items-stretch gap-2 lg:grid-cols-[1fr_auto_1fr]">
        <DataSideCard
          label="源表（参考）"
          side={left}
          sessions={sessions}
          databases={leftDbs}
          schemas={leftSchemas}
          tables={leftTables}
          disabled={disabled}
          onChange={onChangeLeft}
        />
        <div className="flex items-center justify-center">
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            disabled={disabled || (!left.connectionId && !right.connectionId)}
            aria-label="互换源表与目标表"
            title="互换源表与目标表（会清空当前差异与选择）"
            onClick={onSwap}
            className="rounded-full"
          >
            <ArrowLeftRightIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>
        <DataSideCard
          label="目标表（将被同步）"
          isTarget
          side={right}
          sessions={sessions}
          databases={rightDbs}
          schemas={rightSchemas}
          tables={rightTables}
          disabled={disabled}
          onChange={onChangeRight}
        />
      </div>
    </div>
  );
}

function DataSideCard({
  label,
  isTarget = false,
  side,
  sessions,
  databases,
  schemas,
  tables,
  disabled,
  onChange,
}: {
  label: string;
  isTarget?: boolean;
  side: DataDiffSide;
  sessions: OpenSessionInfo[];
  databases: DatabaseMeta[];
  schemas: SchemaMeta[];
  tables: TableMeta[];
  disabled: boolean;
  onChange: (next: DataDiffSide) => void;
}) {
  const session = sessions.find((s) => s.id === side.connectionId);
  const pg = session?.connection.driver === "postgresql";

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-xl border bg-card p-2.5 shadow-2xs",
        isTarget ? "border-primary/35" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-tight text-foreground">
          {label}
        </span>
        {isTarget && (
          <Badge variant="info" size="xs">
            写入目标
          </Badge>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <NativeSelect
          sizeVariant="sm"
          wrapperClassName="w-full"
          aria-label={`${label}连接`}
          disabled={disabled}
          value={side.connectionId}
          onChange={(e) =>
            onChange({
              connectionId: e.target.value,
              database: "",
              schema: "",
              table: "",
            })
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
          disabled={disabled || !side.connectionId}
          value={side.database}
          onChange={(e) =>
            onChange({ ...side, database: e.target.value, schema: "", table: "" })
          }
        >
          <option value="">选择 database</option>
          {databases.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </NativeSelect>

        {pg && (
          <NativeSelect
            sizeVariant="sm"
            wrapperClassName="w-full"
            aria-label={`${label} Schema`}
            disabled={disabled || !side.database}
            value={side.schema}
            onChange={(e) => onChange({ ...side, schema: e.target.value, table: "" })}
          >
            <option value="">选择 schema</option>
            {schemas.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </NativeSelect>
        )}

        <NativeSelect
          sizeVariant="sm"
          wrapperClassName={cn("w-full", !pg && "col-span-2")}
          aria-label={`${label}表`}
          disabled={disabled || !side.database || (pg && !side.schema)}
          value={side.table}
          onChange={(e) => onChange({ ...side, table: e.target.value })}
          className="font-mono"
        >
          <option value="">选择基表</option>
          {tables.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}
