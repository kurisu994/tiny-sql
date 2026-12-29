"use client";

import {
  CheckIcon,
  Code2Icon,
  Columns3Icon,
  CopyIcon,
  InfoIcon,
  KeyRoundIcon,
  ListTreeIcon,
  ShieldCheckIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isSqliteImplicitIndex } from "@/lib/ddl";
import type {
  ColumnMeta,
  ConstraintMeta,
  DriverKind,
  IndexMeta,
  TriggerMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 根据约束类型返回语义徽章变体 */
function constraintBadgeVariant(
  type: string,
): "warning" | "info" | "secondary" | "outline" {
  const upper = type.toUpperCase();
  if (upper === "PRIMARY KEY") return "warning";
  if (upper === "FOREIGN KEY") return "info";
  if (upper === "UNIQUE") return "secondary";
  return "outline";
}

/** macOS Grouped Inset Card 分组容器 */
function StructureCard({
  icon: Icon,
  title,
  count,
  action,
  children,
}: {
  icon: typeof Columns3Icon;
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-sidebar/40 px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          <Icon className="size-3.5 text-primary-accent" strokeWidth={1.75} />
          <h3 className="text-xs font-semibold tracking-tight text-foreground">
            {title}
          </h3>
          {typeof count === "number" && (
            <Badge variant="muted" size="xs" className="tabular-nums">
              {count}
            </Badge>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Th({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <th className={cn("px-3 py-1.5 font-medium", className)}>{children}</th>
  );
}

function Td({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <td className={cn("px-3 py-2 align-middle", className)}>{children}</td>
  );
}

/** 列定义卡片（首列统一 w-[24%] 对齐） */
export function ColumnsStructureCard({ columns }: { columns: ColumnMeta[] }) {
  return (
    <StructureCard icon={Columns3Icon} title="列定义" count={columns.length}>
      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr className="border-b border-border bg-sidebar/55 text-left text-[11px] font-medium text-muted-foreground">
              <Th className="w-[24%]">名称</Th>
              <Th className="w-[22%]">类型</Th>
              <Th className="w-[12%]">约束</Th>
              <Th className="w-[18%]">默认值</Th>
              <Th className="w-[24%]">注释</Th>
            </tr>
          </thead>
          <tbody>
            {columns.map((column, idx) => (
              <tr
                key={column.name}
                className={cn(
                  "border-b border-grid-border last:border-b-0",
                  idx % 2 === 1 && "bg-muted/20",
                )}
              >
                <Td className="font-mono font-medium text-foreground">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate" title={column.name}>
                      {column.name}
                    </span>
                    {column.columnKey === "PRI" && (
                      <Badge variant="warning" size="xs">
                        <KeyRoundIcon className="size-2.5" strokeWidth={2} />
                        PK
                      </Badge>
                    )}
                  </div>
                </Td>
                <Td className="truncate font-mono text-foreground/90">
                  <span title={column.dataType}>{column.dataType}</span>
                </Td>
                <Td>
                  {column.nullable ? (
                    <span className="text-[11px] text-muted-foreground">
                      可空
                    </span>
                  ) : (
                    <Badge variant="outline" size="xs">
                      NOT NULL
                    </Badge>
                  )}
                </Td>
                <Td className="truncate font-mono text-muted-foreground">
                  {column.defaultValue !== null ? (
                    <span title={column.defaultValue}>
                      {column.defaultValue}
                    </span>
                  ) : (
                    <span className="opacity-50">—</span>
                  )}
                </Td>
                <Td className="truncate text-muted-foreground">
                  <span title={column.comment ?? ""}>
                    {column.comment ?? ""}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </StructureCard>
  );
}

/** 索引分组卡片（标注 PRIMARY / UNIQUE 与 SQLite 隐式索引） */
export function IndexesStructureCard({
  driver,
  indexes,
}: {
  driver: DriverKind;
  indexes: IndexMeta[];
}) {
  return (
    <StructureCard icon={ListTreeIcon} title="索引" count={indexes.length}>
      {indexes.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-muted-foreground">暂无索引</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="border-b border-border bg-sidebar/55 text-left text-[11px] font-medium text-muted-foreground">
                <Th className="w-[24%]">名称</Th>
                <Th className="w-[40%]">包含列</Th>
                <Th className="w-[18%]">类型</Th>
                <Th className="w-[18%]">属性</Th>
              </tr>
            </thead>
            <tbody>
              {indexes.map((index, idx) => {
                const isPrimary = index.indexType === "PRIMARY";
                const isImplicit =
                  driver === "sqlite" && isSqliteImplicitIndex(index.name);
                return (
                  <tr
                    key={index.name}
                    className={cn(
                      "border-b border-grid-border last:border-b-0",
                      idx % 2 === 1 && "bg-muted/20",
                    )}
                  >
                    <Td className="truncate font-mono font-medium text-foreground">
                      <span title={index.name}>{index.name}</span>
                    </Td>
                    <Td className="truncate font-mono text-foreground/90">
                      <span title={index.columns.join(", ")}>
                        {index.columns.join(", ")}
                      </span>
                    </Td>
                    <Td className="text-muted-foreground">{index.indexType}</Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-1">
                        {isPrimary && (
                          <Badge variant="warning" size="xs">
                            PRIMARY
                          </Badge>
                        )}
                        {index.unique && !isPrimary && (
                          <Badge variant="info" size="xs">
                            UNIQUE
                          </Badge>
                        )}
                        {isImplicit && (
                          <Badge
                            variant="muted"
                            size="xs"
                            title="SQLite 由表内 UNIQUE / PRIMARY KEY 自动生成的隐式索引，不可单独删除"
                          >
                            隐式索引
                          </Badge>
                        )}
                        {!isPrimary && !index.unique && !isImplicit && (
                          <span className="text-[11px] text-muted-foreground">
                            普通
                          </span>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </StructureCard>
  );
}

/** 约束分组卡片（只读/视图态与 SQLite 不可删约束自动受保护） */
export function ConstraintsStructureCard({
  constraints,
  canMutate,
  isDroppable,
  onDropConstraint,
}: {
  constraints: ConstraintMeta[];
  canMutate: boolean;
  isDroppable: (constraint: ConstraintMeta) => boolean;
  onDropConstraint: (constraint: ConstraintMeta) => void;
}) {
  return (
    <StructureCard
      icon={ShieldCheckIcon}
      title="约束"
      count={constraints.length}
    >
      {constraints.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-muted-foreground">暂无约束</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="border-b border-border bg-sidebar/55 text-left text-[11px] font-medium text-muted-foreground">
                <Th className="w-[24%]">名称</Th>
                <Th className="w-[18%]">类型</Th>
                <Th className="w-[22%]">列</Th>
                <Th className={canMutate ? "w-[26%]" : "w-[36%]"}>
                  引用 / 定义
                </Th>
                {canMutate && <Th className="w-[10%] text-right">操作</Th>}
              </tr>
            </thead>
            <tbody>
              {constraints.map((constraint, idx) => {
                const droppable = isDroppable(constraint);
                return (
                  <tr
                    key={constraint.name}
                    className={cn(
                      "border-b border-grid-border last:border-b-0",
                      idx % 2 === 1 && "bg-muted/20",
                    )}
                  >
                    <Td className="truncate font-mono font-medium text-foreground">
                      <span title={constraint.name}>{constraint.name}</span>
                    </Td>
                    <Td>
                      <Badge
                        variant={constraintBadgeVariant(
                          constraint.constraintType,
                        )}
                        size="xs"
                      >
                        {constraint.constraintType}
                      </Badge>
                    </Td>
                    <Td className="truncate font-mono text-foreground/90">
                      <span title={constraint.columns.join(", ")}>
                        {constraint.columns.join(", ")}
                      </span>
                    </Td>
                    <Td className="truncate font-mono text-muted-foreground">
                      <span title={constraint.reference ?? ""}>
                        {constraint.reference ?? "—"}
                      </span>
                    </Td>
                    {canMutate && (
                      <Td className="text-right">
                        {droppable ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => onDropConstraint(constraint)}
                            className="h-6 px-1.5 text-danger-foreground hover:bg-danger-subtle hover:text-danger-foreground"
                          >
                            <Trash2Icon
                              className="size-3"
                              strokeWidth={1.75}
                            />
                            删除
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground/60">
                            —
                          </span>
                        )}
                      </Td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </StructureCard>
  );
}

/** 建表 / 视图定义 DDL 卡片（右上角提供一键复制 DDL 与 1.5s 已复制反馈） */
export function DdlStructureCard({
  title = "建表 DDL",
  ddl,
  ddlIsRebuild,
  copied,
  onCopy,
}: {
  title?: string;
  ddl: string;
  ddlIsRebuild: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <StructureCard
      icon={Code2Icon}
      title={title}
      action={
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!ddl}
          onClick={onCopy}
          className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {copied ? (
            <>
              <CheckIcon className="size-3 text-success" strokeWidth={2} />
              已复制
            </>
          ) : (
            <>
              <CopyIcon className="size-3" strokeWidth={1.75} />
              复制 DDL
            </>
          )}
        </Button>
      }
    >
      <div className="flex flex-col gap-2.5 p-3">
        {ddlIsRebuild && (
          <div className="flex items-center gap-1.5 rounded-lg border border-warning/25 bg-warning-subtle/50 px-2.5 py-1.5 text-[11px] text-warning-foreground">
            <InfoIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
            <span>
              PostgreSQL DDL 由元数据重建（供结构参考预览，非服务端原文）
            </span>
          </div>
        )}
        <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-sidebar/60 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-foreground select-text">
          {ddl || "-- 暂无 DDL"}
        </pre>
      </div>
    </StructureCard>
  );
}

/** 表级触发器结构卡片（R5）：展示名称、时机、事件与定义 SQL */
export function TriggersStructureCard({
  triggers,
}: {
  triggers: TriggerMeta[];
}) {
  return (
    <StructureCard icon={ZapIcon} title="触发器" count={triggers.length}>
      {triggers.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-muted-foreground">暂无触发器</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="border-b border-border bg-sidebar/55 text-left text-[11px] font-medium text-muted-foreground">
                <Th className="w-[24%]">名称</Th>
                <Th className="w-[14%]">时机</Th>
                <Th className="w-[18%]">事件</Th>
                <Th className="w-[44%]">定义 SQL</Th>
              </tr>
            </thead>
            <tbody>
              {triggers.map((trigger, idx) => (
                <tr
                  key={`${trigger.name}-${trigger.timing}-${trigger.event}`}
                  className={cn(
                    "border-b border-grid-border last:border-b-0",
                    idx % 2 === 1 && "bg-muted/20",
                  )}
                >
                  <Td className="truncate align-top font-mono font-medium text-foreground">
                    <span title={trigger.name}>{trigger.name}</span>
                  </Td>
                  <Td className="align-top">
                    <Badge variant="outline" size="xs" className="font-mono">
                      {trigger.timing}
                    </Badge>
                  </Td>
                  <Td className="align-top">
                    <Badge variant="secondary" size="xs" className="font-mono">
                      {trigger.event}
                    </Badge>
                  </Td>
                  <Td className="align-top">
                    <pre className="max-h-36 overflow-auto rounded-md border border-border bg-sidebar/60 px-2 py-1 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground select-text">
                      {trigger.statement || "—"}
                    </pre>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </StructureCard>
  );
}
