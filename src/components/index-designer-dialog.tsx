"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircleIcon,
  ListTreeIcon,
  Trash2Icon,
} from "lucide-react";

import { SqlPreviewTray } from "@/components/ddl/sql-preview-tray";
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
import { Switch } from "@/components/ui/switch";
import {
  buildCreateIndexSql,
  buildDropIndexSql,
  isSqliteImplicitIndex,
  validateCreateIndex,
} from "@/lib/ddl";
import {
  dbApi,
  translateError,
  type ColumnMeta,
  type DriverKind,
  type IndexMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/** IndexDesignerDialog 公开属性契约 */
export interface IndexDesignerDialogProps {
  open: boolean;
  driver: DriverKind;
  database: string;
  schema: string | null;
  table: string;
  columns: ColumnMeta[];
  indexes: IndexMeta[];
  onOpenChange: (open: boolean) => void;
  onApplied: () => Promise<void>;
}

/**
 * 索引设计器（Apple macOS Sheet 风格，FR-253）：
 * - 上半区管理现有非主键索引（SQLite 隐式索引自动标记并保护禁止误删）；
 * - 下半区支持按顺序点击勾选复合索引列，胶囊上显示 `1 colA` / `2 colB` 明确呈现联合索引左前缀顺序；
 * - 同屏附带可折叠实时 SQL 预览托盘，每条语句经二次确认后执行。
 */
export function IndexDesignerDialog({
  open,
  driver,
  database,
  schema,
  table,
  columns,
  indexes,
  onOpenChange,
  onApplied,
}: IndexDesignerDialogProps) {
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const confirm = useConfirmStore((s) => s.confirm);
  const [name, setName] = useState("");
  const [unique, setUnique] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
  }, [open, table]);

  const operationTarget = useMemo(
    () =>
      createOperationTarget(activeConnection, {
        database,
        schema: driver === "postgresql" ? schema : null,
        table,
      }),
    [activeConnection, database, driver, schema, table],
  );

  const input = useMemo(
    () => ({
      driver,
      database,
      schema,
      table,
      name,
      columns: selected,
      unique,
    }),
    [driver, database, schema, table, name, selected, unique],
  );

  const validation = validateCreateIndex(input);
  const sqlPreview = validation ? "" : buildCreateIndexSql(input);
  const droppable = indexes.filter((index) => index.indexType !== "PRIMARY");

  function toggleColumn(column: string) {
    setSelected((items) =>
      items.includes(column)
        ? items.filter((item) => item !== column)
        : [...items, column],
    );
  }

  async function runSql(sql: string) {
    const openId = useSessionStore.getState().openId;
    if (!openId) {
      setError("当前没有打开的连接");
      return false;
    }
    setSaving(true);
    setError(null);
    try {
      await dbApi.query(openId, sql, { allowWrite: true, database, schema });
      await onApplied();
      return true;
    } catch (err) {
      setError(translateError(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (validation) {
      setError(validation);
      return;
    }
    const sql = buildCreateIndexSql(input);
    const ok = await confirm({
      title: "创建索引",
      message: `确定在表「${table}」上创建${unique ? "唯一" : ""}索引「${name.trim()}」吗？`,
      sql,
      target: operationTarget,
      confirmText: "创建索引",
    });
    if (!ok) return;
    const applied = await runSql(sql);
    if (applied) {
      setName("");
      setUnique(false);
      setSelected([]);
    }
  }

  async function onDrop(index: IndexMeta) {
    if (driver === "sqlite" && isSqliteImplicitIndex(index.name)) return;
    const sql = buildDropIndexSql({
      driver,
      database,
      schema,
      table,
      name: index.name,
    });
    const ok = await confirm({
      title: "删除索引",
      message: `确定删除表「${table}」上的索引「${index.name}」吗？此操作可能影响查询性能。`,
      sql,
      target: operationTarget,
      confirmText: "删除索引",
      danger: true,
    });
    if (!ok) return;
    await runSql(sql);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sheet"
        className="sm:max-w-xl max-h-[85vh]"
        showCloseButton={false}
      >
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* 固定 Sheet 头部 */}
          <DialogHeader className="shrink-0 border-b border-border bg-sidebar/55 px-5 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ListTreeIcon
                  className="size-4 text-primary-accent"
                  strokeWidth={1.75}
                />
                <DialogTitle>索引设计器</DialogTitle>
              </div>
              <ConnectionIdentityBadge
                target={operationTarget}
                variant="sheet"
              />
            </div>
          </DialogHeader>

          {/* 独立可滚动正文区 */}
          <DialogBody className="flex flex-col gap-4">
            {/* 现有非主键索引卡片 */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-foreground">
                  现有非主键索引
                </span>
                <Badge variant="muted" size="xs" className="tabular-nums">
                  {droppable.length}
                </Badge>
              </div>

              {droppable.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-sidebar/35 px-3 py-3 text-xs text-muted-foreground">
                  当前表暂无可管理的非主键索引
                </div>
              ) : (
                <ul className="max-h-36 divide-y divide-grid-border overflow-auto rounded-xl border border-border bg-card text-xs">
                  {droppable.map((index) => {
                    const implicit =
                      driver === "sqlite" && isSqliteImplicitIndex(index.name);
                    return (
                      <li
                        key={index.name}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="truncate font-mono font-medium text-foreground"
                            title={index.name}
                          >
                            {index.name}
                          </span>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            ({index.columns.join(", ")})
                          </span>
                          {index.unique && (
                            <Badge variant="info" size="xs">
                              UNIQUE
                            </Badge>
                          )}
                          {implicit && (
                            <Badge
                              variant="muted"
                              size="xs"
                              title="SQLite 自动生成的约束隐式索引，不可直接删除"
                            >
                              系统隐式
                            </Badge>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={saving || implicit}
                          onClick={() => void onDrop(index)}
                          className="h-6 shrink-0 px-1.5 text-danger-foreground hover:bg-danger-subtle hover:text-danger-foreground"
                        >
                          <Trash2Icon className="size-3" strokeWidth={1.75} />
                          删除
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* 新建索引卡片 */}
            <section className="flex flex-col gap-3 rounded-xl border border-border bg-sidebar/35 p-3.5">
              <span className="text-xs font-semibold text-foreground">
                新建索引
              </span>

              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-xs">
                  <span className="font-medium text-foreground">索引名称</span>
                  <Input
                    sizeVariant="sm"
                    value={name}
                    disabled={saving}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={`idx_${table}_col`}
                    spellCheck={false}
                    className="font-mono"
                  />
                </label>

                <div className="flex h-7 items-center gap-2 rounded-lg border border-border bg-card px-2.5">
                  <Switch
                    id="index-unique-switch"
                    size="sm"
                    checked={unique}
                    disabled={saving}
                    onCheckedChange={setUnique}
                  />
                  <label
                    htmlFor="index-unique-switch"
                    className="cursor-pointer text-xs font-medium text-foreground select-none"
                  >
                    唯一索引
                  </label>
                </div>
              </div>

              {/* 有序编号胶囊列选择（明确呈现复合索引左前缀顺序） */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>选择索引列（按点击先后决定联合索引左前缀顺序）</span>
                  {selected.length > 0 && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setSelected([])}
                      className="text-primary-accent hover:underline"
                    >
                      清空已选
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {columns.map((column) => {
                    const orderIndex = selected.indexOf(column.name);
                    const isChecked = orderIndex >= 0;
                    return (
                      <label
                        key={column.name}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-mono transition-all select-none focus-within:ring-2 focus-within:ring-ring",
                          isChecked
                            ? "border-primary/45 bg-primary-subtle text-foreground shadow-2xs"
                            : "border-border bg-card text-muted-foreground hover:border-input hover:text-foreground",
                          saving && "pointer-events-none opacity-50",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={saving}
                          onChange={() => toggleColumn(column.name)}
                          className="sr-only"
                        />
                        {isChecked ? (
                          <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground tabular-nums">
                            {orderIndex + 1}
                          </span>
                        ) : (
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-muted-foreground/40"
                          />
                        )}
                        <span>{column.name}</span>
                      </label>
                    );
                  })}
                </div>

                {selected.length > 1 && (
                  <p className="font-mono text-[11px] text-muted-foreground">
                    联合索引列序：{selected.join(" → ")}
                  </p>
                )}
              </div>
            </section>

            {/* 同屏可折叠实时 SQL 预览托盘 */}
            <SqlPreviewTray
              sql={sqlPreview}
              hint={validation}
              invalid={Boolean(validation)}
              maxHeightClassName="max-h-28"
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
              关闭
            </Button>
            <Button type="submit" disabled={saving || validation !== null}>
              {saving ? "执行中…" : "创建索引"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
