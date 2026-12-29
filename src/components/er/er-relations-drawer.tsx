"use client";

import { useState } from "react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  Link2Icon,
  Table2Icon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ErVisualEdge } from "@/lib/er-virtual-relations";
import type { ErNode } from "@/lib/schema-er";
import { cn } from "@/lib/utils";

export interface ErRelationsDrawerProps {
  open: boolean;
  nodes: ErNode[];
  edges: ErVisualEdge[];
  unparsed: string[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onOpenTable: (node: ErNode) => void;
  onSelectEdge: (edgeId: string) => void;
}

/**
 * 键盘与无障碍友好的 ER 表/关系清单覆盖抽屉（Apple HIG §2.5 & §5.1）。
 * 允许不依赖画布拖拽即可遍历实体与外键、定位画布节点或直接跳转数据表浏览。
 */
export function ErRelationsDrawer({
  open,
  nodes,
  edges,
  unparsed,
  selectedNodeId,
  selectedEdgeId,
  onClose,
  onSelectNode,
  onOpenTable,
  onSelectEdge,
}: ErRelationsDrawerProps) {
  const [tab, setTab] = useState<"edges" | "tables">("edges");

  if (!open) return null;

  return (
    <aside
      aria-label="表与外键关系清单"
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      className="surface-frosted absolute top-14 left-3 bottom-3 z-20 flex w-76 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border border-border shadow-xl"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2.5">
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as "edges" | "tables")}
          className="gap-0"
        >
          <TabsList className="h-7">
            <TabsTrigger value="edges" className="h-6 px-2 text-xs">
              <Link2Icon className="size-3" strokeWidth={1.75} />
              外键 ({edges.length})
            </TabsTrigger>
            <TabsTrigger value="tables" className="h-6 px-2 text-xs">
              <Table2Icon className="size-3" strokeWidth={1.75} />
              表 ({nodes.length})
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="关闭关系清单"
          onClick={onClose}
        >
          <XIcon className="size-3.5" strokeWidth={1.75} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tab === "edges" ? (
          <div className="flex flex-col gap-1">
            {edges.map((edge) => {
              const active = selectedEdgeId === edge.id;
              return (
                <button
                  key={edge.id}
                  type="button"
                  onClick={() => onSelectEdge(edge.id)}
                  className={cn(
                    "flex flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors",
                    active
                      ? "border-primary-accent/40 bg-primary-subtle text-foreground"
                      : "border-transparent hover:bg-accent/70",
                  )}
                >
                  <div className="flex items-center gap-1 font-mono text-[11px] font-medium text-foreground">
                    <span className="truncate">
                      {edge.from}.{edge.fromColumns.join(",")}
                    </span>
                    <ArrowRightIcon
                      className="size-3 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span className="truncate">
                      {edge.to}.{edge.toColumns.join(",")}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-[10px] text-muted-foreground">
                      {edge.label}
                    </span>
                    {edge.inferred && (
                      <Badge variant="info" size="xs" className="shrink-0">
                        命名推断
                      </Badge>
                    )}
                  </div>
                </button>
              );
            })}
            {edges.length === 0 && (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                当前筛选范围内无外键关系
              </p>
            )}
            {unparsed.length > 0 && (
              <div className="mt-2 rounded-lg border border-warning/30 bg-warning-subtle/50 p-2 text-[11px] text-warning-foreground">
                <p className="font-medium">无法连线的外键 ({unparsed.length})</p>
                <p className="mt-0.5 break-all font-mono text-[10px] opacity-85">
                  {unparsed.join("，")}
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {nodes.map((node) => {
              const active = selectedNodeId === node.id;
              return (
                <div
                  key={node.id}
                  className={cn(
                    "flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors",
                    active
                      ? "bg-primary-subtle text-foreground"
                      : "hover:bg-accent/70",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <Table2Icon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {node.name}
                    </span>
                    <Badge variant="muted" size="xs" className="ml-auto tabular-nums">
                      {node.columns.length} 列
                    </Badge>
                  </button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`打开 ${node.name}`}
                    title="打开表数据浏览"
                    onClick={() => onOpenTable(node)}
                  >
                    <ArrowUpRightIcon className="size-3" strokeWidth={1.75} />
                  </Button>
                </div>
              );
            })}
            {nodes.length === 0 && (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                没有匹配的表
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
