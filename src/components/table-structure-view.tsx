"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircleIcon,
  EyeIcon,
  ListTreeIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCwIcon,
  Table2Icon,
} from "lucide-react";

import { AlterTableDialog } from "@/components/alter-table-dialog";
import {
  ColumnsStructureCard,
  ConstraintsStructureCard,
  DdlStructureCard,
  IndexesStructureCard,
  TriggersStructureCard,
} from "@/components/ddl/structure-cards";
import { IndexDesignerDialog } from "@/components/index-designer-dialog";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isReadOnly } from "@/lib/connection-meta";
import {
  buildDropConstraintSql,
  buildPostgresCreateTablePreview,
  isSqliteImplicitIndex,
} from "@/lib/ddl";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type ConstraintMeta,
  type DriverKind,
  type IndexMeta,
  type TriggerMeta,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/** 表结构数据：列定义 + 索引 + 约束 + 触发器 + DDL 预览文本 */
interface StructureData {
  columns: ColumnMeta[];
  indexes: IndexMeta[];
  constraints: ConstraintMeta[];
  triggers: TriggerMeta[];
  ddl: string;
  /** PostgreSQL 的 DDL 是元数据拼装预览，需要向用户明示 */
  ddlIsRebuild: boolean;
}

/** TableStructureView 公开属性契约 */
export interface TableStructureViewProps {
  connectionId: string;
  driver: DriverKind;
  database: string;
  /** MySQL 忽略 */
  schema: string | null;
  table: string;
  /** VIEW 只读，不提供改表 / 索引设计器 */
  tableType?: string;
}

/**
 * 表结构详情视图（Apple macOS Grouped Inset Cards 风格，FR-251）：
 * - 列定义 / 索引 / 约束 / 建表 DDL 分组卡片化，首列统一 `w-[24%]` 对齐；
 * - 视图与应用只读连接统一禁用改表、索引设计器与删除约束；
 * - 支持一键复制 DDL（1.5s 反馈）与元数据加载失败原地重试。
 */
export function TableStructureView({
  connectionId,
  driver,
  database,
  schema,
  table,
  tableType = "BASE TABLE",
}: TableStructureViewProps) {
  const [data, setData] = useState<StructureData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [alterOpen, setAlterOpen] = useState(false);
  const [indexOpen, setIndexOpen] = useState(false);
  const [ddlCopied, setDdlCopied] = useState(false);

  const activeConnection = useSessionStore((s) => s.activeConnection);
  const refreshMetadata = useSessionStore((s) => s.refreshMetadata);
  const confirm = useConfirmStore((s) => s.confirm);

  const isView = tableType.toUpperCase().includes("VIEW");
  const readOnly = isReadOnly(activeConnection);
  const canMutate = !isView && !readOnly;

  const operationTarget = useMemo(
    () =>
      createOperationTarget(activeConnection, {
        database,
        schema: driver === "postgresql" ? schema : null,
        table,
      }),
    [activeConnection, database, driver, schema, table],
  );

  async function reloadStructure() {
    await refreshMetadata();
    setReloadToken((n) => n + 1);
  }

  /** 判断当前方言下该约束是否支持单条 DROP */
  function isConstraintDroppable(constraint: ConstraintMeta): boolean {
    const upper = constraint.constraintType.toUpperCase();
    if (upper === "PRIMARY KEY") return false;
    if (driver === "sqlite") {
      return upper === "UNIQUE" && !isSqliteImplicitIndex(constraint.name);
    }
    return true;
  }

  async function dropConstraint(constraint: ConstraintMeta) {
    if (!canMutate || !isConstraintDroppable(constraint)) return;
    const sql = buildDropConstraintSql({
      driver,
      database,
      schema,
      table,
      name: constraint.name,
      constraintType: constraint.constraintType,
    });
    const ok = await confirm({
      title: "删除约束",
      message: `确定删除表「${table}」上的约束「${constraint.name}」吗？此操作不可撤销。`,
      sql,
      target: operationTarget,
      confirmText: "删除约束",
      danger: true,
    });
    if (!ok) return;
    try {
      await dbApi.query(connectionId, sql, { allowWrite: true, database, schema });
      await reloadStructure();
    } catch (e) {
      setError(translateError(e));
    }
  }

  async function handleCopyDdl() {
    if (!data?.ddl) return;
    try {
      await navigator.clipboard.writeText(data.ddl);
      setDdlCopied(true);
      setTimeout(() => setDdlCopied(false), 1500);
    } catch {
      // 忽略剪贴板错误
    }
  }

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    void (async () => {
      try {
        const [columns, indexes, constraints, rawTriggers] = await Promise.all([
          dbApi.listColumns(connectionId, database, schema, table),
          dbApi.listIndexes(connectionId, database, schema, table),
          dbApi.listConstraints(connectionId, database, schema, table),
          dbApi.listTriggers(connectionId, database, schema, table),
        ]);
        const triggers = Array.isArray(rawTriggers) ? rawTriggers : [];
        let ddl: string;
        let ddlIsRebuild = false;
        if (isView) {
          ddl =
            (await dbApi.getViewDefinition(
              connectionId,
              database,
              schema,
              table,
            )) ?? "";
          ddlIsRebuild = false;
        } else if (driver === "mysql") {
          const quoted = `\`${database.replace(/`/g, "``")}\`.\`${table.replace(/`/g, "``")}\``;
          const result = await dbApi.query(
            connectionId,
            `SHOW CREATE TABLE ${quoted}`,
          );
          // SHOW CREATE TABLE 返回 (Table, Create Table) 两列一行
          ddl = result.rows[0]?.[1] ?? "";
        } else if (driver === "sqlite") {
          // SQLite 把建表语句原文存在 sqlite_master.sql 里，比按元数据重建更忠实
          const db = `"${database.replace(/"/g, '""')}"`;
          const name = `'${table.replace(/'/g, "''")}'`;
          const result = await dbApi.query(
            connectionId,
            `SELECT sql FROM ${db}.sqlite_master WHERE type IN ('table', 'view') AND name = ${name}`,
          );
          ddl = result.rows[0]?.[0] ?? "";
        } else {
          ddl = buildPostgresCreateTablePreview(
            schema ?? "public",
            table,
            columns,
            constraints,
            indexes,
          );
          ddlIsRebuild = true;
        }
        if (!cancelled) {
          setData({
            columns,
            indexes,
            constraints,
            triggers,
            ddl,
            ddlIsRebuild,
          });
        }
      } catch (e) {
        if (!cancelled) setError(translateError(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectionId, driver, database, schema, table, isView, reloadToken]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center bg-sidebar/30 p-6">
        <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border border-danger/25 bg-card p-5 text-center shadow-xs">
          <AlertCircleIcon className="size-6 text-danger" strokeWidth={1.75} />
          <p className="text-xs leading-relaxed text-danger-foreground">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setReloadToken((n) => n + 1)}
          >
            <RotateCwIcon className="size-3.5" strokeWidth={1.75} />
            重试加载结构
          </Button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center bg-sidebar/30 p-6 text-xs text-muted-foreground">
        正在加载表结构…
      </div>
    );
  }

  return (
    <div
      data-slot="table-structure-view"
      className="h-full overflow-auto bg-sidebar/35 p-4 text-xs"
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {/* 顶部操作头 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant={isView ? "info" : "secondary"} size="sm">
              {isView ? (
                <EyeIcon className="size-3" strokeWidth={1.75} />
              ) : (
                <Table2Icon className="size-3" strokeWidth={1.75} />
              )}
              {isView ? "视图（只读结构）" : tableType}
            </Badge>
            <ConnectionIdentityBadge
              target={operationTarget}
              variant="compact"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void reloadStructure()}
              className="text-muted-foreground hover:text-foreground"
            >
              <RefreshCwIcon className="size-3" strokeWidth={1.75} />
              刷新
            </Button>
            {canMutate && (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setIndexOpen(true)}
                >
                  <ListTreeIcon className="size-3" strokeWidth={1.75} />
                  索引
                </Button>
                <Button
                  type="button"
                  size="xs"
                  onClick={() => setAlterOpen(true)}
                >
                  <PencilIcon className="size-3" strokeWidth={1.75} />
                  修改表
                </Button>
              </>
            )}
          </div>
        </div>

        <AlterTableDialog
          open={alterOpen}
          driver={driver}
          database={database}
          schema={schema}
          table={table}
          original={data.columns}
          onOpenChange={setAlterOpen}
          onApplied={reloadStructure}
        />
        <IndexDesignerDialog
          open={indexOpen}
          driver={driver}
          database={database}
          schema={schema}
          table={table}
          columns={data.columns}
          indexes={data.indexes}
          onOpenChange={setIndexOpen}
          onApplied={reloadStructure}
        />

        <ColumnsStructureCard columns={data.columns} />
        <IndexesStructureCard driver={driver} indexes={data.indexes} />
        <ConstraintsStructureCard
          constraints={data.constraints}
          canMutate={canMutate}
          isDroppable={isConstraintDroppable}
          onDropConstraint={(constraint) => void dropConstraint(constraint)}
        />
        {(!isView || data.triggers.length > 0) && (
          <TriggersStructureCard triggers={data.triggers} />
        )}
        <DdlStructureCard
          title={isView ? "视图定义 DDL" : "建表 DDL"}
          ddl={data.ddl}
          ddlIsRebuild={data.ddlIsRebuild}
          copied={ddlCopied}
          onCopy={() => void handleCopyDdl()}
        />
      </div>
    </div>
  );
}
