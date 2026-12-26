"use client";

import { useState } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RouteIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ExplainNode } from "@/lib/explain";

export interface ExplainPanelProps {
  nodes: ExplainNode[];
  truncated: boolean;
  aiEnabled: boolean;
  onOpenAiOptimize: () => void;
  onClose: () => void;
}

/**
 * 可折叠 SQL 执行计划树面板（Apple HIG §3.3.4）：
 * - 带柔和树形缩进引导线与高风险算子（全表扫描/额外排序/临时表/顺序扫描）琥珀徽章；
 * - 启用 BYOK AI 时提供一键「AI 索引优化建议」入口。
 */
export function ExplainPanel({
  nodes,
  truncated,
  aiEnabled,
  onOpenAiOptimize,
  onClose,
}: ExplainPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <div className="shrink-0 border-b border-border bg-sidebar/40 text-xs">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-primary"
        >
          {collapsed ? (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          ) : (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          )}
          <RouteIcon className="size-3.5 text-primary-accent" strokeWidth={1.75} />
          <span>执行计划</span>
          {truncated && (
            <Badge variant="warning" size="xs">
              <AlertTriangleIcon className="size-2.5" strokeWidth={2} />
              计划过大，已截断展示
            </Badge>
          )}
        </button>

        <div className="flex items-center gap-1.5">
          {aiEnabled && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onOpenAiOptimize}
              className="border-primary/30 bg-primary-subtle/60 text-primary hover:bg-primary-subtle dark:text-primary-accent"
            >
              <SparklesIcon className="size-3" strokeWidth={1.75} />
              AI 索引优化建议
            </Button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭执行计划"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="max-h-48 overflow-auto border-t border-border/70 bg-background px-3 py-2">
          <ExplainTreeBranch nodes={nodes} depth={0} />
        </div>
      )}
    </div>
  );
}

function ExplainTreeBranch({
  nodes,
  depth,
}: {
  nodes: ExplainNode[];
  depth: number;
}) {
  return (
    <ul
      className={
        depth > 0
          ? "mt-0.5 ml-3 border-l border-border/80 pl-3 font-mono leading-5"
          : "font-mono leading-5"
      }
    >
      {nodes.map((node, index) => (
        <li key={`${node.label}-${index}`} className="py-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-foreground">{node.label}</span>
            {node.hint && (
              <Badge variant="warning" size="xs" className="font-sans">
                {node.hint}
              </Badge>
            )}
          </div>
          {node.children.length > 0 && (
            <ExplainTreeBranch nodes={node.children} depth={depth + 1} />
          )}
        </li>
      ))}
    </ul>
  );
}
