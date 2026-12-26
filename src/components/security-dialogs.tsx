"use client";

import { useState } from "react";
import {
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  ShieldAlertIcon,
  UnlockIcon,
} from "lucide-react";

import { SecurityPanel } from "@/components/settings/security-panel";
import { createOperationTarget } from "@/components/shared/operation-target";
import { confirmDiscardSessionChanges } from "@/components/shared/unsaved-changes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { translateError } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore } from "@/stores/session-store";

/**
 * 沉浸式主密码锁屏对话框（FR-102 / P0-03 / P0-04）：
 * - 固定处于 `tier="lock"`（z-[65]）不透明全屏隐私遮罩，彻底遮蔽背景工作区并阻断底层焦点与快捷键；
 * - 忘记主密码重置路径走最高层 `ConfirmDialog`（z-[70]），精确告知将被永久删除的 5 类加密数据。
 */
export function UnlockDialog() {
  const unlock = useSecurityStore((s) => s.unlock);
  const reset = useSecurityStore((s) => s.reset);
  const confirm = useConfirmStore((s) => s.confirm);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy || password.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await unlock(password);
    } catch (e) {
      setError(translateError(e));
      setBusy(false);
    }
  }

  async function forgotPassword() {
    if (busy) return;
    // P0-06：若后台存在在途表格提交则阻断重置，存在未保存/未提交工作则先显式确认
    const session = useSessionStore.getState();
    const canDiscard = await confirmDiscardSessionChanges(session.tabs, {
      title: "重置前确认未完成工作",
      actionLabel: "重置主密码",
      confirmText: "继续重置",
      target: session.activeConnection
        ? createOperationTarget(session.activeConnection, {
            database: session.selectedDb,
            schema: session.selectedSchema,
          })
        : null,
    });
    if (!canDiscard) return;

    const ok = await confirm({
      title: "忘记主密码并永久重置",
      message:
        "重置将永久删除以下全部加密数据，且无法恢复：\n" +
        "• 已保存的数据库连接配置\n" +
        "• 已保存的 SSH 私钥 passphrase\n" +
        "• 已保存的 SQL 收藏片段\n" +
        "• SQL 执行历史记录\n" +
        "• 已保存的 AI API Key\n\n" +
        "若当前存在已打开会话，将在重置成功后一并关闭。确定继续吗？",
      confirmText: "永久删除并重置",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await reset();
      // 仅在后端重置成功后关闭活跃会话；若 reset 失败则保留原会话与状态
      await useSessionStore.getState().close();
    } catch (e) {
      setError(translateError(e));
      setBusy(false);
    }
  }

  return (
    <Dialog open={true}>
      <DialogContent
        tier="lock"
        size="sm"
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        className="gap-5 p-6 shadow-2xl"
      >
        <DialogHeader className="items-center text-center">
          <div className="mb-1 flex items-center gap-2.5">
            <img
              src="/logo.svg"
              alt="tiny-sql"
              className="h-7 w-auto"
              draggable={false}
            />
            <span className="flex size-8 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
              <LockIcon className="size-4" strokeWidth={1.75} />
            </span>
          </div>
          <DialogTitle className="text-base">解锁 tiny-sql</DialogTitle>
          <DialogDescription>
            本地连接与凭证已使用主密码加密，请输入主密码继续访问。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Input
              type={showPassword ? "text" : "password"}
              autoFocus
              placeholder="输入主密码"
              aria-label="主密码"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              className="h-9 pr-9"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              tabIndex={-1}
              aria-label={showPassword ? "隐藏主密码" : "显示主密码"}
              title={showPassword ? "隐藏" : "显示"}
              className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
            >
              {showPassword ? (
                <EyeOffIcon className="size-4" strokeWidth={1.75} />
              ) : (
                <EyeIcon className="size-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          {error && (
            <p className="flex items-start gap-1.5 rounded-lg border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
              <ShieldAlertIcon
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
              />
              <span>{error}</span>
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void forgotPassword()}
            className="px-2 text-xs text-muted-foreground hover:text-destructive"
          >
            忘记主密码？
          </Button>
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={busy || password.length === 0}
          >
            <UnlockIcon data-icon="inline-start" strokeWidth={1.75} />
            {busy ? "解锁中…" : "解锁"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 独立主密码安全设置弹窗（`tier="security"`，z-[60]）：
 * 由顶栏或侧栏安全图标触发，复用与设置中心一致的 `SecurityPanel`。
 */
export function SecuritySettingsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent tier="security" size="md">
        <DialogHeader>
          <DialogTitle>安全设置</DialogTitle>
          <DialogDescription>
            管理主密码保护状态与本地密钥派生策略。
          </DialogDescription>
        </DialogHeader>
        <SecurityPanel onDone={onClose} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}
