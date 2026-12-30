"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircleIcon,
  GripVerticalIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";

import { typeOptionsForDriver } from "@/components/ddl/column-types";
import { SqlPreviewTray } from "@/components/ddl/sql-preview-tray";
import {
  SheetMaximizeButton,
  SheetResizeHandles,
  useResizableSheet,
} from "@/components/ddl/use-resizable-sheet";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useDragSort } from "@/hooks/use-drag-sort";
import {
  buildAlterTableSql,
  buildAlterTableStatements,
  computeMovedMysqlColumnKeys,
  isValidDataType,
  mysqlMajorFromVersion,
  validateAlterTable,
  type AlterColumnInput,
} from "@/lib/ddl";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type DriverKind,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/** 改表表单行状态：支持对已有非主键列做软删除并一键恢复 */
interface AlterRowState extends AlterColumnInput {
  rowId: string;
  markedDeleted: boolean;
}

let alterRowSeq = 0;

function emptyRow(): AlterRowState {
  alterRowSeq += 1;
  return {
    rowId: `new_${alterRowSeq}`,
    originName: null,
    name: "",
    dataType: "",
    nullable: true,
    defaultValue: "",
    markedDeleted: false,
  };
}

function fromMeta(column: ColumnMeta): AlterRowState {
  return {
    rowId: `orig_${column.name}`,
    originName: column.name,
    name: column.name,
    dataType: column.dataType,
    nullable: column.nullable,
    defaultValue: column.defaultValue ?? "",
    markedDeleted: false,
  };
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/** AlterTableDialog 公开属性契约 */
export interface AlterTableDialogProps {
  open: boolean;
  driver: DriverKind;
  database: string;
  schema: string | null;
  table: string;
  original: ColumnMeta[];
  onOpenChange: (open: boolean) => void;
  /** 执行成功后刷新结构页与 schema 树 */
  onApplied: () => Promise<void>;
}

/**
 * 修改表对话框（Apple macOS Sheet 风格，FR-253）：
 * - 修复非主键列改名锁定缺陷：列名输入严格使用 `disabled={saving || (existing && primary)}`；
 * - 新增行标翠绿 `+`、修改行标琥珀 `~`、待删除行标删除线并支持一键恢复；
 * - 同屏实时可折叠 SQL 预览托盘（危险变更红线高亮），多条执行部分失败时明示已生效序号并保留表单。
 */
export function AlterTableDialog({
  open,
  driver,
  database,
  schema,
  table,
  original,
  onOpenChange,
  onApplied,
}: AlterTableDialogProps) {
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const confirm = useConfirmStore((s) => s.confirm);
  const mysqlMajor = useSessionStore((s) => {
    if (driver !== "mysql") return undefined;
    const version = s.openSessions.find(
      (item) => item.id === s.openId,
    )?.serverVersion;
    return mysqlMajorFromVersion(version);
  });

  const [rows, setRows] = useState<AlterRowState[]>(() =>
    original.map(fromMeta),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(original.map(fromMeta));
    setError(null);
    setSaving(false);
  }, [open, original]);

  const typeOptions = typeOptionsForDriver(driver);

  // 按精确原列名建索引（不做 trim/小写折叠，避免含首尾空格的列如 " id" 误匹配）
  const originalByName = useMemo(
    () => new Map(original.map((col) => [col.name, col] as const)),
    [original],
  );

  const pkExactNames = useMemo(
    () =>
      new Set(
        original
          .filter((column) => column.columnKey === "PRI")
          .map((column) => column.name),
      ),
    [original],
  );

  const operationTarget = useMemo(
    () =>
      createOperationTarget(activeConnection, {
        database,
        schema: driver === "postgresql" ? schema : null,
        table,
      }),
    [activeConnection, database, driver, schema, table],
  );

  /** 过滤掉待删除行后的目标列集合，交由 ddl.ts 生成精确 ALTER 语句 */
  const activeColumns = useMemo<AlterColumnInput[]>(
    () =>
      rows
        .filter((row) => !row.markedDeleted)
        .map(({ originName, name, dataType, nullable, defaultValue }) => ({
          originName,
          name,
          dataType,
          nullable,
          defaultValue,
        })),
    [rows],
  );

  const input = useMemo(
    () => ({
      driver,
      mysqlMajor,
      database,
      schema,
      table,
      original,
      columns: activeColumns,
    }),
    [driver, mysqlMajor, database, schema, table, original, activeColumns],
  );

  const validation = validateAlterTable(input);
  const statements = useMemo(
    () => (validation ? [] : buildAlterTableStatements(input)),
    [input, validation],
  );
  const movedOriginKeys = useMemo(
    () =>
      driver === "mysql"
        ? computeMovedMysqlColumnKeys(original, activeColumns)
        : new Set<string>(),
    [driver, original, activeColumns],
  );

  const resizable = useResizableSheet({
    open,
    defaultWidth: 860,
    defaultHeight: 660,
    minWidth: 640,
    minHeight: 440,
    storageKey: "tiny-sql:ddl-sheet-size",
  });

  const rowIds = useMemo(() => rows.map((row) => row.rowId), [rows]);
  const dragSort = useDragSort<HTMLDivElement>(
    rowIds,
    (nextIds, groupKey) => {
      setRows((prev) => {
        if (groupKey === "added") {
          const addedMap = new Map(
            prev
              .filter((item) => item.originName === null)
              .map((item) => [item.rowId, item] as const),
          );
          const reorderedAdded = nextIds
            .map((id) => addedMap.get(id))
            .filter((item): item is AlterRowState => Boolean(item));
          let cursor = 0;
          return prev.map((item) =>
            item.originName === null
              ? (reorderedAdded[cursor++] ?? item)
              : item,
          );
        }
        const byId = new Map(prev.map((item) => [item.rowId, item] as const));
        const next = nextIds
          .map((id) => byId.get(id))
          .filter((item): item is AlterRowState => Boolean(item));
        return next.length === prev.length ? next : prev;
      });
    },
    driver === "mysql" ? undefined : { groupAttr: "data-drag-group" },
  );

  /** 当前拖拽指示线命中的行 ID 与位置（top / bottom），用 inset box-shadow 绘制避免破坏 table 结构 */
  const dropIndicator = useMemo(() => {
    if (dragSort.draggingId === null || dragSort.dropIndex === null) {
      return null;
    }
    const scoped =
      driver === "mysql"
        ? rows
        : rows.filter((item) => item.originName === null);
    if (scoped.length === 0) return null;
    if (dragSort.dropIndex < scoped.length) {
      return {
        rowId: scoped[dragSort.dropIndex].rowId,
        edge: "top" as const,
      };
    }
    return {
      rowId: scoped[scoped.length - 1].rowId,
      edge: "bottom" as const,
    };
  }, [dragSort.draggingId, dragSort.dropIndex, driver, rows]);

  function patchRow(rowId: string, patch: Partial<AlterRowState>) {
    setRows((items) =>
      items.map((item) => (item.rowId === rowId ? { ...item, ...patch } : item)),
    );
  }

  function removeOrMarkDelete(row: AlterRowState) {
    if (row.originName === null) {
      setRows((items) => items.filter((item) => item.rowId !== row.rowId));
      return;
    }
    patchRow(row.rowId, { markedDeleted: true });
  }

  /** 仅按精确 originName 判断已有列是否为主键（不做 trim，新增行始终返回 false） */
  function isPrimary(column: AlterColumnInput): boolean {
    if (column.originName === null) return false;
    return pkExactNames.has(column.originName);
  }

  function isModifiedExisting(row: AlterRowState): boolean {
    if (row.originName === null || row.markedDeleted) return false;
    const orig = originalByName.get(row.originName);
    if (!orig) return false;
    if (
      driver === "mysql" &&
      movedOriginKeys.has(row.originName.trim().toLowerCase())
    ) {
      return true;
    }
    return (
      row.name !== orig.name ||
      normalizeText(row.dataType).toLowerCase() !==
        normalizeText(orig.dataType).toLowerCase() ||
      row.nullable !== orig.nullable ||
      normalizeText(row.defaultValue) !== normalizeText(orig.defaultValue)
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (validation) {
      setError(validation);
      return;
    }
    if (statements.length === 0) {
      setError("没有结构变更");
      return;
    }
    const sql = buildAlterTableSql(input);
    const hasDanger = statements.some((item) => item.dangerous);
    const ok = await confirm({
      title: "执行改表 DDL",
      message: hasDanger
        ? `即将对表「${table}」执行 ${statements.length} 条结构变更（包含危险语句，可能锁表或丢失数据）。确定执行吗？`
        : `即将对表「${table}」执行 ${statements.length} 条结构变更，确定执行吗？`,
      sql,
      target: operationTarget,
      confirmText: "执行变更",
      danger: hasDanger,
    });
    if (!ok) return;

    const openId = useSessionStore.getState().openId;
    if (!openId) {
      setError("当前没有打开的连接");
      return;
    }
    setSaving(true);
    setError(null);
    let appliedCount = 0;
    try {
      for (let i = 0; i < statements.length; i += 1) {
        const statement = statements[i];
        try {
          await dbApi.query(openId, statement.sql, {
            allowWrite: true,
            database,
            schema,
          });
          appliedCount += 1;
        } catch (err) {
          const reason = translateError(err);
          if (appliedCount > 0) {
            setError(
              `第 ${i + 1}/${statements.length} 条语句执行失败（前 ${appliedCount} 条已生效，请刷新确认当前结构）：${reason}`,
            );
          } else {
            setError(reason);
          }
          return;
        }
      }
      await onApplied();
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  }

  const activeRowCount = activeColumns.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sheet"
        style={resizable.sheetStyle}
        showCloseButton={false}
      >
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* 固定 Sheet 头部 */}
          <DialogHeader className="shrink-0 border-b border-border bg-sidebar/55 px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PencilIcon
                  className="size-4 text-primary-accent"
                  strokeWidth={1.75}
                />
                <DialogTitle>修改表结构</DialogTitle>
              </div>
              <div className="flex items-center gap-1.5">
                <ConnectionIdentityBadge
                  target={operationTarget}
                  variant="sheet"
                />
                <SheetMaximizeButton
                  isMaximized={resizable.isMaximized}
                  onToggle={resizable.toggleMaximize}
                  disabled={saving}
                />
              </div>
            </div>
          </DialogHeader>

          {/* 弹性正文区：拉高弹窗时列编辑表格自动扩展可见行数 */}
          <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            {/* 列定义顶栏：与新建表对齐，去掉冗余说明框把空间还给列网格 */}
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-foreground tabular-nums">
                  列定义（{activeRowCount}）
                </span>
                {driver === "sqlite" && (
                  <span className="text-[11px] text-muted-foreground">
                    仅支持增删列与改名
                  </span>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={saving}
                onClick={() => setRows((items) => [...items, emptyRow()])}
              >
                <PlusIcon className="size-3.5" strokeWidth={1.75} />
                添加列
              </Button>
            </div>

            {/* 列定义 Diff 网格 */}
            <div
              ref={dragSort.containerRef}
              className="min-h-48 flex-1 overflow-auto rounded-xl border border-border bg-card"
            >
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-sidebar/95 backdrop-blur-sm">
                  <tr className="border-b border-border text-left text-[11px] font-medium text-muted-foreground">
                    <th className="w-7 px-1 py-2 text-center font-medium">
                      <span className="sr-only">排序</span>
                    </th>
                    <th className="w-8 px-1.5 py-2 text-center font-medium">
                      态
                    </th>
                    <th className="px-2 py-2 font-medium">列名</th>
                    <th className="px-2 py-2 font-medium">类型</th>
                    <th className="w-12 px-2 py-2 text-center font-medium">
                      可空
                    </th>
                    <th className="px-2 py-2 font-medium">默认值</th>
                    <th className="w-14 px-2 py-2 text-center font-medium">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const existing = row.originName !== null;
                    const primary = isPrimary(row);
                    const isExistingPrimary = existing && primary;
                    const modified = isModifiedExisting(row);
                    const typeInvalid = Boolean(
                      !row.markedDeleted &&
                        (!existing || modified) &&
                        row.dataType &&
                        !isValidDataType(row.dataType),
                    );
                    const canDrag =
                      !saving &&
                      !row.markedDeleted &&
                      (driver === "mysql" ? !isExistingPrimary : !existing);
                    const isDragging = dragSort.draggingId === row.rowId;
                    const indicatorEdge =
                      dropIndicator?.rowId === row.rowId
                        ? dropIndicator.edge
                        : null;
                    const dragGroup = existing ? "existing" : "added";

                    if (row.markedDeleted) {
                      return (
                        <tr
                          key={row.rowId}
                          data-drag-id={row.rowId}
                          data-drag-group={dragGroup}
                          data-alter-state="deleted"
                          className={cn(
                            "border-b border-grid-border bg-danger-subtle/40 text-muted-foreground last:border-b-0",
                            indicatorEdge === "top" &&
                              "[&>td]:shadow-[inset_0_2px_0_0_var(--color-primary-accent)]",
                            indicatorEdge === "bottom" &&
                              "[&>td]:shadow-[inset_0_-2px_0_0_var(--color-primary-accent)]",
                          )}
                        >
                          <td className="px-1 py-1.5 text-center" />
                          <td className="px-1.5 py-1.5 text-center">
                            <Badge variant="danger" size="xs">
                              -
                            </Badge>
                          </td>
                          <td className="px-2 py-1.5 font-mono line-through">
                            {row.originName}
                          </td>
                          <td className="px-2 py-1.5 font-mono line-through">
                            {row.dataType}
                          </td>
                          <td className="px-2 py-1.5 text-center line-through">
                            {row.nullable ? "是" : "否"}
                          </td>
                          <td className="px-2 py-1.5 font-mono line-through">
                            {row.defaultValue || "—"}
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={saving}
                              onClick={() =>
                                patchRow(row.rowId, { markedDeleted: false })
                              }
                              aria-label={`恢复列 ${row.originName}`}
                              className="h-6 px-1.5 text-primary-accent hover:bg-primary-subtle"
                            >
                              <Undo2Icon className="size-3" strokeWidth={2} />
                              恢复
                            </Button>
                          </td>
                        </tr>
                      );
                    }

                    return (
                      <tr
                        key={row.rowId}
                        data-drag-id={row.rowId}
                        data-drag-group={dragGroup}
                        data-alter-state={
                          !existing
                            ? "added"
                            : modified
                              ? "modified"
                              : "unchanged"
                        }
                        className={cn(
                          "border-b border-grid-border last:border-b-0",
                          !existing && "bg-success-subtle/35",
                          modified && "bg-warning-subtle/35",
                          isDragging && "bg-primary-subtle/35 opacity-55",
                          indicatorEdge === "top" &&
                            "[&>td]:shadow-[inset_0_2px_0_0_var(--color-primary-accent)]",
                          indicatorEdge === "bottom" &&
                            "[&>td]:shadow-[inset_0_-2px_0_0_var(--color-primary-accent)]",
                        )}
                      >
                        <td className="px-1 py-1.5 text-center">
                          <button
                            type="button"
                            disabled={!canDrag}
                            aria-label={`拖动排序列 ${row.name || row.rowId}`}
                            title={
                              canDrag
                                ? "拖动调整顺序"
                                : isExistingPrimary
                                  ? "主键列位置固定"
                                  : "不支持调整已有列顺序"
                            }
                            onPointerDown={(e) => {
                              if (!canDrag) return;
                              e.preventDefault();
                              dragSort.startDrag(row.rowId, e);
                            }}
                            className={cn(
                              "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors",
                              canDrag
                                ? "cursor-grab hover:bg-accent hover:text-foreground active:cursor-grabbing"
                                : "cursor-not-allowed opacity-30",
                            )}
                          >
                            <GripVerticalIcon
                              className="size-3.5"
                              strokeWidth={1.75}
                            />
                          </button>
                        </td>
                        <td className="px-1.5 py-1.5 text-center">
                          {!existing ? (
                            <Badge variant="success" size="xs">
                              +
                            </Badge>
                          ) : modified ? (
                            <Badge variant="warning" size="xs">
                              ~
                            </Badge>
                          ) : isExistingPrimary ? (
                            <KeyRoundIcon
                              className="mx-auto size-3.5 text-warning"
                              strokeWidth={2}
                              aria-label="主键列"
                            />
                          ) : (
                            <span className="text-muted-foreground/40">·</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            sizeVariant="sm"
                            value={row.name}
                            disabled={saving || (existing && primary)}
                            onChange={(e) =>
                              patchRow(row.rowId, { name: e.target.value })
                            }
                            placeholder="列名"
                            spellCheck={false}
                            className="h-7 font-mono"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            sizeVariant="sm"
                            value={row.dataType}
                            disabled={saving}
                            aria-invalid={typeInvalid || undefined}
                            onChange={(e) =>
                              patchRow(row.rowId, { dataType: e.target.value })
                            }
                            list={`alter-type-options-${driver}`}
                            placeholder="类型"
                            spellCheck={false}
                            className="h-7 font-mono"
                          />
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={row.nullable}
                            disabled={saving || (existing && primary)}
                            aria-label={`列 ${row.name || row.rowId} 可空`}
                            onChange={(e) =>
                              patchRow(row.rowId, {
                                nullable: e.target.checked,
                              })
                            }
                            className="size-3.5 accent-primary"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input
                            sizeVariant="sm"
                            value={row.defaultValue}
                            disabled={saving}
                            onChange={(e) =>
                              patchRow(row.rowId, {
                                defaultValue: e.target.value,
                              })
                            }
                            placeholder="表达式原样使用"
                            spellCheck={false}
                            className="h-7 font-mono"
                          />
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => removeOrMarkDelete(row)}
                            disabled={
                              saving ||
                              isExistingPrimary ||
                              activeRowCount <= 1
                            }
                            aria-label="删除列"
                            title={
                              isExistingPrimary
                                ? "主键列不可删除"
                                : existing
                                  ? "标记删除该列（可撤销）"
                                  : "移除新增列"
                            }
                            className="text-muted-foreground hover:bg-danger-subtle hover:text-danger-foreground"
                          >
                            <Trash2Icon
                              className="size-3.5"
                              strokeWidth={1.75}
                            />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <datalist id={`alter-type-options-${driver}`}>
                {typeOptions.map((type) => (
                  <option key={type} value={type} />
                ))}
              </datalist>
            </div>

            {/* 同屏可折叠实时 SQL 预览托盘 */}
            <SqlPreviewTray
              className="shrink-0"
              statements={statements}
              hint={
                validation ??
                (statements.length === 0 ? "尚未产生结构变更" : null)
              }
              invalid={Boolean(validation)}
            />

            {error && (
              <div
                role="alert"
                className="flex shrink-0 items-start gap-2 rounded-xl border border-danger/25 bg-danger-subtle/55 px-3 py-2 text-xs text-danger-foreground"
              >
                <AlertCircleIcon
                  className="mt-0.5 size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <span>{error}</span>
              </div>
            )}
          </DialogBody>

          {/* 固定底栏 */}
          <DialogFooter className="mx-0 mb-0 shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={
                saving || validation !== null || statements.length === 0
              }
            >
              {saving ? "执行中…" : `执行变更（${statements.length}）`}
            </Button>
          </DialogFooter>
        </form>
        <SheetResizeHandles
          onStartResize={resizable.startResize}
          onResetSize={resizable.resetSize}
        />
      </DialogContent>
    </Dialog>
  );
}
