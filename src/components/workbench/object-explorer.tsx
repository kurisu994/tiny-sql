"use client";

import { useState } from "react";
import {
  ChevronRightIcon,
  CopyIcon,
  DatabaseBackupIcon,
  DatabaseIcon,
  LayersIcon,
  PlusIcon,
  RefreshCwIcon,
  UploadIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DatabaseContextMenu,
  SchemaContextMenu,
} from "@/components/workbench/object-context-menu";
import { ObjectSearchBox } from "@/components/workbench/object-search-box";
import {
  TableTreeList,
  type ActiveTableScope,
  type TableActionTarget,
} from "@/components/workbench/object-tree-nodes";
import { isReadOnly } from "@/lib/connection-meta";
import type {
  ColumnMeta,
  ConstraintMeta,
  DatabaseMeta,
  IndexMeta,
  SchemaMeta,
  StoredConnection,
  TableMeta,
  TriggerMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/stores/session-store";

const EXPLORER_MIN_WIDTH = 216;
const EXPLORER_MAX_WIDTH = 420;
const EXPLORER_DEFAULT_WIDTH = 256;

export type { ActiveTableScope, TableActionTarget };

export interface ObjectExplorerProps {
  connection: StoredConnection;
  status: "idle" | "connecting" | "connected" | "error";
  databases: DatabaseMeta[];
  expandedDb: string | null;
  selectedDb: string | null;
  schemas: SchemaMeta[];
  expandedSchema: string | null;
  selectedSchema: string | null;
  tables: TableMeta[];
  expandedTable: string | null;
  tableColumns: ColumnMeta[];
  columnsByTable: Record<string, ColumnMeta[]>;
  indexesByTable: Record<string, IndexMeta[]>;
  constraintsByTable: Record<string, ConstraintMeta[]>;
  /** 可选表级触发器映射；缺省自动订阅 sessionStore.triggersByTable */
  triggersByTable?: Record<string, TriggerMeta[]>;
  loadingColumns: boolean;
  refreshingMetadata: boolean;
  loadingData: boolean;
  importingDump: boolean;
  errorMsg: string | null;
  activeTableScope: ActiveTableScope;
  hasSelectedTable: boolean;
  onSelectDb: (db: string) => Promise<void>;
  onToggleExpandedDb: (db: string) => void;
  onSelectSchema: (schema: string) => Promise<void>;
  onToggleExpandedSchema: (schema: string) => void;
  onToggleTableColumns: (table: string) => Promise<void>;
  onSelectTable: (
    table: string,
    target: { database: string; schema: string | null },
  ) => Promise<void>;
  onOpenCreateTable: (target?: { database: string; schema: string | null }) => void;
  onOpenCloneTable: (target?: TableActionTarget) => void;
  /** 对象树右键：新建查询 */
  onNewQuery?: () => void;
  /** 对象树右键：生成 SELECT 查询 */
  onGenerateSelect?: (target: TableActionTarget) => void;
  /** 对象树右键：修改表结构 */
  onAlterTable?: (target: TableActionTarget) => void;
  /** 对象树右键：设计索引 */
  onDesignIndexes?: (target: TableActionTarget) => void;
  /** 对象树右键：按列筛选浏览 */
  onFilterByColumn?: (target: TableActionTarget & { column: string }) => void;
  /** 对象树右键：复制对象名称 */
  onCopyObjectName?: (name: string, label: string) => void;
  onImportDump: () => void;
  onOpenBackup: () => void;
  onRefreshMetadata: () => void;
}

/**
 * Finder 风格可调宽数据库对象树侧栏（Apple HIG §3.3.1）：
 * - 顶部两行紧凑工具区：浮层化搜索框 + 5 项对象操作；
 * - 主体树区渲染数据库与 PostgreSQL Schema，表/列/索引/约束委托给 `TableTreeList`。
 */
export function ObjectExplorer({
  connection,
  status,
  databases,
  expandedDb,
  selectedDb,
  schemas,
  expandedSchema,
  selectedSchema,
  tables,
  expandedTable,
  tableColumns,
  columnsByTable,
  indexesByTable,
  constraintsByTable,
  triggersByTable,
  loadingColumns,
  refreshingMetadata,
  loadingData,
  importingDump,
  errorMsg,
  activeTableScope,
  hasSelectedTable,
  onSelectDb,
  onToggleExpandedDb,
  onSelectSchema,
  onToggleExpandedSchema,
  onToggleTableColumns,
  onSelectTable,
  onOpenCreateTable,
  onOpenCloneTable,
  onNewQuery,
  onGenerateSelect,
  onAlterTable,
  onDesignIndexes,
  onFilterByColumn,
  onCopyObjectName,
  onImportDump,
  onOpenBackup,
  onRefreshMetadata,
}: ObjectExplorerProps) {
  const [width, setWidth] = useState(EXPLORER_DEFAULT_WIDTH);
  const storeTriggersByTable = useSessionStore((s) => s.triggersByTable);
  const resolvedTriggersByTable = triggersByTable ?? storeTriggersByTable;

  const connected = status === "connected";
  const readOnly = isReadOnly(connection);
  const isPg = connection.driver === "postgresql";

  function locateTable(table: string) {
    if (expandedTable !== table) {
      void onToggleTableColumns(table);
    }
  }

  function startResize(event: React.MouseEvent) {
    event.preventDefault();
    const startX = event.clientX;
    const startW = width;
    const onMove = (e: MouseEvent) => {
      const next = Math.min(
        EXPLORER_MAX_WIDTH,
        Math.max(EXPLORER_MIN_WIDTH, startW + (e.clientX - startX)),
      );
      setWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  const expandedIndexes = expandedTable ? (indexesByTable[expandedTable] ?? []) : [];
  const expandedConstraints = expandedTable
    ? (constraintsByTable[expandedTable] ?? [])
    : [];
  const expandedTriggers = expandedTable
    ? (resolvedTriggersByTable[expandedTable] ?? [])
    : [];

  function copyName(name: string, label: string) {
    if (onCopyObjectName) {
      onCopyObjectName(name, label);
    } else {
      void navigator.clipboard?.writeText(name);
    }
  }

  function renderTableTree(databaseName: string, schemaName: string | null) {
    return (
      <TableTreeList
        tables={tables}
        loading={loadingData}
        loadingColumns={loadingColumns}
        expandedTable={expandedTable}
        columns={tableColumns}
        indexes={expandedIndexes}
        constraints={expandedConstraints}
        triggers={expandedTriggers}
        activeTableScope={activeTableScope}
        databaseName={databaseName}
        schemaName={schemaName}
        readOnly={readOnly}
        onToggleColumns={onToggleTableColumns}
        onSelectTable={onSelectTable}
        onGenerateSelect={onGenerateSelect}
        onAlterTable={onAlterTable}
        onDesignIndexes={onDesignIndexes}
        onCloneTable={(target) => onOpenCloneTable(target)}
        onFilterByColumn={onFilterByColumn}
        onCopyObjectName={copyName}
        indentClass="pl-4"
        columnIndentClass="pl-8"
      />
    );
  }

  return (
    <div className="relative flex min-h-0 shrink-0" style={{ width }}>
      <aside
        aria-label="数据库对象浏览器"
        className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar"
      >
        <div className="shrink-0 border-b border-sidebar-border px-2 pt-2 pb-1.5">
          {connected && (
            <ObjectSearchBox
              databases={databases}
              schemas={schemas}
              tables={tables}
              columnsByTable={columnsByTable}
              indexesByTable={indexesByTable}
              constraintsByTable={constraintsByTable}
              onSelectDb={onSelectDb}
              onSelectSchema={onSelectSchema}
              onLocateTable={locateTable}
            />
          )}

          <div className="flex min-w-0 items-center justify-between gap-1">
            <span className="min-w-0 flex-1 truncate pl-1 text-[11px] font-semibold tracking-wide text-muted-foreground">
              数据库对象
            </span>
            <div className="flex shrink-0 items-center gap-0.5">
              {[
                {
                  label: "新建表",
                  title: "新建表",
                  disabled:
                    readOnly || !connected || !selectedDb || (isPg && !selectedSchema),
                  onClick: () => onOpenCreateTable(),
                  icon: <PlusIcon className="size-3.5" strokeWidth={1.75} />,
                },
                {
                  label: "复制为新表",
                  title: "把当前表复制为同库新表",
                  disabled:
                    readOnly ||
                    !connected ||
                    !selectedDb ||
                    !hasSelectedTable ||
                    (isPg && !selectedSchema),
                  onClick: () => onOpenCloneTable(),
                  icon: <CopyIcon className="size-3.5" strokeWidth={1.75} />,
                },
                {
                  label: "导入 SQL",
                  title: importingDump
                    ? "正在导入 SQL dump"
                    : "导入 SQL dump 文件（流式逐条执行）",
                  disabled:
                    readOnly ||
                    !connected ||
                    !selectedDb ||
                    importingDump ||
                    (isPg && !selectedSchema),
                  onClick: onImportDump,
                  icon: (
                    <UploadIcon
                      className={cn("size-3.5", importingDump && "animate-pulse")}
                      strokeWidth={1.75}
                    />
                  ),
                },
                {
                  label: "官方备份",
                  title: "官方 mysqldump / pg_dump 备份与恢复",
                  disabled: !connected || !selectedDb,
                  onClick: onOpenBackup,
                  icon: (
                    <DatabaseBackupIcon className="size-3.5" strokeWidth={1.75} />
                  ),
                },
                {
                  label: "刷新数据库对象",
                  title: refreshingMetadata ? "正在刷新数据库对象" : "刷新数据库对象",
                  disabled: !connected || refreshingMetadata,
                  onClick: onRefreshMetadata,
                  icon: (
                    <RefreshCwIcon
                      className={cn(
                        "size-3.5",
                        refreshingMetadata && "animate-spin",
                      )}
                      strokeWidth={1.75}
                    />
                  ),
                },
              ].map((action) => (
                <button
                  key={action.label}
                  type="button"
                  onClick={action.onClick}
                  disabled={action.disabled}
                  aria-label={action.label}
                  title={action.title}
                  className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                >
                  {action.icon}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div
          role="tree"
          aria-label="数据库结构树"
          className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5"
        >
          {!connected && (
            <p className="px-2.5 py-3 text-xs text-muted-foreground">
              {status === "error"
                ? "连接失败，请检查上方链路诊断。"
                : "正在建立连接…"}
            </p>
          )}

          {connected && databases.length === 0 && !loadingData && (
            <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-xs text-muted-foreground">
              <span>{errorMsg ? "加载数据库对象失败" : "暂无可显示的数据库"}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={onRefreshMetadata}
              >
                重试
              </Button>
            </div>
          )}

          {connected &&
            databases.map((db) => {
              const isDbActive = selectedDb === db.name;
              const isDbExpanded = expandedDb === db.name;
              return (
                <div key={db.name} role="treeitem" aria-expanded={isDbExpanded}>
                  <DatabaseContextMenu
                    database={db.name}
                    isActive={isDbActive}
                    isExpanded={isDbExpanded}
                    readOnly={readOnly}
                    canCreateTable={!isPg || (isDbActive && Boolean(selectedSchema))}
                    onSelect={() => void onSelectDb(db.name)}
                    onToggleExpand={() => {
                      if (!isDbActive) {
                        void onSelectDb(db.name);
                      } else {
                        onToggleExpandedDb(db.name);
                      }
                    }}
                    onCreateTable={() => {
                      void (async () => {
                        if (!isDbActive) {
                          await onSelectDb(db.name);
                        }
                        onOpenCreateTable({
                          database: db.name,
                          schema: isPg ? selectedSchema : null,
                        });
                      })();
                    }}
                    onNewQuery={() => {
                      if (!isDbActive) {
                        void onSelectDb(db.name);
                      }
                      onNewQuery?.();
                    }}
                    onRefresh={onRefreshMetadata}
                    onCopyName={() => copyName(db.name, "数据库名")}
                  >
                    <div
                      className={cn(
                        "group relative flex min-w-0 items-center gap-1 rounded-lg px-1.5 py-1 text-[13px] transition-colors",
                        isDbActive
                          ? "bg-sidebar-accent font-medium text-sidebar-foreground"
                          : "text-sidebar-foreground/85 hover:bg-sidebar-accent/70",
                      )}
                    >
                      {isDbActive && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1 bottom-1 left-0 w-0.5 rounded-full bg-primary"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => onToggleExpandedDb(db.name)}
                        onDoubleClick={() => void onSelectDb(db.name)}
                        title={`${db.name}（单击展开，双击设为当前）`}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <ChevronRightIcon
                          className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-120",
                            isDbExpanded && "rotate-90",
                          )}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <DatabaseIcon
                          className={cn(
                            "size-3.5 shrink-0",
                            isDbActive
                              ? "text-primary-accent"
                              : "text-muted-foreground",
                          )}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate">{db.name}</span>
                      </button>
                      {db.temporary && (
                        <Badge variant="muted" size="xs">
                          临时
                        </Badge>
                      )}
                      {isPg && db.isCurrent && (
                        <Badge variant="success" size="xs">
                          当前
                        </Badge>
                      )}
                      {!isDbActive && (
                        <button
                          type="button"
                          onClick={() => void onSelectDb(db.name)}
                          title={`将 ${db.name} 设为当前数据库`}
                          className="hidden shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-background hover:text-foreground group-hover:inline-flex"
                        >
                          切换
                        </button>
                      )}
                    </div>
                  </DatabaseContextMenu>

                  {isDbExpanded &&
                    !isPg &&
                    db.temporary &&
                    !loadingData &&
                    tables.length === 0 && (
                      <p className="py-1 pr-2 pl-8 text-xs text-muted-foreground">
                        无临时表
                      </p>
                    )}
                  {isDbExpanded &&
                    !isPg &&
                    !(db.temporary && !loadingData && tables.length === 0) &&
                    renderTableTree(db.name, null)}

                  {isDbExpanded && isPg && (
                    <ul className="py-0.5 pl-3">
                      {schemas.length === 0 && (
                        <li className="px-2 py-1 text-xs text-muted-foreground">
                          {loadingData ? "加载中…" : "（无 Schema）"}
                        </li>
                      )}
                      {schemas.map((schema) => {
                        const isSchemaActive =
                          isDbActive && selectedSchema === schema.name;
                        const isSchemaExpanded = expandedSchema === schema.name;
                        return (
                          <li key={schema.name}>
                            <SchemaContextMenu
                              schema={schema.name}
                              isActive={isSchemaActive}
                              isExpanded={isSchemaExpanded}
                              readOnly={readOnly}
                              onSelect={() => void onSelectSchema(schema.name)}
                              onToggleExpand={() => {
                                if (!isSchemaActive) {
                                  void onSelectSchema(schema.name);
                                } else {
                                  onToggleExpandedSchema(schema.name);
                                }
                              }}
                              onCreateTable={() => {
                                void (async () => {
                                  if (!isSchemaActive) {
                                    await onSelectSchema(schema.name);
                                  }
                                  onOpenCreateTable({
                                    database: db.name,
                                    schema: schema.name,
                                  });
                                })();
                              }}
                              onNewQuery={() => {
                                if (!isSchemaActive) {
                                  void onSelectSchema(schema.name);
                                }
                                onNewQuery?.();
                              }}
                              onRefresh={onRefreshMetadata}
                              onCopyName={() => copyName(schema.name, "Schema 名")}
                            >
                              <div
                                className={cn(
                                  "group relative flex min-w-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs transition-colors",
                                  isSchemaActive
                                    ? "bg-sidebar-accent font-medium text-sidebar-foreground"
                                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70",
                                )}
                              >
                                <button
                                  type="button"
                                  onClick={() => onToggleExpandedSchema(schema.name)}
                                  onDoubleClick={() => void onSelectSchema(schema.name)}
                                  title={`${schema.name}（单击展开，双击设为当前 Schema）`}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                >
                                  <ChevronRightIcon
                                    className={cn(
                                      "size-3 shrink-0 text-muted-foreground transition-transform duration-120",
                                      isSchemaExpanded && "rotate-90",
                                    )}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                  <LayersIcon
                                    className={cn(
                                      "size-3.5 shrink-0",
                                      isSchemaActive
                                        ? "text-primary-accent"
                                        : "text-muted-foreground",
                                    )}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                  <span className="min-w-0 flex-1 truncate">
                                    {schema.name}
                                  </span>
                                </button>
                                {schema.isDefault && (
                                  <Badge variant="muted" size="xs">
                                    默认
                                  </Badge>
                                )}
                                {!isSchemaActive && (
                                  <button
                                    type="button"
                                    onClick={() => void onSelectSchema(schema.name)}
                                    title={`将 ${schema.name} 设为当前 Schema`}
                                    className="hidden shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-background hover:text-foreground group-hover:inline-flex"
                                  >
                                    切换
                                  </button>
                                )}
                              </div>
                            </SchemaContextMenu>
                            {isSchemaExpanded &&
                              renderTableTree(db.name, schema.name)}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
        </div>
      </aside>

      {/* 右侧拖拽调宽分隔条（命中热区 12px，支持键盘与双击复位） */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="拖拽调整对象树侧栏宽度"
        aria-valuemin={EXPLORER_MIN_WIDTH}
        aria-valuemax={EXPLORER_MAX_WIDTH}
        aria-valuenow={width}
        title="拖拽调整宽度，双击恢复默认"
        onMouseDown={startResize}
        onDoubleClick={() => setWidth(EXPLORER_DEFAULT_WIDTH)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            setWidth((w) => Math.max(EXPLORER_MIN_WIDTH, w - 16));
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            setWidth((w) => Math.min(EXPLORER_MAX_WIDTH, w + 16));
          }
        }}
        className="group absolute top-0 -right-1.5 bottom-0 z-10 flex w-3 cursor-col-resize items-center justify-center outline-none"
      >
        <span className="h-full w-0.5 bg-transparent transition-colors group-hover:bg-primary-accent/55 group-focus-visible:bg-primary-accent" />
      </div>
    </div>
  );
}
