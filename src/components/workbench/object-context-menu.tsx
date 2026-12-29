"use client";

import type { ReactNode } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardCopyIcon,
  Code2Icon,
  Columns3Icon,
  CopyIcon,
  DatabaseIcon,
  FilterIcon,
  FilePlus2Icon,
  LayersIcon,
  ListTreeIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Table2Icon,
} from "lucide-react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

/** 数据库节点右键菜单属性 */
export interface DatabaseContextMenuProps {
  database: string;
  isActive: boolean;
  isExpanded: boolean;
  readOnly: boolean;
  canCreateTable: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
  onCreateTable: () => void;
  onNewQuery: () => void;
  onRefresh: () => void;
  onCopyName: () => void;
  children: ReactNode;
}

/** 数据库节点右键菜单：设为当前、展开/收起、新建表、新建查询、刷新与复制名称。 */
export function DatabaseContextMenu({
  database,
  isActive,
  isExpanded,
  readOnly,
  canCreateTable,
  onSelect,
  onToggleExpand,
  onCreateTable,
  onNewQuery,
  onRefresh,
  onCopyName,
  children,
}: DatabaseContextMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem disabled={isActive} onSelect={onSelect}>
          <DatabaseIcon className="size-3.5" strokeWidth={1.75} />
          <span>设为当前数据库</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggleExpand}>
          {isExpanded ? (
            <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
          ) : (
            <ChevronRightIcon className="size-3.5" strokeWidth={1.75} />
          )}
          <span>{isExpanded ? "收起" : "展开"}</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={readOnly || !canCreateTable}
          onSelect={onCreateTable}
        >
          <PlusIcon className="size-3.5" strokeWidth={1.75} />
          <span>新建表…</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onNewQuery}>
          <FilePlus2Icon className="size-3.5" strokeWidth={1.75} />
          <span>新建查询</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onRefresh}>
          <RefreshCwIcon className="size-3.5" strokeWidth={1.75} />
          <span>刷新</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCopyName} title={`复制 ${database}`}>
          <ClipboardCopyIcon className="size-3.5" strokeWidth={1.75} />
          <span>复制名称</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** PostgreSQL Schema 节点右键菜单属性 */
export interface SchemaContextMenuProps {
  schema: string;
  isActive: boolean;
  isExpanded: boolean;
  readOnly: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
  onCreateTable: () => void;
  onNewQuery: () => void;
  onRefresh: () => void;
  onCopyName: () => void;
  children: ReactNode;
}

/** PostgreSQL Schema 节点右键菜单：设为当前、展开/收起、新建表、新建查询、刷新与复制名称。 */
export function SchemaContextMenu({
  schema,
  isActive,
  isExpanded,
  readOnly,
  onSelect,
  onToggleExpand,
  onCreateTable,
  onNewQuery,
  onRefresh,
  onCopyName,
  children,
}: SchemaContextMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem disabled={isActive} onSelect={onSelect}>
          <LayersIcon className="size-3.5" strokeWidth={1.75} />
          <span>设为当前 Schema</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggleExpand}>
          {isExpanded ? (
            <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
          ) : (
            <ChevronRightIcon className="size-3.5" strokeWidth={1.75} />
          )}
          <span>{isExpanded ? "收起" : "展开"}</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={readOnly} onSelect={onCreateTable}>
          <PlusIcon className="size-3.5" strokeWidth={1.75} />
          <span>新建表…</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onNewQuery}>
          <FilePlus2Icon className="size-3.5" strokeWidth={1.75} />
          <span>新建查询</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onRefresh}>
          <RefreshCwIcon className="size-3.5" strokeWidth={1.75} />
          <span>刷新</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCopyName} title={`复制 ${schema}`}>
          <ClipboardCopyIcon className="size-3.5" strokeWidth={1.75} />
          <span>复制名称</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 表 / 视图节点右键菜单属性 */
export interface TableContextMenuProps {
  table: string;
  isView: boolean;
  isExpanded: boolean;
  readOnly: boolean;
  onBrowse: () => void;
  onGenerateSelect: () => void;
  onToggleColumns: () => void;
  onAlterTable?: () => void;
  onDesignIndexes?: () => void;
  onCloneTable?: () => void;
  onCopyName: () => void;
  children: ReactNode;
}

/** 表 / 视图节点右键菜单：浏览、生成 SELECT、展开/收起列，以及 BASE TABLE 专属结构变更入口。 */
export function TableContextMenu({
  table,
  isView,
  isExpanded,
  readOnly,
  onBrowse,
  onGenerateSelect,
  onToggleColumns,
  onAlterTable,
  onDesignIndexes,
  onCloneTable,
  onCopyName,
  children,
}: TableContextMenuProps) {
  const canMutateTable = !isView && !readOnly;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={onBrowse}>
          <Table2Icon className="size-3.5" strokeWidth={1.75} />
          <span>浏览数据</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onGenerateSelect}>
          <Code2Icon className="size-3.5" strokeWidth={1.75} />
          <span>生成 SELECT 查询</span>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onToggleColumns}>
          <Columns3Icon className="size-3.5" strokeWidth={1.75} />
          <span>{isExpanded ? "收起列" : "展开列"}</span>
        </ContextMenuItem>

        {canMutateTable && (
          <>
            <ContextMenuSeparator />
            {onAlterTable && (
              <ContextMenuItem onSelect={onAlterTable}>
                <PencilIcon className="size-3.5" strokeWidth={1.75} />
                <span>修改表结构…</span>
              </ContextMenuItem>
            )}
            {onDesignIndexes && (
              <ContextMenuItem onSelect={onDesignIndexes}>
                <ListTreeIcon className="size-3.5" strokeWidth={1.75} />
                <span>设计索引…</span>
              </ContextMenuItem>
            )}
            {onCloneTable && (
              <ContextMenuItem onSelect={onCloneTable}>
                <CopyIcon className="size-3.5" strokeWidth={1.75} />
                <span>复制为新表…</span>
              </ContextMenuItem>
            )}
          </>
        )}

        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onCopyName} title={`复制 ${table}`}>
          <ClipboardCopyIcon className="size-3.5" strokeWidth={1.75} />
          <span>复制表名</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** 列节点右键菜单属性 */
export interface ColumnContextMenuProps {
  column: string;
  onFilterBrowse: () => void;
  onCopyName: () => void;
  children: ReactNode;
}

/** 列节点右键菜单：按该列筛选浏览与复制列名。 */
export function ColumnContextMenu({
  column,
  onFilterBrowse,
  onCopyName,
  children,
}: ColumnContextMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={onFilterBrowse}>
          <FilterIcon className="size-3.5" strokeWidth={1.75} />
          <span>按该列筛选浏览</span>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={onCopyName} title={`复制 ${column}`}>
          <ClipboardCopyIcon className="size-3.5" strokeWidth={1.75} />
          <span>复制列名</span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
