"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckIcon, CopyIcon, InfoIcon, PlayIcon } from "lucide-react";

import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { SqlSnippet } from "@/lib/api/snippets";
import { pickSqlTabForSnippet } from "@/lib/command-palette";
import { connectionSafetyLine, isReadOnly } from "@/lib/connection-meta";
import { applySnippetParams } from "@/lib/snippet-params";
import { needsWriteConfirmation } from "@/lib/sql-guard";
import { useConfirmStore } from "@/stores/confirm-store";
import { selectActiveTab, useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

export interface SnippetParamDialogProps {
  /** 待填参的收藏片段；null 表示关闭弹窗 */
  snippet: SqlSnippet | null;
  /** 从 snippet.sql 提取出的去重参数名列表 */
  params: string[];
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 当触发「执行」且当前连接处于只读拒绝写操作时回调提示文案 */
  onBlockedMessage?: (msg: string) => void;
}

/**
 * 将 SQL 收藏片段安全写入编辑器或代入执行：
 * - 自动切回 `"browse"` 工作区视图并避开表数据浏览 tab
 * - 执行前强制走 `isReadOnly`、`needsWriteConfirmation` 与 `executeSql` 写操作护栏
 */
export async function applySnippetWithGuards(
  sql: string,
  mode: "fill" | "run",
  onBlockedMessage?: (msg: string) => void,
): Promise<void> {
  const session = useSessionStore.getState();
  session.setWorkspace("browse");

  const target = pickSqlTabForSnippet(session.tabs, session.activeTabId);
  if (target.kind === "create") {
    session.newTab(sql);
  } else {
    session.setActiveTab(target.tabId);
    useSessionStore.getState().setSqlText(sql);
  }

  if (mode === "fill") return;

  const latest = useSessionStore.getState();
  const conn = latest.activeConnection;
  if (!conn || latest.status !== "connected") return;

  const readOnly = isReadOnly(conn);
  const confirmWrite = useSettingsStore.getState().confirmWrite;
  const confirm = useConfirmStore.getState().confirm;
  const safety = connectionSafetyLine(conn);
  const opTarget = createOperationTarget(conn, {
    runtimeSessionId: latest.runtimeSessionId,
    database: latest.selectedDb,
    schema: latest.selectedSchema,
  });

  let allowWrite = false;
  if (needsWriteConfirmation(sql, conn.driver)) {
    if (readOnly) {
      const msg = "该连接已设为应用只读，已拒绝写操作。";
      onBlockedMessage?.(msg);
      useSessionStore.setState({ errorMsg: msg });
      return;
    }
    if (confirmWrite) {
      const ok = await confirm({
        title: "确认写操作",
        message: `${safety}\n检测到写操作，请确认已使用只读账号或明确知道风险。是否继续执行？`,
        sql,
        target: opTarget,
        confirmText: "继续执行",
        danger: true,
      });
      if (!ok) return;
    }
    allowWrite = true;
  }

  await useSessionStore.getState().executeSql(sql, {
    rowLimit: 100000,
    allowWrite,
    preserveEditor: true,
  });

  const after = selectActiveTab(useSessionStore.getState());
  if (
    after?.lastErrorKey === "error.driver.write_requires_confirmation" &&
    !allowWrite &&
    !readOnly
  ) {
    const ok = confirmWrite
      ? await confirm({
          title: "确认写操作",
          message:
            "脚本中包含写操作，请确认已使用只读账号或明确知道风险。是否继续执行？",
          sql,
          target: opTarget,
          confirmText: "继续执行",
          danger: true,
        })
      : true;
    if (ok) {
      await useSessionStore.getState().executeSql(sql, {
        rowLimit: 100000,
        allowWrite: true,
        preserveEditor: true,
      });
    }
  }
}

/** 构造无原型链的参数字典，防止 `:constructor` / `:toString` 等键命中 `Object.prototype` */
function createEmptyParamMap(names: readonly string[] = []): Record<string, string> {
  const dict = Object.create(null) as Record<string, string>;
  for (const name of names) {
    dict[name] = "";
  }
  return dict;
}

/** 安全读取参数字符串值，仅接受自有字符串属性 */
function readParamValue(map: Record<string, string>, name: string): string {
  if (!Object.prototype.hasOwnProperty.call(map, name)) return "";
  const val = map[name];
  return typeof val === "string" ? val : "";
}

/**
 * Apple HIG 风格 SQL 命名参数填参弹窗（R3.1 / §3.6）：
 * - 供收藏夹面板与 `⌘K` 全局命令面板共享；
 * - 顶部常驻原样代入与单引号语法提示，底部明确区分「填入编辑器」与「立即执行」。
 */
export function SnippetParamDialog({
  snippet,
  params,
  onClose,
  onBlockedMessage,
}: SnippetParamDialogProps) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    createEmptyParamMap(),
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!snippet) return;
    setValues(createEmptyParamMap(params));
    setCopied(false);
  }, [snippet, params]);

  const previewSql = useMemo(() => {
    if (!snippet) return "";
    return applySnippetParams(snippet.sql, values);
  }, [snippet, values]);

  const missingCount = useMemo(
    () => params.filter((name) => !readParamValue(values, name).trim()).length,
    [params, values],
  );

  async function submit(mode: "fill" | "run") {
    if (!snippet) return;
    const filled = applySnippetParams(snippet.sql, values);
    onClose();
    await applySnippetWithGuards(filled, mode, onBlockedMessage);
  }

  async function handleCopyPreview() {
    try {
      await navigator.clipboard?.writeText(previewSql);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  }

  return (
    <Dialog
      open={snippet !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="truncate">填写参数：{snippet?.title ?? ""}</span>
            <Badge variant="warning" size="xs" className="tabular-nums">
              {params.length} 参
            </Badge>
          </DialogTitle>
          <DialogDescription>
            填写 SQL 占位符后填入编辑器或直接执行；写操作仍受只读与确认护栏保护。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit("run");
          }}
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          <DialogBody className="flex flex-col gap-3">
            {/* 常驻语法微提示 */}
            <div className="flex items-start gap-2 rounded-lg border border-info/25 bg-info-subtle px-2.5 py-2 text-[11px] text-info-foreground">
              <InfoIcon className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
              <span>
                原样代入 SQL 文本，字符串请自带单引号（如{" "}
                <code className="rounded bg-background/70 px-1 font-mono">&apos;abc&apos;</code>
                ），数字或标识符直接填写。
              </span>
            </div>

            <div className="flex max-h-56 flex-col gap-2.5 overflow-y-auto pr-0.5">
              {params.map((name, idx) => {
                const value = readParamValue(values, name);
                return (
                  <label key={name} className="flex flex-col gap-1 text-xs">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">
                        :{name}
                      </span>
                      {!value.trim() && (
                        <span className="text-[10px] text-muted-foreground">
                          待填写
                        </span>
                      )}
                    </span>
                    <Input
                      type="text"
                      sizeVariant="sm"
                      autoFocus={idx === 0}
                      value={value}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setValues((prev) => {
                          const next = Object.assign(
                            Object.create(null) as Record<string, string>,
                            prev,
                          );
                          next[name] = nextVal;
                          return next;
                        });
                      }}
                      placeholder={`输入 ${name} 的 SQL 值（字符串请带单引号如 'abc'）`}
                      autoCapitalize="none"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                    />
                  </label>
                );
              })}
            </div>

            <div className="rounded-xl border border-border bg-muted/45 p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted-foreground">
                  代入预览
                  {missingCount > 0 && (
                    <span className="ml-1.5 text-warning-foreground tabular-nums">
                      （尚有 {missingCount} 项未填）
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPreview()}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {copied ? (
                    <>
                      <CheckIcon className="size-3 text-success" strokeWidth={2} />
                      已复制
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3" strokeWidth={1.75} />
                      复制
                    </>
                  )}
                </button>
              </div>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border/70 bg-background p-2 font-mono text-xs leading-relaxed text-foreground">
                {previewSql}
              </pre>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void submit("fill")}
            >
              填入编辑器
            </Button>
            <Button type="submit">
              <PlayIcon className="size-3.5" strokeWidth={1.75} />
              立即执行
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
