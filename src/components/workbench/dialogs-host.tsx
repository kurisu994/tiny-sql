"use client";

import { useEffect, useRef, useState } from "react";

import { AlterTableDialog } from "@/components/alter-table-dialog";
import { BackupDialog } from "@/components/backup-dialog";
import { CloneTableDialog } from "@/components/clone-table-dialog";
import { CreateTableDialog } from "@/components/create-table-dialog";
import { IndexDesignerDialog } from "@/components/index-designer-dialog";
import { SnippetParamDialog } from "@/components/snippet-param-dialog";
import type { TableActionTarget } from "@/components/workbench/object-tree-nodes";
import type { SqlSnippet } from "@/lib/api/snippets";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type IndexMeta,
  type StoredConnection,
} from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

export interface WorkbenchDialogsHostProps {
  connection: StoredConnection;
  /** 侧栏当前选中的数据库（供新建表与官方备份使用，不受其他库浏览 Tab 干扰） */
  selectedDb: string | null;
  /** 侧栏当前选中的 PostgreSQL Schema（供新建表与官方备份使用） */
  selectedSchema: string | null;
  /** 当前活跃表目标（供复制为新表使用，强绑定源表所属库与 Schema） */
  cloneTarget: {
    database: string | null;
    schema: string | null;
    table: string | null;
  };
  createTableOpen: boolean;
  onCreateTableOpenChange: (open: boolean) => void;
  cloneOpen: boolean;
  onCloneOpenChange: (open: boolean) => void;
  backupOpen: boolean;
  onBackupOpenChange: (open: boolean) => void;
  /** 对象树右键触发的修改表结构目标（非空时加载结构并展示 AlterTableDialog） */
  alterTableTarget?: TableActionTarget | null;
  onCloseAlterTable?: () => void;
  /** 对象树右键触发的索引设计器目标（非空时加载结构并展示 IndexDesignerDialog） */
  indexDesignerTarget?: TableActionTarget | null;
  onCloseIndexDesigner?: () => void;
  snippetParamTarget: { snippet: SqlSnippet; params: string[] } | null;
  onCloseSnippetParam: () => void;
  onBlockedMessage: (msg: string) => void;
}

/**
 * 工作台附属弹窗统一宿主：集中托管建表、克隆表、改表、索引设计、官方备份与收藏填参弹窗，
 * 严格区分侧栏选库目标（建表/备份）与当前表绑定目标（克隆表/改表/索引），避免跨库串台。
 */
export function WorkbenchDialogsHost({
  connection,
  selectedDb,
  selectedSchema,
  cloneTarget,
  createTableOpen,
  onCreateTableOpenChange,
  cloneOpen,
  onCloneOpenChange,
  backupOpen,
  onBackupOpenChange,
  alterTableTarget = null,
  onCloseAlterTable,
  indexDesignerTarget = null,
  onCloseIndexDesigner,
  snippetParamTarget,
  onCloseSnippetParam,
  onBlockedMessage,
}: WorkbenchDialogsHostProps) {
  const isPg = connection.driver === "postgresql";
  const effectiveSelectedSchema = isPg ? selectedSchema : null;
  const effectiveCloneSchema = isPg ? cloneTarget.schema : null;
  const backupTable =
    cloneTarget.table &&
    cloneTarget.database === selectedDb &&
    effectiveCloneSchema === effectiveSelectedSchema
      ? cloneTarget.table
      : null;

  return (
    <>
      {selectedDb && (
        <CreateTableDialog
          open={createTableOpen}
          driver={connection.driver}
          database={selectedDb}
          schema={effectiveSelectedSchema}
          onOpenChange={onCreateTableOpenChange}
        />
      )}

      {cloneTarget.database && cloneTarget.table && (
        <CloneTableDialog
          open={cloneOpen}
          connection={connection}
          database={cloneTarget.database}
          schema={effectiveCloneSchema}
          sourceTable={cloneTarget.table}
          onOpenChange={onCloneOpenChange}
        />
      )}

      {selectedDb && (
        <BackupDialog
          open={backupOpen}
          connectionId={connection.id}
          driver={connection.driver}
          database={selectedDb}
          schema={effectiveSelectedSchema}
          table={backupTable}
          onOpenChange={onBackupOpenChange}
        />
      )}

      {alterTableTarget && onCloseAlterTable && (
        <TableStructureDialogBridge
          mode="alter"
          connection={connection}
          target={alterTableTarget}
          onClose={onCloseAlterTable}
          onError={onBlockedMessage}
        />
      )}

      {indexDesignerTarget && onCloseIndexDesigner && (
        <TableStructureDialogBridge
          mode="index"
          connection={connection}
          target={indexDesignerTarget}
          onClose={onCloseIndexDesigner}
          onError={onBlockedMessage}
        />
      )}

      <SnippetParamDialog
        snippet={snippetParamTarget?.snippet ?? null}
        params={snippetParamTarget?.params ?? []}
        onClose={onCloseSnippetParam}
        onBlockedMessage={onBlockedMessage}
      />
    </>
  );
}

/** 按需拉取目标表最新列与索引元数据，再挂载 AlterTableDialog / IndexDesignerDialog。 */
function TableStructureDialogBridge({
  mode,
  connection,
  target,
  onClose,
  onError,
}: {
  mode: "alter" | "index";
  connection: StoredConnection;
  target: TableActionTarget;
  onClose: () => void;
  onError: (msg: string) => void;
}) {
  const [loaded, setLoaded] = useState<{
    columns: ColumnMeta[];
    indexes: IndexMeta[];
  } | null>(null);
  const callbacksRef = useRef({ onClose, onError });
  callbacksRef.current = { onClose, onError };
  const effectiveSchema =
    connection.driver === "postgresql" ? target.schema : null;

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    void (async () => {
      try {
        const columns = await dbApi.listColumns(
          connection.id,
          target.database,
          effectiveSchema,
          target.table,
        );
        const indexes =
          mode === "index"
            ? await dbApi.listIndexes(
                connection.id,
                target.database,
                effectiveSchema,
                target.table,
              )
            : [];
        if (cancelled) return;
        setLoaded({
          columns: Array.isArray(columns) ? columns : [],
          indexes: Array.isArray(indexes) ? indexes : [],
        });
      } catch (e) {
        if (cancelled) return;
        callbacksRef.current.onError(translateError(e));
        callbacksRef.current.onClose();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    connection.id,
    effectiveSchema,
    mode,
    target.database,
    target.table,
  ]);

  if (!loaded) return null;

  const handleApplied = async () => {
    await useSessionStore.getState().refreshMetadata();
  };

  if (mode === "alter") {
    return (
      <AlterTableDialog
        open={true}
        driver={connection.driver}
        database={target.database}
        schema={effectiveSchema}
        table={target.table}
        original={loaded.columns}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onApplied={handleApplied}
      />
    );
  }

  return (
    <IndexDesignerDialog
      open={true}
      driver={connection.driver}
      database={target.database}
      schema={effectiveSchema}
      table={target.table}
      columns={loaded.columns}
      indexes={loaded.indexes}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onApplied={handleApplied}
    />
  );
}
