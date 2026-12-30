"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircleIcon,
  ChevronDownIcon,
  Columns3Icon,
  DownloadIcon,
  FileCode2Icon,
  FilterIcon,
  PencilIcon,
  RefreshCwIcon,
  Table2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";

import { EditableTable } from "@/components/editable-table";
import {
  BrowsePaginationBar,
  DirtyActionPill,
  ReadOnlyEditHintBanner,
  RetainedDraftBanner,
} from "@/components/grid/browse-bars";
import {
  BrowseFilterBar,
  normalizeFilters,
} from "@/components/grid/browse-filter-bar";
import { ImportCsvDialog } from "@/components/import-csv-dialog";
import { ResultTable } from "@/components/result-table";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { TableStructureView } from "@/components/table-structure-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isReadOnly } from "@/lib/connection-meta";
import { buildPendingEditsSqlPreview } from "@/lib/edit-sql-preview";
import { metadataCache } from "@/lib/metadata-cache";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type TableFilter,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore, type QueryTab } from "@/stores/session-store";

/** BrowseView 公开属性契约 */
export interface BrowseViewProps {
  tab: QueryTab;
  connectionId: string;
}

/**
 * 表数据浏览视图（Apple HIG §4.1 / FR-242 / P0-01 / P0-06）：
 * - 三段式紧凑顶栏：数据/结构分段器 + 绑定 OperationTarget 身份徽章 + 筛选/编辑/导入导出菜单；
 * - 所有筛选、排序、导出、结构查看与外键穿透均绑定 tab.browse 的 database / schema，杜绝跨库串写；
 * - 完整闭环 P0-06：只要存在未提交草稿（即使已退出编辑模式）或正在提交中，翻页/排序/Enter 筛选/刷新均受守卫保护；
 * - 结构子视图隐藏筛选栏与底部分页器，保持界面洁净。
 */
export function BrowseView({ tab, connectionId }: BrowseViewProps) {
  const browse = tab.browse;
  const {
    browseSetFilters,
    browseSetOrder,
    browseSetPage,
    browseSetPageSize,
    browseRefresh,
    browseSetEditMode,
    browseApplyCellEdit,
    browseAddRow,
    browseToggleDelete,
    browseCommitEdits,
    browseDiscardEdits,
  } = useSessionStore();
  const confirm = useConfirmStore((s) => s.confirm);
  const selectedDb = useSessionStore((s) => s.selectedDb);
  const selectedSchema = useSessionStore((s) => s.selectedSchema);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const tables = useSessionStore((s) => s.tables);
  const columnsByTable = useSessionStore((s) => s.columnsByTable);
  const constraintsByTable = useSessionStore((s) => s.constraintsByTable);
  const openFilteredBrowse = useSessionStore((s) => s.openFilteredBrowse);
  const openId = useSessionStore((s) => s.openId);

  const driver = activeConnection?.driver ?? "mysql";
  const targetConnId = browse?.connectionId || connectionId;
  const targetDb = browse?.database || selectedDb || "";
  const targetSchema =
    driver === "postgresql" ? (browse?.schema ?? selectedSchema) : null;
  const tableType =
    tables.find((item) => item.name === browse?.table)?.tableType ??
    "BASE TABLE";

  // 筛选草稿：本地编辑，点「应用」或按 Enter 才提交服务端生效
  const [drafts, setDrafts] = useState<TableFilter[]>(browse?.filters ?? []);
  const [rawWhereDraft, setRawWhereDraft] = useState(browse?.rawWhere ?? "");
  const [filterBarOpen, setFilterBarOpen] = useState(
    () =>
      (browse?.filters.length ?? 0) > 0 ||
      Boolean(browse?.rawWhere?.trim()),
  );
  // 子视图：数据 / 结构（FR-251）
  const [subView, setSubView] = useState<"data" | "structure">("data");
  // CSV 导入（FR-252）
  const [importOpen, setImportOpen] = useState(false);
  const [importColumns, setImportColumns] = useState<ColumnMeta[]>([]);
  // SQL dump 导出（FR-252）
  const [dumping, setDumping] = useState(false);
  const [dumpMsg, setDumpMsg] = useState<string | null>(null);
  // 只读浏览态双击可编辑表单元格时的温和内联引导条
  const [readOnlyEditHintOpen, setReadOnlyEditHintOpen] = useState(false);
  // 当前绑定表的列元信息（用于枚举列识别与下拉编辑）
  const [tableColumnMetas, setTableColumnMetas] = useState<ColumnMeta[]>([]);

  useEffect(() => {
    const table = browse?.table;
    if (!table || !targetDb || !targetConnId) {
      setTableColumnMetas([]);
      return;
    }
    const cacheKey = {
      connectionId: targetConnId,
      driver,
      database: targetDb,
      schema: targetSchema,
      resource: "columns" as const,
      table,
    };
    const cached = metadataCache.get<ColumnMeta[]>(cacheKey);
    if (Array.isArray(cached)) {
      setTableColumnMetas(cached);
      return;
    }
    const sameSidebarScope =
      targetConnId === openId &&
      targetDb === selectedDb &&
      targetSchema === (driver === "postgresql" ? selectedSchema : null);
    if (sameSidebarScope && Array.isArray(columnsByTable[table])) {
      setTableColumnMetas(columnsByTable[table]);
      return;
    }
    if (targetConnId !== openId || !openId) return;
    let cancelled = false;
    void (async () => {
      try {
        const cols = await dbApi.listColumns(openId, targetDb, targetSchema, table);
        if (cancelled || !Array.isArray(cols)) return;
        metadataCache.set(cacheKey, cols);
        setTableColumnMetas(cols);
      } catch {
        // 列元信息拉取失败不影响常规文本编辑
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    browse?.table,
    columnsByTable,
    driver,
    openId,
    selectedDb,
    selectedSchema,
    targetConnId,
    targetDb,
    targetSchema,
  ]);

  useEffect(() => {
    setReadOnlyEditHintOpen(false);
  }, [tab.id, browse?.editMode, browse?.editable]);

  useEffect(() => {
    setDrafts(browse?.filters ?? []);
    setRawWhereDraft(browse?.rawWhere ?? "");
    if (
      (browse?.filters.length ?? 0) > 0 ||
      Boolean(browse?.rawWhere?.trim())
    ) {
      setFilterBarOpen(true);
    }
  }, [tab.id, browse?.filters, browse?.rawWhere]);

  // 异步拉取当前绑定表的外键约束（用于单元格检查器穿透跳转）
  useEffect(() => {
    const table = browse?.table;
    if (!table || !openId || !targetDb || constraintsByTable[table]) return;
    if (targetConnId !== openId) return;
    void dbApi
      .listConstraints(openId, targetDb, targetSchema, table)
      .then((list) => {
        useSessionStore.setState((state) => ({
          constraintsByTable: { ...state.constraintsByTable, [table]: list },
        }));
      })
      .catch(() => {
        // 约束加载失败不影响正常浏览
      });
  }, [
    browse?.table,
    openId,
    targetConnId,
    targetDb,
    targetSchema,
    constraintsByTable,
  ]);

  const operationTarget = useMemo(
    () =>
      createOperationTarget(activeConnection, {
        database: targetDb || null,
        schema: targetSchema,
        table: browse?.table ?? null,
      }),
    [activeConnection, targetDb, targetSchema, browse?.table],
  );

  if (!browse) return null;

  const columns = tab.rowSet?.columns ?? [];
  const running = tab.queryRunning;
  const editMode = browse.editMode;
  const readOnly = isReadOnly(activeConnection);
  const pendingCount = browse.pendingEdits.length;
  const insertCount = browse.pendingEdits.filter(
    (e) => e.kind === "insert",
  ).length;
  const updateCount = browse.pendingEdits.filter(
    (e) => e.kind === "update",
  ).length;
  const deleteCount = browse.pendingEdits.filter(
    (e) => e.kind === "delete",
  ).length;

  /**
   * 翻页 / 筛选 / 排序 / 刷新前统一脏状态守卫（P0-06）：
   * - 正在提交中直接阻断；
   * - 只要 pendingCount > 0（无论 editMode 开关是否开启），必须二次确认后再丢弃继续。
   */
  async function confirmIfDirty(actionLabel = "切换数据视图"): Promise<boolean> {
    if (browse?.submitting) {
      await confirm({
        title: "正在提交表格编辑",
        message: `当前正在向数据库提交修改，无法${actionLabel}。请等待提交完成后再试。`,
        confirmText: "知道了",
        hideCancel: true,
        target: operationTarget,
      });
      return false;
    }
    if (pendingCount === 0) return true;
    return confirm({
      title: "丢弃未提交变更",
      message: `当前存在 ${pendingCount} 条未提交的表格编辑（新增 ${insertCount} / 修改 ${updateCount} / 删除 ${deleteCount}），${actionLabel}将丢弃它们。确定继续吗？`,
      confirmText: "丢弃并继续",
      danger: true,
      target: operationTarget,
    });
  }

  /** 提交前二次确认（FR-250）：展示目标、变更摘要与按方言转义的 DML SQL 预览，确认后单事务提交 */
  async function handleCommit() {
    if (!browse || pendingCount === 0 || browse.submitting) return;
    const previewSql = buildPendingEditsSqlPreview({
      driver,
      database: targetDb || null,
      schema: targetSchema,
      table: browse.table,
      pkColumns: browse.pkColumns,
      pendingEdits: browse.pendingEdits,
    });
    const ok = await confirm({
      title: "提交表格编辑",
      message: `确定提交 ${pendingCount} 条变更？（新增 ${insertCount} / 修改 ${updateCount} / 删除 ${deleteCount}）\n提交将在单个事务中执行，任一失败将整体回滚。`,
      sql: previewSql || undefined,
      confirmText: `提交 ${pendingCount} 条变更`,
      danger: deleteCount > 0,
      target: operationTarget,
    });
    if (!ok) return;
    const success = await browseCommitEdits(tab.id);
    if (success) {
      browseSetEditMode(tab.id, false);
    }
  }

  /** 放弃前二次确认 */
  async function handleDiscard() {
    if (pendingCount === 0 || browse?.submitting) return;
    const ok = await confirm({
      title: "放弃表格编辑",
      message: `确定放弃 ${pendingCount} 条未提交变更吗？此操作不可撤销。`,
      confirmText: "放弃变更",
      danger: true,
      target: operationTarget,
    });
    if (ok) browseDiscardEdits(tab.id);
  }

  /** 切换编辑模式：退出时若有未提交草稿提示已暂存 */
  async function handleToggleEditMode() {
    if (editMode && pendingCount > 0) {
      const ok = await confirm({
        title: "退出编辑模式",
        message: `还有 ${pendingCount} 条未提交变更，退出后会暂存为草稿（不会丢失），可随时点击「继续编辑」恢复。确定退出吗？`,
        confirmText: "暂存并退出",
        target: operationTarget,
      });
      if (!ok) return;
    }
    browseSetEditMode(tab.id, !editMode);
  }

  function patchDraft(index: number, patch: Partial<TableFilter>) {
    setDrafts((items) =>
      items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  function handleAddDraft() {
    setFilterBarOpen(true);
    setDrafts((items) => [
      ...items,
      { column: columns[0] ?? "", op: "eq", value: "" },
    ]);
  }

  async function runGuardedAction(
    actionLabel: string,
    fn: () => Promise<void>,
  ) {
    if (!(await confirmIfDirty(actionLabel))) return;
    if (pendingCount > 0) browseDiscardEdits(tab.id);
    await fn();
  }

  /** 列头点击排序：无 → 升序 → 降序 → 无 */
  const toggleSort = (column: string) => {
    void runGuardedAction("切换排序", async () => {
      const current = browse.order;
      if (current?.column !== column) {
        await browseSetOrder(tab.id, { column, descending: false });
      } else if (!current.descending) {
        await browseSetOrder(tab.id, { column, descending: true });
      } else {
        await browseSetOrder(tab.id, null);
      }
    });
  };

  async function handleOpenImportCsv() {
    if (!targetDb) return;
    try {
      const cols = await dbApi.listColumns(
        targetConnId,
        targetDb,
        targetSchema,
        browse!.table,
      );
      setImportColumns(cols);
      setImportOpen(true);
    } catch (e) {
      setDumpMsg(translateError(e));
    }
  }

  async function handleExportSqlDump() {
    if (!targetDb) return;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "导出 SQL dump",
      defaultPath: `${browse!.table}.sql`,
      filters: [{ name: "SQL", extensions: ["sql"] }],
    });
    if (typeof path !== "string") return;
    setDumpMsg(null);
    setDumping(true);
    try {
      const result = await dbApi.exportDump(targetConnId, {
        database: targetDb,
        schema: targetSchema,
        table: browse!.table,
        path,
      });
      setDumpMsg(`已导出 ${result.rows} 行`);
    } catch (e) {
      setDumpMsg(translateError(e));
    } finally {
      setDumping(false);
    }
  }

  const totalPages =
    browse.total !== null
      ? Math.max(1, Math.ceil(browse.total / browse.pageSize))
      : null;

  const activeFilterCount =
    browse.filters.length + ((browse.rawWhere ?? "").trim() ? 1 : 0);

  const showFilterBar = subView === "data" && filterBarOpen;

  return (
    <div data-slot="browse-view" className="flex h-full flex-col bg-background">
      {/* 三段式紧凑顶栏（Apple HIG §4.1） */}
      <div className="flex h-[var(--density-toolbar-height)] shrink-0 items-center gap-2 border-b border-border bg-sidebar/50 px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <div
            role="group"
            aria-label="表视图模式"
            className="inline-flex shrink-0 items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
          >
            {(
              [
                { value: "data", label: "数据", icon: Table2Icon },
                { value: "structure", label: "结构", icon: Columns3Icon },
              ] as const
            ).map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => setSubView(value)}
                aria-pressed={subView === value}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-all",
                  subView === value
                    ? "bg-background text-foreground shadow-xs dark:bg-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3" strokeWidth={1.75} />
                {label}
              </button>
            ))}
          </div>

          <ConnectionIdentityBadge
            target={operationTarget}
            variant="compact"
            className="hidden min-w-0 sm:inline-flex"
          />
        </div>

        {subView === "data" && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant={
                showFilterBar || activeFilterCount > 0 ? "secondary" : "ghost"
              }
              onClick={() => {
                // 仅切换筛选栏展开态，不再预插未填写的列草稿行，避免直接写原生 WHERE 时混入空等值条件
                setFilterBarOpen((open) => !open);
              }}
              disabled={columns.length === 0 && drafts.length === 0 && !showFilterBar}
              className="gap-1"
            >
              <FilterIcon className="size-3" strokeWidth={1.75} />
              筛选
              {activeFilterCount > 0 && (
                <Badge
                  variant="default"
                  size="xs"
                  className="ml-0.5 tabular-nums"
                >
                  {activeFilterCount}
                </Badge>
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() =>
                void runGuardedAction("刷新数据", () => browseRefresh(tab.id))
              }
              disabled={running}
              aria-label="刷新"
              title="按当前筛选 / 排序 / 分页重新查询"
              className="text-muted-foreground hover:text-foreground"
            >
              <RefreshCwIcon
                className={cn("size-3.5", running && "animate-spin")}
                strokeWidth={1.75}
              />
            </Button>
          </div>
        )}

        {subView === "data" && (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {dumpMsg && (
              <span className="inline-flex max-w-44 items-center gap-1 truncate rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                <span className="truncate">{dumpMsg}</span>
                <button
                  type="button"
                  onClick={() => setDumpMsg(null)}
                  aria-label="关闭导出提示"
                  className="shrink-0 hover:text-foreground"
                >
                  <XIcon className="size-3" strokeWidth={1.75} />
                </button>
              </span>
            )}

            {browse.editable && !readOnly && (
              <button
                type="button"
                onClick={() => void handleToggleEditMode()}
                aria-pressed={editMode}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-all",
                  editMode
                    ? "bg-warning-subtle text-warning-foreground ring-1 ring-warning/35 hover:bg-warning/20"
                    : "border border-input bg-background text-foreground shadow-2xs hover:bg-accent dark:bg-card/80",
                )}
              >
                {editMode ? (
                  <>
                    <XIcon className="size-3" strokeWidth={1.75} />
                    退出编辑
                  </>
                ) : (
                  <>
                    <PencilIcon className="size-3" strokeWidth={1.75} />
                    编辑
                  </>
                )}
              </button>
            )}

            {!browse.editable && !readOnly && (
              <Badge
                variant="muted"
                size="xs"
                title="仅带显式主键的表支持原位编辑"
              >
                无主键，不可编辑
              </Badge>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={!targetDb || dumping}
                  className="gap-1"
                >
                  <DownloadIcon className="size-3" strokeWidth={1.75} />
                  {dumping ? "导出中…" : "导入/导出"}
                  <ChevronDownIcon
                    className="size-3 opacity-70"
                    strokeWidth={1.75}
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  disabled={
                    !targetDb || editMode || readOnly || pendingCount > 0
                  }
                  onSelect={() => void handleOpenImportCsv()}
                >
                  <UploadIcon className="size-3.5" strokeWidth={1.75} />
                  导入 CSV…
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!targetDb || editMode || dumping}
                  onSelect={() => void handleExportSqlDump()}
                >
                  <FileCode2Icon className="size-3.5" strokeWidth={1.75} />
                  导出 SQL dump…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/* 流式筛选条件条（仅数据视图展示） */}
      {showFilterBar && (
        <BrowseFilterBar
          columns={columns}
          drafts={drafts}
          appliedFilters={browse.filters}
          rawWhere={rawWhereDraft}
          appliedRawWhere={browse.rawWhere}
          running={running}
          onPatchDraft={patchDraft}
          onRemoveDraft={(idx) =>
            setDrafts((items) => items.filter((_, i) => i !== idx))
          }
          onAddDraft={handleAddDraft}
          onRawWhereChange={setRawWhereDraft}
          onClearAll={() =>
            void runGuardedAction("清空筛选", async () => {
              setDrafts([]);
              setRawWhereDraft("");
              setFilterBarOpen(false);
              await browseSetFilters(tab.id, [], "");
            })
          }
          onApply={() =>
            void runGuardedAction("应用筛选", () =>
              browseSetFilters(
                tab.id,
                normalizeFilters(drafts),
                rawWhereDraft.trim(),
              ),
            )
          }
        />
      )}

      {/* 只读浏览态双击可编辑单元格引导条 */}
      {subView === "data" &&
        !editMode &&
        browse.editable &&
        !readOnly &&
        readOnlyEditHintOpen && (
          <ReadOnlyEditHintBanner
            onEnterEdit={() => {
              setReadOnlyEditHintOpen(false);
              browseSetEditMode(tab.id, true);
            }}
            onDismiss={() => setReadOnlyEditHintOpen(false)}
          />
        )}

      {/* 退出编辑态但仍有未提交草稿提醒条 */}
      {subView === "data" && !editMode && pendingCount > 0 && (
        <RetainedDraftBanner
          pendingCount={pendingCount}
          insertCount={insertCount}
          updateCount={updateCount}
          deleteCount={deleteCount}
          submitting={browse.submitting}
          onResumeEdit={() => browseSetEditMode(tab.id, true)}
          onDiscard={() => void handleDiscard()}
        />
      )}

      {/* 编辑态轻提示条 */}
      {subView === "data" && editMode && pendingCount === 0 && (
        <div className="flex items-center gap-2 border-b border-warning/25 bg-warning-subtle/45 px-3 py-1 text-[11px] text-warning-foreground">
          <span>
            双击单元格或按 F2 编辑 · Enter 保存 · Shift+Enter 置 NULL · Esc 取消 · 底部可「+ 新增行」
          </span>
        </div>
      )}

      {/* 主内容区 */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {subView === "structure" && targetDb ? (
          <TableStructureView
            connectionId={targetConnId}
            driver={driver}
            database={targetDb}
            schema={targetSchema}
            table={browse.table}
            tableType={tableType}
          />
        ) : tab.rowSet ? (
          editMode ? (
            <EditableTable
              rowSet={tab.rowSet}
              connectionId={targetConnId}
              pkColumns={browse.pkColumns}
              pendingEdits={browse.pendingEdits}
              onCellEdit={(rowKey, column, value) =>
                browseApplyCellEdit(tab.id, rowKey, column, value)
              }
              onToggleDelete={(rowKey) => browseToggleDelete(tab.id, rowKey)}
              onAddRow={() => browseAddRow(tab.id)}
              readOnly={readOnly}
              submitting={browse.submitting}
              constraints={constraintsByTable[browse.table] ?? []}
              columnMetas={tableColumnMetas}
              driver={driver}
              tableName={browse.table}
              database={targetDb}
              schema={targetSchema}
            />
          ) : (
            <ResultTable
              rowSet={tab.rowSet}
              connectionId={targetConnId}
              driver={driver}
              tableName={browse.table}
              database={targetDb}
              schema={targetSchema}
              sort={browse.order}
              onSort={toggleSort}
              onCellDoubleClick={
                !editMode && browse.editable && !readOnly
                  ? () => setReadOnlyEditHintOpen(true)
                  : undefined
              }
              constraints={constraintsByTable[browse.table] ?? []}
              onOpenForeignKey={(table, filters) => {
                void openFilteredBrowse(
                  table,
                  filters.map((filter) => ({
                    column: filter.column,
                    op: "eq",
                    value: filter.value,
                  })),
                  { database: targetDb, schema: targetSchema },
                );
              }}
            />
          )
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
            {running ? "正在加载表数据…" : "暂无数据"}
          </div>
        )}

        {subView === "data" && editMode && pendingCount > 0 && (
          <DirtyActionPill
            insertCount={insertCount}
            updateCount={updateCount}
            deleteCount={deleteCount}
            submitting={browse.submitting}
            onDiscard={() => void handleDiscard()}
            onCommit={() => void handleCommit()}
          />
        )}
      </div>

      {/* 错误提示条 */}
      {tab.queryErrorMsg && (
        <div
          role="alert"
          className="flex items-center gap-1.5 border-t border-danger/25 bg-danger-subtle/50 px-3 py-1.5 text-xs text-danger-foreground"
        >
          <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 truncate">{tab.queryErrorMsg}</span>
        </div>
      )}

      {/* 分页器（结构子视图隐藏） */}
      {subView === "data" && (
        <BrowsePaginationBar
          page={browse.page}
          total={browse.total}
          totalPages={totalPages}
          pageSize={browse.pageSize}
          hasNextPage={browse.hasNextPage}
          running={running}
          onPrevPage={() =>
            void runGuardedAction("翻到上一页", () =>
              browseSetPage(tab.id, browse.page - 1),
            )
          }
          onNextPage={() =>
            void runGuardedAction("翻到下一页", () =>
              browseSetPage(tab.id, browse.page + 1),
            )
          }
          onJumpPage={(targetPage) =>
            void runGuardedAction(`跳转到第 ${targetPage + 1} 页`, () =>
              browseSetPage(tab.id, targetPage),
            )
          }
          onChangePageSize={(size) =>
            void runGuardedAction("切换每页行数", () =>
              browseSetPageSize(tab.id, size),
            )
          }
        />
      )}

      {/* CSV 导入对话框（FR-252）：刷新已在 ImportCsvDialog 内部调用 browseRefresh，此处严禁重复触发 */}
      {targetDb && (
        <ImportCsvDialog
          open={importOpen}
          connectionId={targetConnId}
          driver={driver}
          database={targetDb}
          schema={targetSchema}
          table={browse.table}
          tableColumns={importColumns}
          onOpenChange={setImportOpen}
          onImported={() => {
            // ImportCsvDialog 内部已负责调用 browseRefresh，避免重复请求
          }}
        />
      )}
    </div>
  );
}
