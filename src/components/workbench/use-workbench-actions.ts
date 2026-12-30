"use client";

import { useRef, useState, type MutableRefObject } from "react";

import { createOperationTarget } from "@/components/shared/operation-target";
import {
  confirmDiscardSessionChanges,
  confirmDiscardTabChanges,
  confirmDiscardTabsChanges,
} from "@/components/shared/unsaved-changes";
import type {
  DumpImportProgressState,
  WorkbenchStatusNotice,
} from "@/components/workbench/query-pane";
import { importDumpWithProgress } from "@/lib/api/dump-import";
import { pickSqlTabForSnippet } from "@/lib/command-palette";
import { connectionSafetyLine, isReadOnly } from "@/lib/connection-meta";
import { buildExplainTree, explainSql, type ExplainNode } from "@/lib/explain";
import { computeTabCloseBatch } from "@/lib/session-ux-helpers";
import { sqlToExecute } from "@/lib/sql-editor";
import { needsWriteConfirmation } from "@/lib/sql-guard";
import {
  dbApi,
  exportApi,
  translateError,
  type ExportFormat,
  type StoredConnection,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import {
  isTabDirty,
  selectActiveTab,
  useSessionStore,
  type QueryTab,
} from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

export interface EditorSelectionState {
  cursor: number;
  from: number;
  to: number;
}

/**
 * 工作台命令编排 Hook：集中封装 SQL 执行、EXPLAIN、格式化、导出、
 * 文件读写、SQL Dump 导入、历史安全回填与离开前脏状态守卫。
 *
 * 所有回调均从 `useSessionStore.getState()` 读取最新会话上下文，
 * 避免在全局快捷键监听或异步等待后出现闭包过期。
 */
export function useWorkbenchActions(
  connection: StoredConnection,
  editorSelection: MutableRefObject<EditorSelectionState>,
) {
  const [statusNotice, setStatusNotice] =
    useState<WorkbenchStatusNotice | null>(null);
  const [exporting, setExporting] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [importingDump, setImportingDump] = useState(false);
  const [dumpImportProgress, setDumpImportProgress] =
    useState<DumpImportProgressState | null>(null);
  const dumpImportQueryIdRef = useRef<string | null>(null);
  const [explainTree, setExplainTree] = useState<ExplainNode[] | null>(null);
  const [explainTruncated, setExplainTruncated] = useState(false);

  const readOnly = isReadOnly(connection);
  const safety = connectionSafetyLine(connection);

  function buildTarget(tab?: QueryTab | null) {
    const state = useSessionStore.getState();
    const targetTab =
      tab !== undefined
        ? tab
        : selectActiveTab({ tabs: state.tabs, activeTabId: state.activeTabId });
    return createOperationTarget(connection, {
      runtimeSessionId: state.runtimeSessionId,
      database: targetTab?.browse?.database ?? state.selectedDb,
      schema:
        connection.driver === "postgresql"
          ? (targetTab?.browse?.schema ?? state.selectedSchema)
          : null,
      table: targetTab?.browse?.table ?? targetTab?.selectedTable ?? null,
    });
  }

  /** 写操作确认：受设置项 confirmWrite 控制，但不影响应用只读硬拦截。 */
  async function confirmWriteOp(
    options: Parameters<ReturnType<typeof useConfirmStore.getState>["confirm"]>[0],
  ): Promise<boolean> {
    if (!useSettingsStore.getState().confirmWrite) return true;
    return useConfirmStore.getState().confirm(options);
  }

  function sqlForScope(scope: "current" | "all") {
    const state = useSessionStore.getState();
    const tab = selectActiveTab({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
    });
    const full = tab?.sqlText ?? "";
    if (scope === "all") return full.trim();
    const sel = editorSelection.current;
    return sqlToExecute(full, sel.cursor, sel.from, sel.to);
  }

  /** 导入 SQL dump（FR-252）：选文件 → 危险确认 → 流式逐条执行 */
  async function importDump() {
    const { selectedDb, selectedSchema, refreshMetadata } =
      useSessionStore.getState();
    if (!selectedDb) return;
    if (readOnly) {
      setStatusNotice({
        text: "该连接已设为应用只读，已拒绝导入。",
        tone: "warning",
      });
      return;
    }
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      title: "导入 SQL dump",
      filters: [{ name: "SQL", extensions: ["sql", "txt"] }],
      multiple: false,
    });
    if (typeof selected !== "string") return;

    const scopeLabel =
      connection.driver === "postgresql"
        ? (selectedSchema ?? "public")
        : selectedDb;
    const ok = await useConfirmStore.getState().confirm({
      title: "导入 SQL dump",
      message: `将在 ${scopeLabel} 范围逐条执行文件中的全部语句（含 DROP / CREATE / INSERT 等写操作）：\n\n${selected}\n\n失败即中止并报告语句序号。确定执行吗？`,
      target: buildTarget(null),
      confirmText: "执行",
      danger: true,
    });
    if (!ok) return;

    setStatusNotice(null);
    setImportingDump(true);
    const queryId =
      globalThis.crypto?.randomUUID?.() ??
      `dump_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    dumpImportQueryIdRef.current = queryId;
    setDumpImportProgress({
      queryId,
      executed: 0,
      bytesRead: 0,
      totalBytes: 0,
      percent: null,
    });
    try {
      const result = await importDumpWithProgress(
        connection.id,
        {
          database: selectedDb,
          schema: connection.driver === "postgresql" ? selectedSchema : null,
          path: selected,
          queryId,
        },
        (payload) => {
          const percent =
            payload.totalBytes > 0
              ? Math.min(
                  100,
                  Math.round((payload.bytesRead / payload.totalBytes) * 100),
                )
              : null;
          setDumpImportProgress({
            queryId: payload.queryId,
            executed: payload.executed,
            bytesRead: payload.bytesRead,
            totalBytes: payload.totalBytes,
            percent,
          });
        },
      );
      if (result.failedAt !== null) {
        setStatusNotice({
          text: `导入中止：第 ${result.failedAt} 条语句失败（已执行 ${result.executed} 条）`,
          tone: "warning",
        });
      } else {
        setStatusNotice({
          text: `导入完成：执行 ${result.executed} 条语句`,
          tone: "success",
        });
      }
      await refreshMetadata();
    } catch (e) {
      const errKey =
        typeof e === "string"
          ? e
          : typeof e === "object" && e !== null && "key" in e
            ? String(Reflect.get(e, "key"))
            : "";
      if (errKey === "error.driver.query_cancelled") {
        setStatusNotice({ text: "已取消 SQL 导入", tone: "info" });
      } else {
        setStatusNotice({ text: translateError(e), tone: "error" });
      }
    } finally {
      dumpImportQueryIdRef.current = null;
      setDumpImportProgress(null);
      setImportingDump(false);
    }
  }

  /** 取消正在进行的 SQL dump 流式导入（复用后端 db_query_cancel）。 */
  async function cancelImportDump() {
    const queryId = dumpImportQueryIdRef.current;
    if (!queryId) return;
    try {
      await dbApi.cancelQuery(queryId);
    } catch {
      // 取消失败不阻塞收尾，由导入 Promise 统一反馈状态
    }
  }

  /** 打开 SQL 文件对话框（FR-240） */
  async function openFileDialog() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      title: "打开 SQL 文件",
      filters: [{ name: "SQL", extensions: ["sql", "txt"] }],
      multiple: false,
    });
    if (typeof selected === "string") {
      const ok = await useSessionStore.getState().openSqlFileFromPath(selected);
      if (!ok) {
        setStatusNotice({ text: "文件不存在或无法读取", tone: "error" });
      } else {
        setStatusNotice({
          text: `已打开 ${selected.split("/").pop() ?? selected}`,
          tone: "info",
        });
      }
    }
  }

  /** 打开最近文件；失效时提示 */
  async function openRecentFile(path: string) {
    const ok = await useSessionStore.getState().openSqlFileFromPath(path);
    if (!ok) {
      setStatusNotice({
        text: "文件不存在或无法读取，已从最近文件移除",
        tone: "warning",
      });
    } else {
      setStatusNotice(null);
    }
  }

  /** 保存当前 tab 到 SQL 文件；外部修改冲突时先确认（FR-240） */
  async function saveSqlTab(tab: QueryTab, saveAs = false) {
    let path = tab.filePath;
    if (saveAs || !path) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const selected = await save({
        title: saveAs ? "另存为" : "保存 SQL 文件",
        defaultPath: `${tab.title.replace(/\.\w+$/, "")}.sql`,
        filters: [{ name: "SQL", extensions: ["sql"] }],
      });
      if (!selected) return;
      path = selected;
    }
    const { saveTabToFile } = useSessionStore.getState();
    const result = await saveTabToFile(tab.id, path);
    const filename = path.split("/").pop() ?? path;
    if (result === "conflict") {
      const ok = await useConfirmStore.getState().confirm({
        title: "覆盖外部修改",
        message: `「${filename}」已被外部修改，保存将覆盖外部改动。继续？`,
        confirmText: "覆盖保存",
        danger: true,
      });
      if (!ok) return;
      const retry = await saveTabToFile(tab.id, path, { force: true });
      setStatusNotice({
        text: retry === "saved" ? `已保存 ${filename}` : "保存失败",
        tone: retry === "saved" ? "success" : "error",
      });
      return;
    }
    setStatusNotice({
      text: result === "saved" ? `已保存 ${filename}` : "保存失败",
      tone: result === "saved" ? "success" : "error",
    });
  }

  /** 关闭单个 tab：经 `confirmDiscardTabChanges` 统一做脏状态与提交中保护（P0-06） */
  async function closeTabWithConfirm(tab: QueryTab) {
    // 总是从 store 读取最新 tab 快照，避免点击与 submitting 状态切换同帧时读到旧对象
    const latestTab =
      useSessionStore.getState().tabs.find((item) => item.id === tab.id) ?? tab;
    const ok = await confirmDiscardTabChanges(latestTab, {
      actionLabel: "关闭标签页",
      target: buildTarget(latestTab),
    });
    if (!ok) return;
    await useSessionStore.getState().closeTab(latestTab.id);
  }

  /** 批量关闭其他或右侧标签页：先对受影响脏标签走一次统一确认守卫 */
  async function closeTabsBatchWithConfirm(
    mode: "others" | "right",
    anchor: QueryTab,
  ) {
    const state = useSessionStore.getState();
    const affected = computeTabCloseBatch(state.tabs, mode, anchor.id);
    if (affected.length === 0) return;
    const ok = await confirmDiscardTabsChanges(affected, {
      actionLabel: mode === "others" ? "关闭其他标签页" : "关闭右侧标签页",
      target: buildTarget(anchor),
    });
    if (!ok) return;
    if (mode === "others") {
      await useSessionStore.getState().closeOtherTabs(anchor.id);
    } else {
      await useSessionStore.getState().closeTabsToRight(anchor.id);
    }
  }

  /** 重连前检查未提交变更 / 在途提交 */
  async function handleReconnect() {
    const state = useSessionStore.getState();
    const ok = await confirmDiscardSessionChanges(state.tabs, {
      actionLabel: "重新连接",
      target: buildTarget(),
    });
    if (!ok) return;
    await state.reconnect(connection);
  }

  /** 断开连接前检查未提交变更 / 在途提交 */
  async function handleDisconnect() {
    const state = useSessionStore.getState();
    const ok = await confirmDiscardSessionChanges(state.tabs, {
      actionLabel: "断开连接",
      target: buildTarget(),
    });
    if (!ok) return;
    await state.close();
  }

  /** PG 切库触发重连前检查脏状态 */
  async function handleSwitchDatabase() {
    const state = useSessionStore.getState();
    const ok = await confirmDiscardSessionChanges(state.tabs, {
      actionLabel: "切换数据库",
      target: buildTarget(),
    });
    if (!ok) return;
    await state.switchDatabase();
  }

  /** 历史 SQL 安全回填：避开表浏览 Tab，未保存 SQL 先确认防覆盖 */
  async function handlePickHistorySql(sql: string) {
    const session = useSessionStore.getState();
    const target = pickSqlTabForSnippet(session.tabs, session.activeTabId);
    if (target.kind === "create") {
      session.newTab(sql);
      return;
    }
    const targetTab = session.tabs.find((t) => t.id === target.tabId);
    if (targetTab && isTabDirty(targetTab)) {
      const ok = await useConfirmStore.getState().confirm({
        title: "覆盖未保存的 SQL",
        message: `「${targetTab.title}」包含未执行的 SQL 修改，确定用选中的历史记录覆盖吗？`,
        confirmText: "覆盖当前",
        cancelText: "取消",
        danger: true,
      });
      if (!ok) return;
    }
    session.setActiveTab(target.tabId);
    useSessionStore.getState().setSqlText(sql);
  }

  async function runSql(scope: "current" | "all" = "current") {
    const sql = sqlForScope(scope);
    if (!sql) return;
    const target = buildTarget();
    let allowWrite = false;
    if (needsWriteConfirmation(sql, connection.driver)) {
      if (readOnly) {
        setStatusNotice({
          text: "该连接已设为应用只读，已拒绝写操作。",
          tone: "warning",
        });
        return;
      }
      allowWrite = await confirmWriteOp({
        title: "确认写操作",
        message: `${safety}\n检测到写操作，请确认已使用只读账号或明确知道风险。是否继续执行？`,
        sql,
        target,
        confirmText: "继续执行",
        danger: true,
      });
      if (!allowWrite) return;
    }
    setExplainTree(null);
    await useSessionStore.getState().executeSql(sql, {
      rowLimit: 100000,
      allowWrite,
      preserveEditor: true,
    });
    const latest = selectActiveTab(useSessionStore.getState());
    if (
      latest?.lastErrorKey === "error.driver.write_requires_confirmation" &&
      !allowWrite
    ) {
      const ok = await confirmWriteOp({
        title: "确认写操作",
        message:
          "脚本中包含写操作，请确认已使用只读账号或明确知道风险。是否继续执行？",
        sql,
        target,
        confirmText: "继续执行",
        danger: true,
      });
      if (ok) {
        await useSessionStore.getState().executeSql(sql, {
          rowLimit: 100000,
          allowWrite: true,
          preserveEditor: true,
        });
      }
    }
  }

  async function runExplain(analyze: boolean) {
    const sql = sqlForScope("current");
    if (!sql) return;
    const target = buildTarget();
    if (analyze) {
      if (readOnly) {
        setStatusNotice({
          text: "该连接已设为应用只读，已拒绝 ANALYZE。",
          tone: "warning",
        });
        return;
      }
      const ok = await useConfirmStore.getState().confirm({
        title: "EXPLAIN ANALYZE",
        message: `${safety}\n会真正执行当前 SQL（含写语句的副作用）。确定继续？`,
        sql,
        target,
        confirmText: "分析",
        danger: true,
      });
      if (!ok) return;
    }
    const wrapped = explainSql(connection.driver, sql, analyze);
    const allowWrite =
      analyze && needsWriteConfirmation(wrapped, connection.driver);
    if (allowWrite) {
      const ok = await confirmWriteOp({
        title: "确认写操作",
        message: "EXPLAIN ANALYZE 将执行被分析的写语句。",
        sql: wrapped,
        target,
        confirmText: "继续",
        danger: true,
      });
      if (!ok) return;
    }
    await useSessionStore.getState().executeSql(wrapped, {
      rowLimit: 100000,
      allowWrite,
      preserveEditor: true,
    });
    const latest = selectActiveTab(useSessionStore.getState());
    if (latest?.rowSet) {
      const tree = buildExplainTree(connection.driver, latest.rowSet);
      setExplainTree(tree.nodes);
      setExplainTruncated(tree.truncated);
    }
  }

  /** 格式化当前 tab 的 SQL（FR-243） */
  async function formatSql() {
    const state = useSessionStore.getState();
    const tab = selectActiveTab({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
    });
    if (!tab || !tab.sqlText.trim()) return;
    setFormatting(true);
    try {
      const { format } = await import("sql-formatter");
      const formatted = format(tab.sqlText, {
        language:
          connection.driver === "postgresql"
            ? "postgresql"
            : connection.driver === "sqlite"
              ? "sqlite"
              : "mysql",
        tabWidth: 2,
        keywordCase: "upper",
      });
      useSessionStore.getState().setSqlText(formatted);
    } catch {
      // 方言边界语法格式化失败保持原文
    } finally {
      setFormatting(false);
    }
  }

  /** 导出当前 tab SQL 的结果集（FR-107） */
  async function exportResult(format: ExportFormat) {
    const state = useSessionStore.getState();
    const tab = selectActiveTab({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
    });
    if (!tab || !state.openId || exporting) return;
    const sql = sqlForScope("current");
    if (!sql) return;
    if (needsWriteConfirmation(sql, connection.driver)) {
      setStatusNotice({ text: "仅支持导出只读查询结果", tone: "warning" });
      return;
    }
    setExporting(true);
    setStatusNotice(null);
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        defaultPath: `export.${format}`,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (!path) return;
      const result = await exportApi.query(
        state.openId,
        sql,
        format,
        path,
        state.selectedDb,
      );
      setStatusNotice({
        text: `已导出 ${result.rows} 行${result.truncated ? "（结果受 10 万行上限截断）" : ""}`,
        tone: "success",
      });
    } catch (e) {
      setStatusNotice({ text: translateError(e), tone: "error" });
    } finally {
      setExporting(false);
    }
  }

  // 始终暴露最新回调引用，供全局快捷键监听无陈旧闭包调用
  const latestRef = useRef({
    saveSqlTab,
    openFileDialog,
    closeTabWithConfirm,
  });
  latestRef.current = { saveSqlTab, openFileDialog, closeTabWithConfirm };

  return {
    statusNotice,
    setStatusNotice,
    exporting,
    formatting,
    importingDump,
    dumpImportProgress,
    explainTree,
    explainTruncated,
    clearExplain: () => setExplainTree(null),
    importDump,
    cancelImportDump,
    openFileDialog,
    openRecentFile,
    saveSqlTab,
    closeTabWithConfirm,
    closeTabsBatchWithConfirm,
    handleReconnect,
    handleDisconnect,
    handleSwitchDatabase,
    handlePickHistorySql,
    runSql,
    runExplain,
    formatSql,
    exportResult,
    latestRef,
  };
}
