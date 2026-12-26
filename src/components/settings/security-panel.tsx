"use client";

import { useState } from "react";
import {
  CheckCircle2Icon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { translateError } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSecurityStore } from "@/stores/security-store";

/** 主密码管理面板属性（可内联嵌入设置中心，也可嵌套在安全弹窗中） */
export interface SecurityPanelProps {
  /** 操作完成后的回调（弹窗内用于关闭弹窗） */
  onDone?: () => void;
  /** 取消按钮回调（仅独立弹窗模式展示取消按钮） */
  onCancel?: () => void;
  /** 是否在成功时展示内联反馈提示（嵌入设置页时开启） */
  inlineFeedback?: boolean;
}

/**
 * 主密码保护管理核心面板（FR-102 / P0-04）：
 * - 未启用时：配置 >= 8 位主密码，启用 Argon2id + AES-256-GCM 加密迁移；
 * - 已启用时：支持「立即锁定」与「关闭主密码」（明确告知仅清除 SSH passphrase，保留 AI API Key）。
 */
export function SecurityPanel({
  onDone,
  onCancel,
  inlineFeedback = false,
}: SecurityPanelProps) {
  const status = useSecurityStore((s) => s.status);
  const setup = useSecurityStore((s) => s.setup);
  const lock = useSecurityStore((s) => s.lock);
  const disable = useSecurityStore((s) => s.disable);
  const confirm = useConfirmStore((s) => s.confirm);

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>, successMessage?: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setPassword("");
      setConfirmPassword("");
      if (inlineFeedback && successMessage) {
        setNotice(successMessage);
      }
      onDone?.();
    } catch (e) {
      setError(translateError(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitSetup() {
    if (password.length < 8) {
      setError("主密码至少 8 个字符");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的主密码不一致");
      return;
    }
    await run(() => setup(password), "主密码保护已启用");
  }

  async function submitDisable() {
    const ok = await confirm({
      title: "关闭主密码保护",
      message:
        "关闭后连接配置将改用本机密钥加密（防明文直读，但不抗本机攻击者）。\n已保存的 SSH passphrase 会被清除，已保存的 AI API Key 会继续保留。\n\n确定继续关闭主密码吗？",
      confirmText: "关闭主密码",
      danger: true,
    });
    if (!ok) return;
    await run(() => disable(password), "已关闭主密码并迁回本机密钥加密");
  }

  if (status === "disabled") {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <KeyRoundIcon
                className="size-4 text-muted-foreground"
                strokeWidth={1.75}
              />
              <span>主密码加密</span>
              <Badge variant="muted" size="xs">
                未启用
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              启用后，连接配置、SQL 历史与收藏将改用主密码派生密钥加密（Argon2id +
              AES-256-GCM），并允许在解锁态保存 SSH 私钥 passphrase。每次启动需输入主密码解锁。
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="relative">
            <Input
              type={showPassword ? "text" : "password"}
              placeholder="设置主密码（至少 8 个字符）"
              aria-label="设置主密码"
              autoFocus={!inlineFeedback}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="new-password"
              spellCheck={false}
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              tabIndex={-1}
              aria-label={showPassword ? "隐藏密码" : "显示密码"}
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

          <div className="relative">
            <Input
              type={showConfirm ? "text" : "password"}
              placeholder="再次输入主密码"
              aria-label="确认主密码"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitSetup();
              }}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="new-password"
              spellCheck={false}
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShowConfirm((s) => !s)}
              tabIndex={-1}
              aria-label={showConfirm ? "隐藏确认密码" : "显示确认密码"}
              title={showConfirm ? "隐藏" : "显示"}
              className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
            >
              {showConfirm ? (
                <EyeOffIcon className="size-4" strokeWidth={1.75} />
              ) : (
                <EyeIcon className="size-4" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>

        {error && (
          <p className="rounded-lg border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
            {error}
          </p>
        )}
        {notice && (
          <p className="flex items-center gap-1.5 rounded-lg border border-success/20 bg-success-subtle px-3 py-2 text-xs text-success-foreground">
            <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
            {notice}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCancel}
              disabled={busy}
            >
              取消
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            onClick={() => void submitSetup()}
            disabled={busy || password.length === 0}
          >
            <ShieldCheckIcon data-icon="inline-start" strokeWidth={1.75} />
            {busy ? "迁移中…" : "启用主密码"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <ShieldCheckIcon
              className="size-4 text-success"
              strokeWidth={1.75}
            />
            <span>主密码加密</span>
            <Badge variant="success" size="xs">
              已启用并解锁
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            立即锁定将立即遮蔽界面并要求重新验证主密码；关闭主密码将迁回本机密钥加密（会清除已保存 SSH
            passphrase，但保留 AI API Key）。
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void run(lock)}
          disabled={busy}
        >
          <LockIcon data-icon="inline-start" strokeWidth={1.75} />
          立即锁定
        </Button>
      </div>

      <div className="rounded-xl border border-border bg-muted/40 p-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-foreground">
            关闭主密码保护（需验证当前主密码）
          </span>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Input
                type={showPassword ? "text" : "password"}
                placeholder="输入当前主密码"
                aria-label="当前主密码"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && password.length > 0) {
                    void submitDisable();
                  }
                }}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                sizeVariant="sm"
                className="pr-8"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                tabIndex={-1}
                aria-label={showPassword ? "隐藏主密码" : "显示主密码"}
                title={showPassword ? "隐藏" : "显示"}
                className="absolute inset-y-0 right-0 flex items-center px-2 text-muted-foreground hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOffIcon className="size-3.5" strokeWidth={1.75} />
                ) : (
                  <EyeIcon className="size-3.5" strokeWidth={1.75} />
                )}
              </button>
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void submitDisable()}
              disabled={busy || password.length === 0}
            >
              <ShieldOffIcon data-icon="inline-start" strokeWidth={1.75} />
              关闭主密码
            </Button>
          </div>
        </label>
      </div>

      {error && (
        <p className="rounded-lg border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
          {error}
        </p>
      )}
      {notice && (
        <p className="flex items-center gap-1.5 rounded-lg border border-success/20 bg-success-subtle px-3 py-2 text-xs text-success-foreground">
          <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
          {notice}
        </p>
      )}

      {onCancel && (
        <div className="flex justify-end pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCancel}
            disabled={busy}
          >
            关闭
          </Button>
        </div>
      )}
    </div>
  );
}
