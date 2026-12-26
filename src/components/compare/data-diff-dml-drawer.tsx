"use client";

import { useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";

export interface DataDiffDmlDrawerProps {
  selectedCount: number;
  hiddenSelectedCount: number;
  selectedDeleteCount: number;
  editsCount: number;
  dmlPreview: string;
  destReadOnly: boolean;
  applying: boolean;
  onApply: () => void;
}

/**
 * Data Diff 底部按需展开的参数化 DML 预览抽屉：
 * 未勾选时折叠成单行状态条，勾选后透明播报隐藏已选行与删除条数并支持独立滚动与复制。
 */
export function DataDiffDmlDrawer({
  selectedCount,
  hiddenSelectedCount,
  selectedDeleteCount,
  editsCount,
  dmlPreview,
  destReadOnly,
  applying,
  onApply,
}: DataDiffDmlDrawerProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  async function copyDml() {
    if (!dmlPreview) return;
    try {
      await navigator.clipboard.writeText(dmlPreview);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板权限受限时静默忽略
    }
  }

  return (
    <div className="shrink-0 overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
      <div className="flex flex-wrap items-center gap-2 bg-sidebar/60 px-3 py-2">
        {selectedCount > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground hover:text-primary-accent"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
            ) : (
              <ChevronUpIcon className="size-3.5" strokeWidth={1.75} />
            )}
            <span className="tabular-nums">
              已选择 {selectedCount} 行
              {hiddenSelectedCount > 0
                ? `（其中 ${hiddenSelectedCount} 行被当前筛选隐藏${selectedDeleteCount > 0 ? `，含 ${selectedDeleteCount} 条删除` : ""}）`
                : selectedDeleteCount > 0
                  ? `（含 ${selectedDeleteCount} 条删除）`
                  : ""}
            </span>
          </button>
        ) : (
          <span className="text-xs text-muted-foreground">
            未勾选任何差异行 · 勾选后可展开单事务参数化 DML 预览并同步
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {selectedCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copyDml()}
            >
              {copied ? (
                <>
                  <CheckIcon className="size-3.5 text-success" strokeWidth={2} />
                  已复制
                </>
              ) : (
                <>
                  <CopyIcon className="size-3.5" strokeWidth={1.75} />
                  复制 DML
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={selectedDeleteCount > 0 ? "destructive" : "default"}
            disabled={destReadOnly || applying || editsCount === 0}
            onClick={onApply}
          >
            {applying
              ? "同步中…"
              : editsCount > 0
                ? `预览并同步 ${editsCount} 行`
                : "预览并同步到目标"}
          </Button>
        </div>
      </div>

      {selectedCount > 0 && expanded && (
        <pre className="max-h-44 overflow-auto border-t border-border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground select-text">
          {dmlPreview}
        </pre>
      )}
    </div>
  );
}
