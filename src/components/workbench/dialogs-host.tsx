"use client";

import { BackupDialog } from "@/components/backup-dialog";
import { CloneTableDialog } from "@/components/clone-table-dialog";
import { CreateTableDialog } from "@/components/create-table-dialog";
import { SnippetParamDialog } from "@/components/snippet-param-dialog";
import type { SqlSnippet } from "@/lib/api/snippets";
import type { StoredConnection } from "@/lib/tauri-api";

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
  snippetParamTarget: { snippet: SqlSnippet; params: string[] } | null;
  onCloseSnippetParam: () => void;
  onBlockedMessage: (msg: string) => void;
}

/**
 * 工作台附属弹窗统一宿主：集中托管建表、克隆表、官方备份与收藏填参弹窗，
 * 严格区分侧栏选库目标（建表/备份）与当前表绑定目标（克隆表），避免跨库串台。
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

      <SnippetParamDialog
        snippet={snippetParamTarget?.snippet ?? null}
        params={snippetParamTarget?.params ?? []}
        onClose={onCloseSnippetParam}
        onBlockedMessage={onBlockedMessage}
      />
    </>
  );
}
