"use client";

import { memo } from "react";
import {
  ArrowUpRightIcon,
  AsteriskIcon,
  HashIcon,
  KeyRoundIcon,
  Link2Icon,
  Table2Icon,
} from "lucide-react";

import {
  ER_HEADER_HEIGHT,
  ER_NODE_PADDING,
  ER_ROW_HEIGHT,
  type ErColumn,
  type ErNode,
} from "@/lib/schema-er";
import { cn } from "@/lib/utils";

export interface ErEntityCardProps {
  node: ErNode;
  collapsed: boolean;
  selected: boolean;
  dimmed: boolean;
  onPointerDown: (event: React.PointerEvent, node: ErNode) => void;
  onClick: (node: ErNode) => void;
  /** 显式跳转查看该表数据 */
  onOpenTable?: (node: ErNode) => void;
}

/**
 * ER 实体卡片（Apple Freeform / Xcode 风格）：
 * 表头高度、列行高与底部留白严格派生自 schema-er 常量，保证连线端口像素级对准；
 * 折叠态真实卸载列 DOM，避免大库下隐藏节点占用渲染开销。
 */
export const ErEntityCard = memo(function ErEntityCard({
  node,
  collapsed,
  selected,
  dimmed,
  onPointerDown,
  onClick,
  onOpenTable,
}: ErEntityCardProps) {
  const showColumns = !collapsed && node.columns.length > 0;

  return (
    <div
      data-testid={`er-entity-${node.name}`}
      onPointerDown={(event) => onPointerDown(event, node)}
      onClick={() => onClick(node)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onOpenTable?.(node);
      }}
      className={cn(
        "group absolute cursor-pointer overflow-hidden rounded-xl border bg-card transition-[opacity,box-shadow,border-color] duration-150",
        selected
          ? "border-primary-accent shadow-lg ring-2 ring-primary-accent/25"
          : "border-border shadow-sm hover:border-foreground/20 hover:shadow-md",
        dimmed && "opacity-30",
      )}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        zIndex: selected ? 3 : 1,
        paddingBottom: showColumns ? ER_NODE_PADDING : 0,
      }}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 px-2.5",
          showColumns && "border-b",
          selected
            ? "border-primary-accent/25 bg-primary-subtle"
            : "border-border bg-sidebar/80",
        )}
        style={{ height: ER_HEADER_HEIGHT }}
      >
        <Table2Icon
          className={cn(
            "size-3.5 shrink-0",
            selected ? "text-primary-accent" : "text-muted-foreground",
          )}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span
          className="max-w-[70%] shrink-0 truncate text-[12px] font-semibold tracking-tight text-foreground"
          title={node.comment ? `${node.name} — ${node.comment}` : node.name}
        >
          {node.name}
        </span>
        {node.comment && (
          <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">
            {node.comment}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
          {node.columns.length}
        </span>
        {selected && onOpenTable && (
          <button
            type="button"
            aria-label={`查看 ${node.name} 表数据`}
            title="打开表数据浏览"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onOpenTable(node);
            }}
            className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-primary-accent transition-colors hover:bg-primary/15"
          >
            <ArrowUpRightIcon className="size-3.5" strokeWidth={2} />
          </button>
        )}
      </div>
      {showColumns &&
        node.columns.map((column) => (
          <ErColumnRow key={column.name} column={column} />
        ))}
    </div>
  );
});

/** 实体卡片中的单列行：固定 ER_ROW_HEIGHT 像素高，保证外键端口对齐 */
function ErColumnRow({ column }: { column: ErColumn }) {
  return (
    <div
      data-column={column.name}
      className={cn(
        "flex items-center gap-1.5 px-2.5 text-[11px]",
        column.primary && "bg-warning-subtle/35",
      )}
      style={{ height: ER_ROW_HEIGHT }}
      title={
        column.comment
          ? `${column.name} (${column.dataType}) — ${column.comment}`
          : `${column.name} (${column.dataType})`
      }
    >
      <ColumnKeyIcon column={column} />
      <span
        className={cn(
          "max-w-[62%] shrink-0 truncate",
          column.primary
            ? "font-semibold text-foreground"
            : column.foreign
              ? "font-medium text-foreground"
              : "text-foreground/85",
        )}
      >
        {column.name}
      </span>
      {column.comment && (
        <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground/85">
          {column.comment}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-[10px] text-muted-foreground">
        <span className="truncate">{column.dataType}</span>
        {!column.nullable && (
          <span
            title="NOT NULL"
            className="font-sans text-[9px] font-semibold text-warning-foreground"
          >
            *
          </span>
        )}
      </span>
    </div>
  );
}

/** 行首键位图标：主键 / 外键 / 唯一 / 索引 / 普通列占位（统一 Lucide，零 Emoji） */
function ColumnKeyIcon({ column }: { column: ErColumn }) {
  if (column.primary) {
    return (
      <KeyRoundIcon
        className="size-3 shrink-0 text-warning"
        strokeWidth={2}
        aria-label="主键"
      />
    );
  }
  if (column.foreign) {
    return (
      <Link2Icon
        className="size-3 shrink-0 text-primary-accent"
        strokeWidth={2}
        aria-label="外键"
      />
    );
  }
  if (column.unique) {
    return (
      <AsteriskIcon
        className="size-3 shrink-0 text-chart-4"
        strokeWidth={2}
        aria-label="唯一"
      />
    );
  }
  if (column.indexed) {
    return (
      <HashIcon
        className="size-3 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
        aria-label="索引"
      />
    );
  }
  return <span className="size-3 shrink-0" aria-hidden="true" />;
}
