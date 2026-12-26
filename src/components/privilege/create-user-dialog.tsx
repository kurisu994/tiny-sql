"use client";

import { useEffect, useState } from "react";
import { EyeIcon, EyeOffIcon, ShieldAlertIcon, UserPlusIcon } from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import type { OperationTarget } from "@/components/shared/operation-target";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { buildCreateUserPreviewSql, quoteMysqlAccount } from "@/lib/privilege";

export interface CreateUserDialogProps {
  open: boolean;
  target: OperationTarget | null;
  submitting: boolean;
  onOpenChange: (open: boolean) => void;
  /** 返回 true 表示提交成功，弹窗自动复位清空密码并关闭 */
  onCreate: (user: string, host: string, password: string) => Promise<boolean>;
}

/**
 * 新建 MySQL 用户安全弹窗（P0-05 / Apple HIG §5.4）：
 * 与日常授权面板彻底解耦；实时 SQL 预览始终调用 buildCreateUserPreviewSql 脱敏密码，
 * 关闭或成功后立即清空内存中的密码草稿。
 */
export function CreateUserDialog({
  open,
  target,
  submitting,
  onOpenChange,
  onCreate,
}: CreateUserDialogProps) {
  const [user, setUser] = useState("");
  const [host, setHost] = useState("%");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // 弹窗关闭时立刻清除密码状态，避免二次打开残留敏感输入
  useEffect(() => {
    if (!open) {
      setUser("");
      setHost("%");
      setPassword("");
      setShowPassword(false);
    }
  }, [open]);

  const accountValid = quoteMysqlAccount(user.trim(), host.trim()) !== null;
  const passwordHasForbidden =
    password.includes("'") || password.includes("\\");
  const previewSql = buildCreateUserPreviewSql(user.trim(), host.trim(), password);
  const canSubmit = Boolean(previewSql) && !submitting;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    const ok = await onCreate(user.trim(), host.trim(), password);
    if (ok) {
      onOpenChange(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlusIcon className="size-4 text-primary-accent" strokeWidth={1.75} />
            新建 MySQL 用户
          </DialogTitle>
          <DialogDescription>
            创建账号后可在右侧详情页继续分配具体库权限。确认预览与执行历史均会对密码做脱敏处理。
          </DialogDescription>
        </DialogHeader>

        {target && <ConnectionIdentityBadge target={target} variant="sheet" />}

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_9rem]">
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">用户名</span>
              <Input
                value={user}
                disabled={submitting}
                onChange={(e) => setUser(e.target.value)}
                placeholder="例如 app_reader"
                autoComplete="off"
                className="font-mono"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">允许主机</span>
              <Input
                value={host}
                disabled={submitting}
                onChange={(e) => setHost(e.target.value)}
                placeholder="%"
                autoComplete="off"
                className="font-mono"
              />
            </label>
          </div>

          {user.trim().length > 0 && !accountValid && (
            <p className="text-[11px] text-danger-foreground">
              用户名仅允许字母、数字及 _ $ . -，主机额外允许 %。
            </p>
          )}

          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">登录密码</span>
            <div className="relative flex items-center">
              <Input
                type={showPassword ? "text" : "password"}
                value={password}
                disabled={submitting}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入强密码（不含单引号或反斜杠）"
                autoComplete="new-password"
                className="pr-9"
              />
              <button
                type="button"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOffIcon className="size-3.5" strokeWidth={1.75} />
                ) : (
                  <EyeIcon className="size-3.5" strokeWidth={1.75} />
                )}
              </button>
            </div>
          </label>

          {passwordHasForbidden && (
            <p className="flex items-center gap-1.5 text-[11px] text-danger-foreground">
              <ShieldAlertIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              为防止 SQL 字面量转义歧义，密码暂不支持包含单引号（&apos;）或反斜杠（\）。
            </p>
          )}

          {/* P0-05：预览框严格使用 buildCreateUserPreviewSql，绝不渲染明文密码 */}
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              脱敏 SQL 预览
            </span>
            <pre
              data-testid="create-user-sql-preview"
              className="overflow-x-auto rounded-xl border border-border bg-muted/60 px-3 py-2 font-mono text-[11px] text-foreground"
            >
              {previewSql ?? "-- 请填写合法的用户名、主机与密码"}
            </pre>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitting ? "创建中…" : "预览并创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
