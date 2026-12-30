"use client";

import { useState } from "react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  CopyIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 单条预览语句（支持按句标注危险状态） */
export interface PreviewStatementItem {
  sql: string;
  dangerous?: boolean;
}

export interface SqlPreviewTrayProps {
  /** 预览标题，默认「实时 SQL 预览」 */
  title?: string;
  /** 纯文本预览（当未传 statements 时渲染） */
  sql?: string;
  /** 结构化语句列表（用于逐句高亮危险 ALTER 语句） */
  statements?: PreviewStatementItem[];
  /** 校验提示或空状态提示 */
  hint?: string | null;
  /** 是否存在校验错误 */
  invalid?: boolean;
  /** 校验失败时的徽章文案（缺省按 hint 语义自动区分「校验未通过」与「待填写必填项」） */
  invalidLabel?: string;
  /** 默认展开状态，默认 true */
  defaultExpanded?: boolean;
  /** 最大滚动高度类名，默认 max-h-36 */
  maxHeightClassName?: string;
  className?: string;
}

/**
 * 可折叠等宽实时 SQL 预览托盘（Apple HIG §4.6）：
 * 同屏展示 DDL 实时预览，避免在「列定义 / SQL 预览」Tab 间来回切换引发弹窗高度跳动。
 */
export function SqlPreviewTray({
  title = "实时 SQL 预览",
  sql,
  statements,
  hint,
  invalid = false,
  invalidLabel,
  defaultExpanded = true,
  maxHeightClassName = "max-h-36",
  className,
}: SqlPreviewTrayProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);

  const hasStatements = Array.isArray(statements) && statements.length > 0;
  const dangerCount = hasStatements
    ? statements.filter((item) => item.dangerous).length
    : 0;
  const copyPayload = hasStatements
    ? statements.map((item) => item.sql).join("\n")
    : (sql ?? "");
  const canCopy = !invalid && copyPayload.trim().length > 0 && !copyPayload.trim().startsWith("--");

  async function handleCopy() {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(copyPayload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 忽略剪贴板权限错误
    }
  }

  const resolvedInvalidLabel =
    invalidLabel ??
    (hint && /不合法|不支持|不能|重复|必须|要求|无效|非法/.test(hint)
      ? "校验未通过"
      : "待填写必填项");

  return (
    <div
      data-slot="sql-preview-tray"
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-sidebar/60",
        className,
      )}
    >
      {/* 托盘标题栏 */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="flex min-w-0 items-center gap-1.5 text-left text-xs font-medium text-foreground/90 hover:text-foreground"
        >
          {expanded ? (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          ) : (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
          )}
          <Code2Icon className="size-3.5 text-primary-accent" strokeWidth={1.75} />
          <span>{title}</span>
          {invalid ? (
            <Badge variant="warning" size="xs">
              {resolvedInvalidLabel}
            </Badge>
          ) : dangerCount > 0 ? (
            <Badge variant="danger" size="xs" className="tabular-nums">
              <AlertTriangleIcon className="size-2.5" strokeWidth={2} />
              含 {dangerCount} 条危险变更
            </Badge>
          ) : hasStatements ? (
            <Badge variant="muted" size="xs" className="tabular-nums">
              {statements.length} 条语句
            </Badge>
          ) : null}
        </button>

        {canCopy && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void handleCopy()}
            className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <>
                <CheckIcon className="size-3 text-success" strokeWidth={2} />
                已复制
              </>
            ) : (
              <>
                <CopyIcon className="size-3" strokeWidth={1.75} />
                复制 SQL
              </>
            )}
          </Button>
        )}
      </div>

      {/* 可折叠等宽 SQL 展示体 */}
      {expanded && (
        <div
          className={cn(
            "overflow-auto border-t border-border bg-background/85 p-2.5 font-mono text-[11.5px] leading-5 dark:bg-background/60",
            maxHeightClassName,
          )}
        >
          {hint ? (
            <p
              className={cn(
                "text-xs",
                invalid ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              -- {hint}
            </p>
          ) : hasStatements ? (
            <div className="flex flex-col gap-1">
              {statements.map((item, idx) => (
                <div
                  key={idx}
                  className={cn(
                    "flex items-start justify-between gap-2 rounded-md px-2 py-1",
                    item.dangerous
                      ? "border-l-2 border-danger bg-danger-subtle/50 text-foreground"
                      : "text-foreground/90",
                  )}
                >
                  <code className="min-w-0 flex-1 whitespace-pre-wrap break-all select-text">
                    {item.sql}
                  </code>
                  {item.dangerous && (
                    <Badge variant="danger" size="xs" className="mt-0.5 shrink-0">
                      危险
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <pre className="whitespace-pre-wrap break-all text-foreground/90 select-text">
              {sql || "-- 暂无语句"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
