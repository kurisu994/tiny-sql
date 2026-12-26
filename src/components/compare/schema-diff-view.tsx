"use client";

import { useMemo, useState } from "react";
import {
  Columns3Icon,
  KeyRoundIcon,
  ListTreeIcon,
  SearchIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  tableCounts,
  type ColumnChangeKind,
  type ColumnDiff,
  type SchemaDiffResult,
  type TableDiff,
  type TableDiffStatus,
} from "@/lib/schema-diff";
import { cn } from "@/lib/utils";

export interface SchemaDiffViewProps {
  diff: SchemaDiffResult;
  selectedTable: string | null;
  onSelectTable: (name: string) => void;
}

const CHANGE_LABELS: Record<ColumnChangeKind, string> = {
  type: "类型",
  nullable: "可空性",
  default: "默认值",
  comment: "注释",
};

/** 返回表差异状态对应的展示文案与语义徽章变体 */
function statusMeta(status: TableDiffStatus): {
  label: string;
  variant: "info" | "success" | "warning" | "muted";
} {
  switch (status) {
    case "leftOnly":
      return { label: "仅左", variant: "info" };
    case "rightOnly":
      return { label: "仅右", variant: "success" };
    case "changed":
      return { label: "变更", variant: "warning" };
    default:
      return { label: "一致", variant: "muted" };
  }
}

/**
 * Kaleidoscope / Git Tower 风格双栏结构差异检视器：
 * 左侧支持关键字检索、语义状态胶囊筛选与隐藏一致表；右侧按列/索引/约束分组卡片展示变更前后详情。
 */
export function SchemaDiffView({
  diff,
  selectedTable,
  onSelectTable,
}: SchemaDiffViewProps) {
  const [hideEqual, setHideEqual] = useState(true);
  const [statusFilter, setStatusFilter] = useState<TableDiffStatus | "all">("all");
  const [search, setSearch] = useState("");

  const counts = useMemo(() => tableCounts(diff), [diff]);

  const visibleTables = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return diff.tables.filter((table) => {
      if (statusFilter !== "all" && table.status !== statusFilter) return false;
      if (statusFilter === "all" && hideEqual && table.status === "equal") return false;
      if (keyword && !table.name.toLowerCase().includes(keyword)) return false;
      return true;
    });
  }, [diff.tables, hideEqual, search, statusFilter]);

  const selected = diff.tables.find((table) => table.name === selectedTable) ?? null;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[17.5rem_1fr]">
      {/* 左栏：表差异清单 */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
        <div className="flex shrink-0 flex-col gap-2 border-b border-border bg-sidebar/60 p-2.5">
          <div className="relative flex items-center">
            <SearchIcon
              className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <Input
              sizeVariant="sm"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="筛选表名…"
              aria-label="筛选结构差异表名"
              className="h-7 pl-7 pr-6 text-xs"
            />
            {search && (
              <button
                type="button"
                aria-label="清除表名筛选"
                onClick={() => setSearch("")}
                className="absolute right-1.5 flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3" strokeWidth={1.75} />
              </button>
            )}
          </div>

          {/* 交互式语义状态统计筛选胶囊 */}
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { key: "all", label: "全部", count: diff.tables.length },
                { key: "changed", label: "变更", count: counts.changed },
                { key: "leftOnly", label: "仅左", count: counts.leftOnly },
                { key: "rightOnly", label: "仅右", count: counts.rightOnly },
                { key: "equal", label: "一致", count: counts.equal },
              ] as const
            ).map((chip) => {
              const active = statusFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setStatusFilter(chip.key)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium transition-colors tabular-nums",
                    active
                      ? "border-primary/40 bg-primary-subtle text-primary-accent"
                      : "border-transparent bg-muted/70 text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{chip.label}</span>
                  <span className="opacity-80">{chip.count}</span>
                </button>
              );
            })}
          </div>

          {statusFilter === "all" && (
            <label className="flex cursor-pointer items-center justify-between text-[11px] text-muted-foreground select-none">
              <span>隐藏结构一致的表</span>
              <Switch
                size="sm"
                checked={hideEqual}
                onCheckedChange={setHideEqual}
                aria-label="隐藏一致表"
              />
            </label>
          )}
        </div>

        <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {visibleTables.map((table) => {
            const meta = statusMeta(table.status);
            const active = selectedTable === table.name;
            return (
              <li key={table.name}>
                <button
                  type="button"
                  onClick={() => onSelectTable(table.name)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
                    active
                      ? "bg-primary-subtle text-foreground"
                      : "hover:bg-accent/70",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Table2Icon
                      className={cn(
                        "size-3.5 shrink-0",
                        active ? "text-primary-accent" : "text-muted-foreground",
                      )}
                      strokeWidth={1.75}
                    />
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {table.name}
                    </span>
                  </span>
                  <Badge variant={meta.variant} size="xs">
                    {meta.label}
                  </Badge>
                </button>
              </li>
            );
          })}
          {visibleTables.length === 0 && (
            <li className="px-3 py-8 text-center text-xs text-muted-foreground">
              {diff.tables.length === 0 ? "两侧库中均无基表" : "当前筛选下没有可见差异"}
            </li>
          )}
        </ul>
      </div>

      {/* 右栏：单表列 / 索引 / 约束详情 */}
      <div className="min-h-0 overflow-y-auto rounded-xl border border-border bg-card p-3.5 shadow-2xs">
        {selected ? (
          <TableDiffDetail table={selected} />
        ) : (
          <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Table2Icon className="size-7 opacity-40" strokeWidth={1.5} />
            <p className="text-xs">从左侧选择一张表，查看列、索引与约束的详细对照</p>
          </div>
        )}
      </div>
    </div>
  );
}

function TableDiffDetail({ table }: { table: TableDiff }) {
  const meta = statusMeta(table.status);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2.5">
        <Table2Icon className="size-4 text-primary-accent" strokeWidth={1.75} />
        <h3 className="font-mono text-sm font-semibold text-foreground">{table.name}</h3>
        <Badge variant={meta.variant} size="sm">
          {meta.label}
        </Badge>
        {table.commentChanged && (
          <Badge variant="muted" size="xs">
            表注释不同（同步时默认忽略）
          </Badge>
        )}
      </div>

      {/* 分组卡片 1：列对照 */}
      <section className="overflow-hidden rounded-xl border border-border">
        <div className="flex items-center gap-1.5 border-b border-border bg-sidebar/60 px-3 py-2 text-xs font-semibold text-foreground">
          <Columns3Icon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          <span>列 ({table.columns.length})</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-grid-border bg-muted/35 text-[11px] text-muted-foreground">
                <th className="px-3 py-1.5 font-medium">列名</th>
                <th className="px-3 py-1.5 font-medium">左侧定义</th>
                <th className="px-3 py-1.5 font-medium">右侧定义</th>
                <th className="px-3 py-1.5 font-medium">差异</th>
              </tr>
            </thead>
            <tbody>
              {table.columns.map((column) => (
                <ColumnDiffRow key={column.name} column={column} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 分组卡片 2：索引对照 */}
      <section className="overflow-hidden rounded-xl border border-border">
        <div className="flex items-center gap-1.5 border-b border-border bg-sidebar/60 px-3 py-2 text-xs font-semibold text-foreground">
          <ListTreeIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          <span>索引 ({table.indexes.length})</span>
        </div>
        {table.indexes.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">无索引记录</p>
        ) : (
          <div className="divide-y divide-grid-border">
            {table.indexes.map((index) => {
              const badge = !index.left
                ? { label: "+ 仅右", variant: "success" as const }
                : !index.right
                  ? { label: "- 仅左", variant: "info" as const }
                  : index.changed
                    ? { label: "~ 变更", variant: "warning" as const }
                    : { label: "一致", variant: "muted" as const };
              return (
                <div
                  key={index.name}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs",
                    badge.variant === "warning" && "bg-warning-subtle/35",
                    badge.variant === "info" && "bg-info-subtle/35",
                    badge.variant === "success" && "bg-success-subtle/35",
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono font-medium text-foreground">
                      {index.name}
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      左：{index.left ? `${index.left.unique ? "UNIQUE " : ""}(${index.left.columns.join(", ")})` : "—"}
                      {" · "}
                      右：{index.right ? `${index.right.unique ? "UNIQUE " : ""}(${index.right.columns.join(", ")})` : "—"}
                    </span>
                  </div>
                  <Badge variant={badge.variant} size="xs">
                    {badge.label}
                  </Badge>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 分组卡片 3：约束对照 */}
      <section className="overflow-hidden rounded-xl border border-border">
        <div className="flex items-center gap-1.5 border-b border-border bg-sidebar/60 px-3 py-2 text-xs font-semibold text-foreground">
          <KeyRoundIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          <span>约束 ({table.constraints.length})</span>
        </div>
        {table.constraints.length === 0 ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">无约束记录</p>
        ) : (
          <div className="divide-y divide-grid-border">
            {table.constraints.map((constraint) => {
              const badge = !constraint.left
                ? { label: "+ 仅右", variant: "success" as const }
                : !constraint.right
                  ? { label: "- 仅左", variant: "info" as const }
                  : constraint.changed
                    ? { label: "~ 变更", variant: "warning" as const }
                    : { label: "一致", variant: "muted" as const };
              const typeLabel =
                constraint.left?.constraintType ?? constraint.right?.constraintType ?? "";
              return (
                <div
                  key={constraint.name}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs",
                    badge.variant === "warning" && "bg-warning-subtle/35",
                    badge.variant === "info" && "bg-info-subtle/35",
                    badge.variant === "success" && "bg-success-subtle/35",
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 font-mono font-medium text-foreground">
                      <span>{constraint.name}</span>
                      <Badge variant="outline" size="xs">
                        {typeLabel}
                      </Badge>
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      左：
                      {constraint.left
                        ? `(${constraint.left.columns.join(", ")})${constraint.left.reference ? ` → ${constraint.left.reference}` : ""}`
                        : "—"}
                      {" · "}
                      右：
                      {constraint.right
                        ? `(${constraint.right.columns.join(", ")})${constraint.right.reference ? ` → ${constraint.right.reference}` : ""}`
                        : "—"}
                    </span>
                  </div>
                  <Badge variant={badge.variant} size="xs">
                    {badge.label}
                  </Badge>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function ColumnDiffRow({ column }: { column: ColumnDiff }) {
  const structuralChanges = column.changes.filter((c) => c !== "comment");
  const isLeftOnly = column.left !== null && column.right === null;
  const isRightOnly = column.left === null && column.right !== null;
  const isModified = structuralChanges.length > 0;

  return (
    <tr
      className={cn(
        "border-b border-grid-border last:border-b-0",
        isLeftOnly && "bg-info-subtle/40",
        isRightOnly && "bg-success-subtle/40",
        isModified && "bg-warning-subtle/45",
      )}
    >
      <td className="px-3 py-1.5 font-mono font-medium text-foreground">
        {column.name}
      </td>
      <td className="px-3 py-1.5 font-mono text-[11px] text-foreground/85">
        {column.left ? (
          <span>
            {column.left.dataType}
            {!column.left.nullable ? " NOT NULL" : ""}
            {column.left.defaultValue !== null ? ` DEFAULT ${column.left.defaultValue}` : ""}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-1.5 font-mono text-[11px] text-foreground/85">
        {column.right ? (
          <span>
            {column.right.dataType}
            {!column.right.nullable ? " NOT NULL" : ""}
            {column.right.defaultValue !== null ? ` DEFAULT ${column.right.defaultValue}` : ""}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-1.5">
        {isLeftOnly ? (
          <Badge variant="info" size="xs">
            仅左
          </Badge>
        ) : isRightOnly ? (
          <Badge variant="success" size="xs">
            仅右
          </Badge>
        ) : isModified ? (
          <div className="flex flex-wrap gap-1">
            {structuralChanges.map((change) => (
              <Badge key={change} variant="warning" size="xs">
                {CHANGE_LABELS[change]}
              </Badge>
            ))}
          </div>
        ) : column.changes.includes("comment") ? (
          <Badge variant="muted" size="xs">
            仅注释
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
    </tr>
  );
}
