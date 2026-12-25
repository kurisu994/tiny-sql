"use client";

import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

/**
 * 极简 SQL 命名参数填参弹窗（R3.1）。
 *
 * 供收藏夹面板与 `⌘K` 全局命令面板共享：填写 `:param` 后支持「填入编辑器」或「立即执行」。
 */
export function SnippetParamDialog({
  snippet,
  params,
  onClose,
  onBlockedMessage,
}: SnippetParamDialogProps) {
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!snippet) return;
    const init: Record<string, string> = {};
    for (const name of params) {
      init[name] = "";
    }
    setValues(init);
  }, [snippet, params]);

  const previewSql = useMemo(() => {
    if (!snippet) return "";
    return applySnippetParams(snippet.sql, values);
  }, [snippet, values]);

  async function submit(mode: "fill" | "run") {
    if (!snippet) return;
    const filled = applySnippetParams(snippet.sql, values);
    onClose();
    await applySnippetWithGuards(filled, mode, onBlockedMessage);
  }

  return (
    <Dialog
      open={snippet !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>填写参数：{snippet?.title ?? ""}</DialogTitle>
          <DialogDescription>
            填写 SQL 占位符后填入编辑器或直接执行；写操作仍受只读与确认护栏保护。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit("run");
          }}
          className="flex flex-col gap-3"
        >
          <div className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1">
            {params.map((name, idx) => (
              <label key={name} className="flex flex-col gap-1 text-xs">
                <span className="font-mono font-medium text-neutral-700 dark:text-neutral-300">
                  :{name}
                </span>
                <input
                  type="text"
                  autoFocus={idx === 0}
                  value={values[name] ?? ""}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [name]: e.target.value }))
                  }
                  placeholder={`输入 ${name} 的 SQL 值（字符串请带引号如 'abc'）`}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  className="rounded border border-neutral-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
            ))}
          </div>

          <div className="rounded border border-neutral-200 bg-neutral-50 p-2 dark:border-neutral-800 dark:bg-neutral-900">
            <p className="mb-1 text-[10px] font-medium text-neutral-400">
              代入预览
            </p>
            <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-neutral-700 dark:text-neutral-300">
              {previewSql}
            </pre>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void submit("fill")}
            >
              填入编辑器
            </Button>
            <Button type="submit">执行</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
