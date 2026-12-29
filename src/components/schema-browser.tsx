"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { CompareView } from "@/components/compare-view";
import { ErView } from "@/components/er-view";
import { PrivilegeView } from "@/components/privilege-view";
import {
  APP_SHORTCUTS,
  hasActiveModalLayer,
  matchesShortcut,
} from "@/components/shared/shortcut-manager";
import { TopologyGraph } from "@/components/topology-graph";
import { WorkbenchDialogsHost } from "@/components/workbench/dialogs-host";
import {
  ObjectExplorer,
  type TableActionTarget,
} from "@/components/workbench/object-explorer";
import { QueryPane } from "@/components/workbench/query-pane";
import { TabStrip } from "@/components/workbench/tab-strip";
import {
  useWorkbenchActions,
  type EditorSelectionState,
} from "@/components/workbench/use-workbench-actions";
import { WorkspaceToolbar } from "@/components/workbench/workspace-toolbar";
import { buildAiTableSchemas, summarizeExplainNodes } from "@/lib/ai-context";
import type { AiAssistMode } from "@/lib/api/ai";
import type { SqlSnippet } from "@/lib/api/snippets";
import { isReadOnly } from "@/lib/connection-meta";
import { buildSelectPreviewSql } from "@/lib/session-ux-helpers";
import type { StoredConnection } from "@/lib/tauri-api";
import { selectActiveTab, useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

/**
 * 已连接后的查询工作台薄壳（Apple HIG 重构版）：
 * - 负责状态编排与全局快捷键安全分发（`shortcut-manager`）；
 * - 命令流由 `useWorkbenchActions` 管理，界面渲染委托给 `src/components/workbench/*` 子组件。
 */
export function SchemaBrowser({ connection }: { connection: StoredConnection }) {
  const {
    status,
    runtimeSessionId,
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
    loadingColumns,
    refreshingMetadata,
    loadingData,
    tabs,
    activeTabId,
    hopStatuses,
    databaseRtt,
    lostHops,
    errorMsg,
    pendingDbSwitch,
    selectDb,
    toggleExpandedDb,
    selectSchema,
    toggleExpandedSchema,
    toggleTableColumns,
    refreshMetadata,
    selectTable,
    openFilteredBrowse,
    cancelConnect,
    newTab,
    duplicateTab,
    setActiveTab,
    setSqlText,
    cancelQuery,
    beginTransaction,
    commitTransaction,
    rollbackTransaction,
    workspace,
    setWorkspace,
  } = useSessionStore();

  const aiEnabled = useSettingsStore((s) => s.aiEnabled);
  const activeTab = selectActiveTab({ tabs, activeTabId });
  const editorSelection = useRef<EditorSelectionState>({
    cursor: 0,
    from: 0,
    to: 0,
  });

  const actions = useWorkbenchActions(connection, editorSelection);

  const [schemaSidebarCollapsed, setSchemaSidebarCollapsed] = useState(false);
  const [snippetParamTarget, setSnippetParamTarget] = useState<{
    snippet: SqlSnippet;
    params: string[];
  } | null>(null);
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneTargetOverride, setCloneTargetOverride] =
    useState<TableActionTarget | null>(null);
  const [alterTableTarget, setAlterTableTarget] =
    useState<TableActionTarget | null>(null);
  const [indexDesignerTarget, setIndexDesignerTarget] =
    useState<TableActionTarget | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMode, setAiMode] = useState<AiAssistMode>("generate");

  const connected = status === "connected";
  const readOnly = isReadOnly(connection);

  // 全局工作台快捷键：严格通过 shortcut-manager 四修饰键校验 + 模态层让位，
  // 确保 ⌥⌘S / ⌥⌘B 侧栏切换绝不会误触发 ⌘S 保存 SQL。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (hasActiveModalLayer()) return;

      if (matchesShortcut(event, APP_SHORTCUTS.toggleConnectionSidebar)) {
        event.preventDefault();
        const current = useSettingsStore.getState().sidebarCollapsed;
        useSettingsStore.getState().update({ sidebarCollapsed: !current });
        return;
      }

      if (
        matchesShortcut(event, APP_SHORTCUTS.toggleSchemaSidebar) ||
        matchesShortcut(event, APP_SHORTCUTS.toggleSchemaSidebarAlt)
      ) {
        event.preventDefault();
        setSchemaSidebarCollapsed((prev) => !prev);
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.saveSql)) {
        event.preventDefault();
        const state = useSessionStore.getState();
        const tab = selectActiveTab({
          tabs: state.tabs,
          activeTabId: state.activeTabId,
        });
        if (tab && !tab.browse) {
          void actions.latestRef.current.saveSqlTab(tab, false);
        }
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.saveSqlAs)) {
        event.preventDefault();
        const state = useSessionStore.getState();
        const tab = selectActiveTab({
          tabs: state.tabs,
          activeTabId: state.activeTabId,
        });
        if (tab && !tab.browse) {
          void actions.latestRef.current.saveSqlTab(tab, true);
        }
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.openSql)) {
        event.preventDefault();
        void actions.latestRef.current.openFileDialog();
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.newTab)) {
        const state = useSessionStore.getState();
        if (state.status === "connected" && state.workspace === "browse") {
          event.preventDefault();
          state.newTab();
        }
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.closeTab)) {
        const state = useSessionStore.getState();
        if (state.workspace !== "browse") return;
        const tab = selectActiveTab({
          tabs: state.tabs,
          activeTabId: state.activeTabId,
        });
        if (tab) {
          event.preventDefault();
          void actions.latestRef.current.closeTabWithConfirm(tab);
        }
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions.latestRef]);

  const sqlNamespaces = useMemo(
    () =>
      connection.driver === "postgresql"
        ? schemas.map((schema) => schema.name)
        : databases.map((database) => database.name),
    [connection.driver, databases, schemas],
  );

  const aiTables = useMemo(
    () =>
      aiEnabled
        ? buildAiTableSchemas({
            tables,
            columnsByTable,
            constraintsByTable,
            selectedTable: activeTab?.selectedTable ?? null,
            currentSql: activeTab?.sqlText ?? "",
          })
        : [],
    [
      aiEnabled,
      tables,
      columnsByTable,
      constraintsByTable,
      activeTab?.selectedTable,
      activeTab?.sqlText,
    ],
  );

  const explainSummary = useMemo(
    () => (actions.explainTree ? summarizeExplainNodes(actions.explainTree) : null),
    [actions.explainTree],
  );

  const activeTableScope = {
    database: activeTab?.browse?.database ?? selectedDb,
    schema:
      connection.driver === "postgresql"
        ? (activeTab?.browse?.schema ?? selectedSchema)
        : null,
    table: activeTab?.browse?.table ?? activeTab?.selectedTable ?? null,
  };

  function copyObjectName(name: string, label: string) {
    void navigator.clipboard?.writeText(name).catch(() => {});
    actions.setStatusNotice({ text: `已复制${label}：${name}`, tone: "info" });
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <WorkspaceToolbar
        connection={connection}
        status={status}
        runtimeSessionId={runtimeSessionId}
        selectedDb={activeTableScope.database}
        selectedSchema={activeTableScope.schema}
        activeTable={activeTableScope.table}
        databaseRtt={databaseRtt}
        workspace={workspace}
        onWorkspaceChange={setWorkspace}
        schemaSidebarCollapsed={schemaSidebarCollapsed}
        onToggleSchemaSidebar={() => setSchemaSidebarCollapsed((v) => !v)}
        lostHops={lostHops}
        errorMsg={errorMsg}
        pendingDbSwitch={pendingDbSwitch}
        onReconnect={() => void actions.handleReconnect()}
        onDisconnect={() => void actions.handleDisconnect()}
        onCancelConnect={() => void cancelConnect()}
        onSwitchDatabase={() => void actions.handleSwitchDatabase()}
      />

      <TopologyGraph
        collapsible
        connection={connection}
        sessionStatus={status}
        hopStatuses={hopStatuses}
        databaseRtt={databaseRtt}
      />

      {workspace === "compare" ? (
        <CompareView />
      ) : workspace === "er" ? (
        <ErView />
      ) : workspace === "privilege" ? (
        <PrivilegeView />
      ) : (
        <div className="flex min-h-0 flex-1">
          {!schemaSidebarCollapsed && (
            <ObjectExplorer
              connection={connection}
              status={status}
              databases={databases}
              expandedDb={expandedDb}
              selectedDb={selectedDb}
              schemas={schemas}
              expandedSchema={expandedSchema}
              selectedSchema={selectedSchema}
              tables={tables}
              expandedTable={expandedTable}
              tableColumns={tableColumns}
              columnsByTable={columnsByTable}
              indexesByTable={indexesByTable}
              constraintsByTable={constraintsByTable}
              loadingColumns={loadingColumns}
              refreshingMetadata={refreshingMetadata}
              loadingData={loadingData}
              importingDump={actions.importingDump}
              errorMsg={errorMsg}
              activeTableScope={activeTableScope}
              hasSelectedTable={Boolean(activeTableScope.table)}
              onSelectDb={selectDb}
              onToggleExpandedDb={toggleExpandedDb}
              onSelectSchema={selectSchema}
              onToggleExpandedSchema={toggleExpandedSchema}
              onToggleTableColumns={toggleTableColumns}
              onSelectTable={(table, target) => selectTable(table, target)}
              onOpenCreateTable={() => setCreateTableOpen(true)}
              onOpenCloneTable={(target) => {
                setCloneTargetOverride(target ?? null);
                setCloneOpen(true);
              }}
              onNewQuery={() => newTab()}
              onGenerateSelect={(target) =>
                newTab(buildSelectPreviewSql(connection.driver, target))
              }
              onAlterTable={(target) => setAlterTableTarget(target)}
              onDesignIndexes={(target) => setIndexDesignerTarget(target)}
              onFilterByColumn={(target) =>
                void openFilteredBrowse(
                  target.table,
                  [{ column: target.column, op: "isNotNull", value: "" }],
                  { database: target.database, schema: target.schema },
                )
              }
              onCopyObjectName={copyObjectName}
              onImportDump={() => void actions.importDump()}
              onOpenBackup={() => setBackupOpen(true)}
              onRefreshMetadata={() => void refreshMetadata()}
            />
          )}

          <section className="flex min-w-0 flex-1 flex-col">
            <TabStrip
              connection={connection}
              connected={connected}
              tabs={tabs}
              activeTabId={activeTabId}
              activeTab={activeTab}
              onSelectTab={setActiveTab}
              onNewTab={() => newTab()}
              onDuplicateTab={duplicateTab}
              onCloseTab={(tab) => void actions.closeTabWithConfirm(tab)}
              onCloseOtherTabs={(tab) =>
                void actions.closeTabsBatchWithConfirm("others", tab)
              }
              onCloseTabsToRight={(tab) =>
                void actions.closeTabsBatchWithConfirm("right", tab)
              }
              onOpenFileDialog={() => void actions.openFileDialog()}
              onOpenRecentFile={(path) => void actions.openRecentFile(path)}
              onSaveTab={(tab, saveAs) => void actions.saveSqlTab(tab, saveAs)}
              onPickHistorySql={(sql) => void actions.handlePickHistorySql(sql)}
              onOpenHistoryInNewTab={(sql) => newTab(sql)}
              onRequestSnippetParams={(snippet, params) =>
                setSnippetParamTarget({ snippet, params })
              }
              onBlockedMessage={(msg) =>
                actions.setStatusNotice({ text: msg, tone: "warning" })
              }
            />

            <QueryPane
              connection={connection}
              connected={connected}
              readOnly={readOnly}
              selectedDb={selectedDb}
              selectedSchema={selectedSchema}
              sqlNamespaces={sqlNamespaces}
              tables={tables}
              columnsByTable={columnsByTable}
              activeTab={activeTab}
              aiEnabled={aiEnabled}
              aiOpen={aiOpen}
              aiMode={aiMode}
              aiTables={aiTables}
              explainTree={actions.explainTree}
              explainTruncated={actions.explainTruncated}
              explainSummary={explainSummary}
              formatting={actions.formatting}
              exporting={actions.exporting}
              dumpImportProgress={actions.dumpImportProgress}
              onCancelImportDump={() => void actions.cancelImportDump()}
              statusNotice={actions.statusNotice}
              onDismissNotice={() => actions.setStatusNotice(null)}
              onSqlChange={setSqlText}
              onSelectionChange={(selection) => {
                editorSelection.current = selection;
              }}
              onRunCurrent={() => void actions.runSql("current")}
              onRunAll={() => void actions.runSql("all")}
              onCancel={() => void cancelQuery()}
              onFormat={() => void actions.formatSql()}
              onExplain={(analyze) => void actions.runExplain(analyze)}
              onCloseExplain={actions.clearExplain}
              onOpenAi={(mode) => {
                setAiMode(mode);
                setAiOpen(true);
              }}
              onToggleAi={() => {
                setAiMode("generate");
                setAiOpen((prev) => !prev);
              }}
              onAiModeChange={setAiMode}
              onCloseAi={() => setAiOpen(false)}
              onBeginTransaction={() => void beginTransaction()}
              onCommitTransaction={() => void commitTransaction()}
              onRollbackTransaction={() => void rollbackTransaction()}
              onExport={(format) => void actions.exportResult(format)}
            />
          </section>
        </div>
      )}

      <WorkbenchDialogsHost
        connection={connection}
        selectedDb={selectedDb}
        selectedSchema={selectedSchema}
        cloneTarget={cloneTargetOverride ?? activeTableScope}
        createTableOpen={createTableOpen}
        onCreateTableOpenChange={setCreateTableOpen}
        cloneOpen={cloneOpen}
        onCloneOpenChange={(open) => {
          setCloneOpen(open);
          if (!open) setCloneTargetOverride(null);
        }}
        backupOpen={backupOpen}
        onBackupOpenChange={setBackupOpen}
        alterTableTarget={alterTableTarget}
        onCloseAlterTable={() => setAlterTableTarget(null)}
        indexDesignerTarget={indexDesignerTarget}
        onCloseIndexDesigner={() => setIndexDesignerTarget(null)}
        snippetParamTarget={snippetParamTarget}
        onCloseSnippetParam={() => setSnippetParamTarget(null)}
        onBlockedMessage={(msg) =>
          actions.setStatusNotice({ text: msg, tone: "warning" })
        }
      />
    </div>
  );
}

export { ResultTable } from "@/components/result-table";
