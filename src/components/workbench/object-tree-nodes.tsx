"use client";

import {
  ChevronRightIcon,
  Columns3Icon,
  EyeIcon,
  KeyRoundIcon,
  Link2Icon,
  ListTreeIcon,
  ShieldCheckIcon,
  Table2Icon,
  ZapIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  ColumnContextMenu,
  TableContextMenu,
} from "@/components/workbench/object-context-menu";
import type {
  ColumnMeta,
  ConstraintMeta,
  IndexMeta,
  TableMeta,
  TriggerMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 对象树右键动作绑定的表作用域 */
export interface TableActionTarget {
  database: string;
  schema: string | null;
  table: string;
}

/** 当前活跃表作用域（用于跨库/跨 Schema 同名表精准高亮） */
export interface ActiveTableScope {
  database: string | null;
  schema: string | null;
  table: string | null;
}

export interface TableTreeListProps {
  tables: TableMeta[];
  loading: boolean;
  loadingColumns: boolean;
  expandedTable: string | null;
  columns: ColumnMeta[];
  indexes: IndexMeta[];
  constraints: ConstraintMeta[];
  triggers?: TriggerMeta[];
  activeTableScope: ActiveTableScope;
  databaseName: string;
  schemaName: string | null;
  /** 连接是否处于应用只读模式（决定右键菜单是否展示结构写操作） */
  readOnly?: boolean;
  onToggleColumns: (table: string) => Promise<void>;
  onSelectTable: (
    table: string,
    target: { database: string; schema: string | null },
  ) => Promise<void>;
  /** 右键生成 SELECT 查询 */
  onGenerateSelect?: (target: TableActionTarget) => void;
  /** 右键修改表结构 */
  onAlterTable?: (target: TableActionTarget) => void;
  /** 右键设计索引 */
  onDesignIndexes?: (target: TableActionTarget) => void;
  /** 右键复制为新表 */
  onCloneTable?: (target: TableActionTarget) => void;
  /** 列节点右键按该列筛选浏览 */
  onFilterByColumn?: (target: TableActionTarget & { column: string }) => void;
  /** 复制对象名称 */
  onCopyObjectName?: (name: string, label: string) => void;
  indentClass: string;
  columnIndentClass: string;
}

/**
 * 数据库 / Schema 下的表、列、索引与约束树节点渲染集合：
 * - 100% 使用 Lucide 线性图标，表展开命中热区 24×24px；
 * - 点击表名时显式回传 `{ database, schema }`，确保 P0-01 跨库隔离；
 * - 保留列主键 `PRI` 与 `展开/收起 <表> 的列` 可访问标签契约。
 */
export function TableTreeList({
  tables,
  loading,
  loadingColumns,
  expandedTable,
  columns,
  indexes,
  constraints,
  triggers = [],
  activeTableScope,
  databaseName,
  schemaName,
  readOnly = false,
  onToggleColumns,
  onSelectTable,
  onGenerateSelect,
  onAlterTable,
  onDesignIndexes,
  onCloneTable,
  onFilterByColumn,
  onCopyObjectName,
  indentClass,
  columnIndentClass,
}: TableTreeListProps) {
  return (
    <ul className="py-0.5">
      {tables.length === 0 && (
        <li
          className={cn(
            "px-2 py-1 text-xs text-muted-foreground",
            indentClass,
          )}
        >
          {loading ? "加载中…" : "（无表）"}
        </li>
      )}
      {tables.map((table) => {
        const isView = table.tableType.toUpperCase().includes("VIEW");
        const isExpanded = expandedTable === table.name;
        const isSelected =
          activeTableScope.table === table.name &&
          (activeTableScope.database === null ||
            activeTableScope.database === databaseName) &&
          (schemaName === null ||
            activeTableScope.schema === null ||
            activeTableScope.schema === schemaName);
        const tableTarget: TableActionTarget = {
          database: databaseName,
          schema: schemaName,
          table: table.name,
        };

        return (
          <li key={table.name}>
            <TableContextMenu
              table={table.name}
              isView={isView}
              isExpanded={isExpanded}
              readOnly={readOnly}
              onBrowse={() =>
                void onSelectTable(table.name, {
                  database: databaseName,
                  schema: schemaName,
                })
              }
              onGenerateSelect={() => onGenerateSelect?.(tableTarget)}
              onToggleColumns={() => void onToggleColumns(table.name)}
              onAlterTable={
                onAlterTable ? () => onAlterTable(tableTarget) : undefined
              }
              onDesignIndexes={
                onDesignIndexes
                  ? () => onDesignIndexes(tableTarget)
                  : undefined
              }
              onCloneTable={
                onCloneTable ? () => onCloneTable(tableTarget) : undefined
              }
              onCopyName={() =>
                onCopyObjectName
                  ? onCopyObjectName(table.name, "表名")
                  : void navigator.clipboard?.writeText(table.name)
              }
            >
              <div
                className={cn(
                  "flex min-w-0 items-center gap-0.5 rounded-lg py-0.5 pr-1.5 text-xs transition-colors",
                  indentClass,
                  isSelected
                    ? "bg-primary-subtle font-medium text-primary dark:text-primary-accent"
                    : "text-sidebar-foreground/85 hover:bg-sidebar-accent/70",
                )}
              >
                <button
                  type="button"
                  onClick={() => void onToggleColumns(table.name)}
                  aria-label={`${isExpanded ? "收起" : "展开"} ${table.name} 的列`}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                >
                  <ChevronRightIcon
                    className={cn(
                      "size-3 transition-transform duration-120",
                      isExpanded && "rotate-90",
                    )}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onSelectTable(table.name, {
                      database: databaseName,
                      schema: schemaName,
                    })
                  }
                  title={table.comment ?? table.name}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left"
                >
                  {isView ? (
                    <EyeIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        isSelected ? "text-primary-accent" : "text-muted-foreground",
                      )}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  ) : (
                    <Table2Icon
                      className={cn(
                        "size-3.5 shrink-0",
                        isSelected ? "text-primary-accent" : "text-muted-foreground",
                      )}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">{table.name}</span>
                  {isView && (
                    <Badge variant="muted" size="xs">
                      VIEW
                    </Badge>
                  )}
                </button>
              </div>
            </TableContextMenu>
            {isExpanded && (
              <>
                <ColumnTreeList
                  columns={columns}
                  loading={loadingColumns}
                  indentClass={columnIndentClass}
                  onFilterByColumn={
                    onFilterByColumn
                      ? (columnName) =>
                          onFilterByColumn({
                            ...tableTarget,
                            column: columnName,
                          })
                      : undefined
                  }
                  onCopyColumnName={(columnName) =>
                    onCopyObjectName
                      ? onCopyObjectName(columnName, "列名")
                      : void navigator.clipboard?.writeText(columnName)
                  }
                />
                {!loadingColumns && (
                  <>
                    <IndexTreeList
                      indexes={indexes}
                      indentClass={columnIndentClass}
                    />
                    <ConstraintTreeList
                      constraints={constraints}
                      indentClass={columnIndentClass}
                    />
                    <TriggerTreeList
                      triggers={triggers}
                      indentClass={columnIndentClass}
                    />
                  </>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ColumnTreeList({
  columns,
  loading,
  indentClass,
  onFilterByColumn,
  onCopyColumnName,
}: {
  columns: ColumnMeta[];
  loading: boolean;
  indentClass: string;
  onFilterByColumn?: (columnName: string) => void;
  onCopyColumnName: (columnName: string) => void;
}) {
  if (loading) {
    return (
      <p className={cn("px-2 py-1 text-xs text-muted-foreground", indentClass)}>
        加载列…
      </p>
    );
  }
  if (columns.length === 0) {
    return (
      <p className={cn("px-2 py-1 text-xs text-muted-foreground", indentClass)}>
        （无列）
      </p>
    );
  }
  return (
    <ul className="py-0.5">
      {columns.map((column) => {
        const isPrimary = column.columnKey.toUpperCase() === "PRI";
        return (
          <ColumnContextMenu
            key={column.name}
            column={column.name}
            onFilterBrowse={() => onFilterByColumn?.(column.name)}
            onCopyName={() => onCopyColumnName(column.name)}
          >
            <li
              className={cn(
                "rounded-md py-1 pr-2 text-[11px] text-muted-foreground transition-colors hover:bg-sidebar-accent/55",
                indentClass,
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {isPrimary ? (
                  <KeyRoundIcon
                    className="size-3 shrink-0 text-warning"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : (
                  <Columns3Icon
                    className="size-3 shrink-0 opacity-70"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 truncate font-medium text-foreground">
                  {column.name}
                </span>
                {column.columnKey && (
                  <Badge
                    variant={isPrimary ? "warning" : "muted"}
                    size="xs"
                    className="font-mono text-[9px]"
                  >
                    {column.columnKey}
                  </Badge>
                )}
              </div>
              <div className="ml-4.5 flex flex-wrap gap-x-2 font-mono text-[10px] leading-4 text-muted-foreground">
                <span title="列类型">{column.dataType}</span>
                <span title="是否允许 NULL">
                  {column.nullable ? "NULL" : "NOT NULL"}
                </span>
              </div>
              {column.defaultValue !== null && (
                <p
                  className="ml-4.5 truncate font-mono text-[10px] leading-4 text-muted-foreground/90"
                  title={column.defaultValue}
                >
                  默认 {column.defaultValue}
                </p>
              )}
              {column.comment && (
                <p
                  className="ml-4.5 line-clamp-2 text-[10px] leading-4 text-muted-foreground/85"
                  title={column.comment}
                >
                  {column.comment}
                </p>
              )}
            </li>
          </ColumnContextMenu>
        );
      })}
    </ul>
  );
}

function IndexTreeList({
  indexes,
  indentClass,
}: {
  indexes: IndexMeta[];
  indentClass: string;
}) {
  if (indexes.length === 0) return null;
  return (
    <div className={cn("py-1 pr-2", indentClass)}>
      <p className="mb-0.5 flex items-center gap-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
        <ListTreeIcon className="size-3" strokeWidth={1.75} aria-hidden="true" />
        索引
      </p>
      {indexes.map((index) => (
        <p
          key={index.name}
          title={`${index.indexType} (${index.columns.join(", ")})`}
          className="truncate py-0.5 text-[11px] text-muted-foreground"
        >
          <span className="font-medium text-foreground/90">{index.name}</span>{" "}
          <span className="font-mono text-[10px]">
            ({index.columns.join(", ")})
          </span>
          {index.unique && (
            <Badge variant="info" size="xs" className="ml-1">
              {index.indexType === "PRIMARY" ? "主键" : "唯一"}
            </Badge>
          )}
        </p>
      ))}
    </div>
  );
}

function ConstraintTreeList({
  constraints,
  indentClass,
}: {
  constraints: ConstraintMeta[];
  indentClass: string;
}) {
  if (constraints.length === 0) return null;
  return (
    <div className={cn("py-1 pr-2 pb-1.5", indentClass)}>
      <p className="mb-0.5 flex items-center gap-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
        <ShieldCheckIcon
          className="size-3"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        约束
      </p>
      {constraints.map((constraint) => (
        <p
          key={constraint.name}
          title={constraint.reference ?? undefined}
          className="flex items-center gap-1 truncate py-0.5 text-[11px] text-muted-foreground"
        >
          {constraint.constraintType === "FOREIGN KEY" && (
            <Link2Icon
              className="size-3 shrink-0 text-primary-accent"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
          <span className="truncate font-medium text-foreground/90">
            {constraint.name}
          </span>
          <Badge variant="muted" size="xs">
            {constraint.constraintType}
          </Badge>
          <span className="truncate font-mono text-[10px]">
            ({constraint.columns.join(", ")})
            {constraint.constraintType === "FOREIGN KEY" && constraint.reference
              ? ` → ${constraint.reference}`
              : ""}
          </span>
        </p>
      ))}
    </div>
  );
}

/** 展开表下的表级触发器节点列表（R5） */
function TriggerTreeList({
  triggers,
  indentClass,
}: {
  triggers: TriggerMeta[];
  indentClass: string;
}) {
  if (triggers.length === 0) return null;
  return (
    <div className={cn("py-1 pr-2 pb-1.5", indentClass)}>
      <p className="mb-0.5 flex items-center gap-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
        <ZapIcon className="size-3" strokeWidth={1.75} aria-hidden="true" />
        触发器
      </p>
      {triggers.map((trigger) => (
        <p
          key={trigger.name}
          title={trigger.statement || `${trigger.timing} ${trigger.event}`}
          className="flex items-center gap-1 truncate py-0.5 text-[11px] text-muted-foreground"
        >
          <span className="truncate font-medium text-foreground/90">
            {trigger.name}
          </span>
          <Badge variant="muted" size="xs" className="shrink-0 font-mono">
            {trigger.timing} {trigger.event}
          </Badge>
        </p>
      ))}
    </div>
  );
}
