"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertCircleIcon, PlusIcon, Table2Icon, Trash2Icon } from "lucide-react";

import {
  defaultIdType,
  typeOptionsForDriver,
} from "@/components/ddl/column-types";
import { SqlPreviewTray } from "@/components/ddl/sql-preview-tray";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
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
import {
  buildCreateTableSql,
  isValidDataType,
  validateCreateTable,
  type CreateTableColumnInput,
} from "@/lib/ddl";
import { dbApi, translateError, type DriverKind } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/** CreateTableDialog 公开属性契约 */
export interface CreateTableDialogProps {
  open: boolean;
  driver: DriverKind;
  database: string;
  schema: string | null;
  onOpenChange: (open: boolean) => void;
}

function emptyColumn(): CreateTableColumnInput {
  return {
    name: "",
    dataType: "",
    nullable: true,
    defaultValue: "",
    primaryKey: false,
    autoIncrement: false,
  };
}

function initialColumns(driver: DriverKind): CreateTableColumnInput[] {
  return [
    {
      ...emptyColumn(),
      name: "id",
      dataType: defaultIdType(driver),
      nullable: false,
      primaryKey: true,
      autoIncrement: driver === "mysql",
    },
  ];
}

/**
 * 新建表对话框（Apple macOS Sheet 风格，FR-251）：
 * - 同屏采用「上部列编辑网格 + 下部可折叠实时 SQL 预览托盘」，告别切 Tab 跳高；
 * - 顶部固定展示目标连接与库/Schema 身份胶囊，执行 DDL 前走全局确认队列。
 */
export function CreateTableDialog({
  open,
  driver,
  database,
  schema,
  onOpenChange,
}: CreateTableDialogProps) {
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const refreshMetadata = useSessionStore((s) => s.refreshMetadata);
  const confirm = useConfirmStore((s) => s.confirm);

  const [table, setTable] = useState("");
  const [comment, setComment] = useState("");
  const [columns, setColumns] = useState<CreateTableColumnInput[]>(() =>
    initialColumns(driver),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 每次重新打开或切换方言时重置为干净的默认主键列
  useEffect(() => {
    if (!open) return;
    setTable("");
    setComment("");
    setColumns(initialColumns(driver));
    setError(null);
    setSaving(false);
  }, [open, driver, database, schema]);

  const typeOptions = typeOptionsForDriver(driver);

  const operationTarget = useMemo(
    () =>
      createOperationTarget(activeConnection, {
        database,
        schema: driver === "postgresql" ? schema : null,
        table: table.trim() || null,
      }),
    [activeConnection, database, driver, schema, table],
  );

  const input = useMemo(
    () => ({
      driver,
      database,
      schema,
      table,
      columns,
      comment: driver === "mysql" ? comment : undefined,
    }),
    [driver, database, schema, table, columns, comment],
  );

  const validation = validateCreateTable(input);
  const sqlPreview = useMemo(() => {
    if (validation) return "";
    return buildCreateTableSql(input);
  }, [input, validation]);

  function patchColumn(
    index: number,
    patch: Partial<CreateTableColumnInput>,
  ) {
    setColumns((items) =>
      items.map((item, i) => {
        if (i !== index) return item;
        const next = { ...item, ...patch };
        // 勾选主键强制 NOT NULL；自增列同理
        if (patch.primaryKey === true || patch.autoIncrement === true) {
          next.nullable = false;
        }
        return next;
      }),
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (validation) {
      setError(validation);
      return;
    }
    const sql = buildCreateTableSql(input);
    const scopeName = driver === "postgresql" ? (schema ?? "public") : database;
    // 执行 DDL 前必须展示完整 SQL 并二次确认（V4-R06）
    const ok = await confirm({
      title: "执行建表 DDL",
      message: `将在「${scopeName}」下创建新表「${table.trim()}」，确定执行吗？`,
      sql,
      target: operationTarget,
      confirmText: "创建表",
    });
    if (!ok) return;
    const openId = useSessionStore.getState().openId;
    if (!openId) {
      setError("当前没有打开的连接");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await dbApi.query(openId, sql, {
        allowWrite: true,
      });
      await refreshMetadata();
      onOpenChange(false);
    } catch (err) {
      setError(translateError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sheet"
        className="sm:max-w-3xl max-h-[88vh]"
        showCloseButton={false}
      >
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* 固定 Sheet 头部 */}
          <DialogHeader className="shrink-0 border-b border-border bg-sidebar/55 px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Table2Icon
                  className="size-4 text-primary-accent"
                  strokeWidth={1.75}
                />
                <DialogTitle>新建表</DialogTitle>
              </div>
              <ConnectionIdentityBadge
                target={operationTarget}
                variant="sheet"
              />
            </div>
          </DialogHeader>

          {/* 独立可滚动正文区 */}
          <DialogBody className="flex flex-col gap-3.5">
            {/* 表基本属性 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-foreground">表名</span>
                <Input
                  autoFocus
                  sizeVariant="sm"
                  value={table}
                  disabled={saving}
                  onChange={(e) => setTable(e.target.value)}
                  placeholder="例如 orders"
                  spellCheck={false}
                  className="font-mono"
                />
              </label>

              {driver === "mysql" && (
                <label className="flex flex-col gap-1.5 text-xs">
                  <span className="font-medium text-foreground">
                    表注释（可选）
                  </span>
                  <Input
                    sizeVariant="sm"
                    value={comment}
                    disabled={saving}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="用于说明表业务用途"
                    spellCheck={false}
                  />
                </label>
              )}
            </div>

            {/* 列编辑网格 */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">
                  列定义（{columns.length}）
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() =>
                    setColumns((items) => [...items, emptyColumn()])
                  }
                >
                  <PlusIcon className="size-3.5" strokeWidth={1.75} />
                  添加列
                </Button>
              </div>

              <div className="max-h-60 overflow-auto rounded-xl border border-border bg-card">
                <table className="w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-sidebar/95 backdrop-blur-sm">
                    <tr className="border-b border-border text-left text-[11px] font-medium text-muted-foreground">
                      <th className="px-2.5 py-2 font-medium">列名</th>
                      <th className="px-2.5 py-2 font-medium">类型</th>
                      <th className="w-12 px-2 py-2 text-center font-medium">
                        可空
                      </th>
                      <th className="px-2.5 py-2 font-medium">默认值</th>
                      <th className="w-12 px-2 py-2 text-center font-medium">
                        主键
                      </th>
                      {driver !== "postgresql" && (
                        <th className="w-12 px-2 py-2 text-center font-medium">
                          自增
                        </th>
                      )}
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {columns.map((column, index) => {
                      const typeInvalid = Boolean(
                        column.dataType && !isValidDataType(column.dataType),
                      );
                      return (
                        <tr
                          key={index}
                          className="border-b border-grid-border last:border-b-0"
                        >
                          <td className="px-2 py-1.5">
                            <Input
                              sizeVariant="sm"
                              value={column.name}
                              disabled={saving}
                              onChange={(e) =>
                                patchColumn(index, { name: e.target.value })
                              }
                              placeholder="列名"
                              spellCheck={false}
                              className="h-7 font-mono"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input
                              sizeVariant="sm"
                              value={column.dataType}
                              disabled={saving}
                              aria-invalid={typeInvalid || undefined}
                              onChange={(e) =>
                                patchColumn(index, { dataType: e.target.value })
                              }
                              list={`type-options-${driver}`}
                              placeholder="类型"
                              spellCheck={false}
                              className="h-7 font-mono"
                            />
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={column.nullable}
                              disabled={
                                saving ||
                                column.primaryKey ||
                                column.autoIncrement
                              }
                              aria-label={`第 ${index + 1} 列可空`}
                              onChange={(e) =>
                                patchColumn(index, {
                                  nullable: e.target.checked,
                                })
                              }
                              className="size-3.5 accent-primary"
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input
                              sizeVariant="sm"
                              value={column.defaultValue}
                              disabled={saving}
                              onChange={(e) =>
                                patchColumn(index, {
                                  defaultValue: e.target.value,
                                })
                              }
                              placeholder="表达式原样使用"
                              spellCheck={false}
                              className="h-7 font-mono"
                            />
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={column.primaryKey}
                              disabled={saving}
                              aria-label={`第 ${index + 1} 列主键`}
                              onChange={(e) =>
                                patchColumn(index, {
                                  primaryKey: e.target.checked,
                                })
                              }
                              className="size-3.5 accent-primary"
                            />
                          </td>
                          {driver !== "postgresql" && (
                            <td className="px-2 py-1.5 text-center">
                              <input
                                type="checkbox"
                                checked={column.autoIncrement}
                                disabled={saving}
                                aria-label={`第 ${index + 1} 列自增`}
                                onChange={(e) =>
                                  patchColumn(index, {
                                    autoIncrement: e.target.checked,
                                  })
                                }
                                className="size-3.5 accent-primary"
                              />
                            </td>
                          )}
                          <td className="px-1.5 py-1.5 text-center">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() =>
                                setColumns((items) =>
                                  items.filter((_, i) => i !== index),
                                )
                              }
                              disabled={saving || columns.length <= 1}
                              aria-label="删除列"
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
                <datalist id={`type-options-${driver}`}>
                  {typeOptions.map((type) => (
                    <option key={type} value={type} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* 同屏可折叠实时 SQL 预览托盘 */}
            <SqlPreviewTray
              sql={sqlPreview}
              hint={validation}
              invalid={Boolean(validation)}
            />

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-danger/25 bg-danger-subtle/55 px-3 py-2 text-xs text-danger-foreground"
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
            <Button type="submit" disabled={saving || validation !== null}>
              {saving ? "创建中…" : "创建表"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
