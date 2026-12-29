"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FingerprintIcon,
  KeyRoundIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";

import { listen } from "@tauri-apps/api/event";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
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
import {
  SSH_KEYBOARD_INTERACTIVE_EVENT,
  sshApi,
  type KeyboardInteractiveRequestPayload,
} from "@/lib/api/ssh";
import {
  DB_EVENTS,
  ERROR_ZH,
  SSH_EVENTS,
  isTauriRuntime,
  tofuApi,
  type DbRttPayload,
  type HopRttPayload,
  type HopStatusPayload,
  type StoredConnection,
  type TofuRequestPayload,
} from "@/lib/tauri-api";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

/** 后端 TOFU 确认超时时间（120 秒），超时后提示用户关闭并重新连接 */
const TOFU_TIMEOUT_MS = 120_000;

interface QueuedTofuRequest {
  payload: TofuRequestPayload;
  receivedAt: number;
}

interface QueuedKeyboardInteractiveRequest {
  payload: KeyboardInteractiveRequestPayload;
  receivedAt: number;
}

/**
 * 连接相关的全局安全对话框 + SSH/DB 事件监听宿主（挂一次即可）：
 * - `ssh:tofu-request` → TOFU 指纹确认队列（Radix `tier="security"`，z-[60]）
 * - `ssh:keyboard-interactive-request` → 交互式认证（OTP / 2FA）挑战队列（Radix `tier="security"`，z-[60]）
 * - MITM 指纹不匹配（`error.ssh.host_key_mismatch`）→ 硬拒绝警告弹窗，支持安全跳转至「设置 → 信任主机」
 * - 私钥 passphrase 弹窗（由 session store 触发，Radix `tier="security"`，z-[60]）
 * - `ssh:hop-status` / `ssh:hop-rtt` / `db:rtt` → 同步拓扑状态与 RTT
 */
export function ConnectionDialogs() {
  const [tofuQueue, setTofuQueue] = useState<QueuedTofuRequest[]>([]);
  const [kiQueue, setKiQueue] = useState<QueuedKeyboardInteractiveRequest[]>([]);
  const [mitmAlert, setMitmAlert] = useState<{
    connection: StoredConnection | null;
    failedHopIndex: number | null;
  } | null>(null);
  const lastMitmSignatureRef = useRef<string | null>(null);

  const passphraseFor = useSessionStore((s) => s.passphraseFor);
  const submitPassphrase = useSessionStore((s) => s.submitPassphrase);
  const cancelPassphrase = useSessionStore((s) => s.cancelPassphrase);
  const sessionStatus = useSessionStore((s) => s.status);
  const errorMsg = useSessionStore((s) => s.errorMsg);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const hopStatuses = useSessionStore((s) => s.hopStatuses);
  const markHopStatus = useSessionStore((s) => s.markHopStatus);
  const markHopRtt = useSessionStore((s) => s.markHopRtt);
  const markDatabaseRtt = useSessionStore((s) => s.markDatabaseRtt);
  const openSettingsTo = useSettingsStore((s) => s.openSettingsTo);

  // TOFU 请求事件 → 入队并记录接收时间戳（用于 120s 过期检测）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen<TofuRequestPayload>(SSH_EVENTS.tofuRequest, (e) => {
      setTofuQueue((q) => [
        ...q,
        { payload: e.payload, receivedAt: Date.now() },
      ]);
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  // SSH keyboard-interactive（OTP / 2FA）挑战事件 → 入队
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen<KeyboardInteractiveRequestPayload>(
      SSH_KEYBOARD_INTERACTIVE_EVENT,
      (e) => {
        setKiQueue((q) => [
          ...q,
          { payload: e.payload, receivedAt: Date.now() },
        ]);
      },
    );
    return () => {
      un.then((f) => f());
    };
  }, []);

  // keepalive 断开事件 → 标记
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen<HopStatusPayload>(SSH_EVENTS.hopStatus, (e) => {
      markHopStatus(e.payload);
    });
    return () => {
      un.then((f) => f());
    };
  }, [markHopStatus]);

  // SSH 协议 RTT → 仅更新指标，不改变连接状态
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen<HopRttPayload>(SSH_EVENTS.hopRtt, (e) => {
      markHopRtt(e.payload);
    });
    return () => {
      un.then((f) => f());
    };
  }, [markHopRtt]);

  // 数据库 SELECT 1 RTT → 画在进入数据库节点的边上
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen<DbRttPayload>(DB_EVENTS.rtt, (e) => {
      markDatabaseRtt(e.payload);
    });
    return () => {
      un.then((f) => f());
    };
  }, [markDatabaseRtt]);

  // 监测会话因 SSH 主机指纹不匹配（MITM）被硬拒绝，弹出专用安全警示窗
  useEffect(() => {
    const mismatchMsg = ERROR_ZH["error.ssh.host_key_mismatch"];
    if (sessionStatus !== "error" || errorMsg !== mismatchMsg) {
      if (sessionStatus === "connecting" || sessionStatus === "connected") {
        lastMitmSignatureRef.current = null;
      }
      return;
    }

    const failedHopEntry = Object.entries(hopStatuses).find(
      ([, hop]) => hop.status === "failed",
    );
    const failedHopIndex = failedHopEntry ? Number(failedHopEntry[0]) : null;
    const sig = `${activeConnection?.id ?? "none"}:${failedHopIndex ?? "any"}`;
    if (lastMitmSignatureRef.current === sig) return;
    lastMitmSignatureRef.current = sig;
    setMitmAlert({
      connection: activeConnection,
      failedHopIndex,
    });
  }, [sessionStatus, errorMsg, activeConnection, hopStatuses]);

  const current = tofuQueue[0] ?? null;
  const currentKi = kiQueue[0] ?? null;

  async function resolveTofu(accept: boolean) {
    if (!current) return;
    const target = current.payload;
    setTofuQueue((q) => q.slice(1));
    try {
      await tofuApi.decide(target.connectionId, target.hopIndex, accept);
    } catch {
      // 超时或会话已取消时后端可能已丢弃等待者，静默清理队列
    }
  }

  async function resolveKeyboardInteractive(answers: string[] | null) {
    if (!currentKi) return;
    const target = currentKi.payload;
    setKiQueue((q) => q.slice(1));
    try {
      await sshApi.respondKeyboardInteractive(target.challengeId, answers);
    } catch {
      // 超时或会话已取消时后端可能已清理等待者，静默忽略
    }
  }

  return (
    <>
      {current && (
        <TofuDialog
          key={`${current.payload.connectionId}:${current.payload.hopIndex}:${current.receivedAt}`}
          req={current.payload}
          receivedAt={current.receivedAt}
          pendingCount={Math.max(0, tofuQueue.length - 1)}
          onAccept={() => void resolveTofu(true)}
          onReject={() => void resolveTofu(false)}
        />
      )}

      {currentKi && (
        <KeyboardInteractiveDialog
          key={currentKi.payload.challengeId}
          req={currentKi.payload}
          receivedAt={currentKi.receivedAt}
          pendingCount={Math.max(0, kiQueue.length - 1)}
          onSubmit={(answers) => void resolveKeyboardInteractive(answers)}
          onCancel={() => void resolveKeyboardInteractive(null)}
        />
      )}

      {mitmAlert && (
        <MitmWarningDialog
          connection={mitmAlert.connection}
          failedHopIndex={mitmAlert.failedHopIndex}
          onClose={() => setMitmAlert(null)}
          onOpenTrustedHosts={() => {
            setMitmAlert(null);
            openSettingsTo("trusted-hosts");
          }}
        />
      )}

      {passphraseFor && (
        <PassphraseDialog
          onSubmit={submitPassphrase}
          onCancel={cancelPassphrase}
        />
      )}
    </>
  );
}

/** 首次连接某 SSH 主机的指纹确认弹窗（TOFU，Keychain 证书卡片形态） */
function TofuDialog({
  req,
  receivedAt,
  pendingCount,
  onAccept,
  onReject,
}: {
  req: TofuRequestPayload;
  receivedAt: number;
  pendingCount: number;
  onAccept: () => void;
  onReject: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const settledRef = useRef(false);
  const [expired, setExpired] = useState(
    () => Date.now() - receivedAt >= TOFU_TIMEOUT_MS,
  );

  function settle(accept: boolean) {
    if (settledRef.current) return;
    settledRef.current = true;
    if (accept) {
      onAccept();
    } else {
      onReject();
    }
  }

  useEffect(() => {
    const remaining = TOFU_TIMEOUT_MS - (Date.now() - receivedAt);
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    const timer = globalThis.setTimeout(() => setExpired(true), remaining);
    return () => globalThis.clearTimeout(timer);
  }, [receivedAt]);

  async function copyFingerprint() {
    try {
      await navigator.clipboard?.writeText(req.fingerprint);
      setCopied(true);
      globalThis.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) settle(false);
      }}
    >
      <DialogContent
        tier="security"
        size="md"
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-info-subtle text-info-foreground">
              <FingerprintIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>确认 SSH 主机指纹</DialogTitle>
              <DialogDescription>
                首次连接该跳板主机，请核对公钥指纹后再决定是否信任。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Keychain 风格主机与指纹键值卡 */}
        <div className="space-y-2.5 rounded-xl border border-border bg-muted/45 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">目标跳点</span>
            <div className="flex items-center gap-1.5">
              <Badge variant="info" size="xs" className="tabular-nums">
                第 {req.hopIndex + 1} 跳
              </Badge>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {req.host}:{req.port}
              </span>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-border/70 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">主机公钥指纹（SHA256）</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void copyFingerprint()}
                className="h-6 px-1.5 text-[11px]"
              >
                {copied ? (
                  <>
                    <CheckIcon
                      className="size-3 text-success"
                      strokeWidth={2}
                    />
                    已复制
                  </>
                ) : (
                  <>
                    <CopyIcon className="size-3" strokeWidth={1.75} />
                    复制指纹
                  </>
                )}
              </Button>
            </div>
            <code className="block rounded-lg border border-border bg-background px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all text-foreground select-all">
              {req.fingerprint}
            </code>
          </div>
        </div>

        {expired ? (
          <p className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
            <ClockIcon
              className="mt-0.5 size-3.5 shrink-0"
              strokeWidth={1.75}
            />
            <span>
              该指纹确认请求已超过 120 秒等待时限，请关闭后重新发起连接。
            </span>
          </p>
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">
            确认后将记入 tiny-sql 自有 <code className="font-mono">known_hosts.json</code>
            ；若日后该主机指纹发生变化，连接会被硬拒绝。
          </p>
        )}

        <DialogFooter>
          {pendingCount > 0 && (
            <span className="mr-auto text-xs text-muted-foreground tabular-nums">
              另有 {pendingCount} 跳待确认
            </span>
          )}
          <Button type="button" variant="outline" onClick={() => settle(false)}>
            {expired ? "关闭" : "拒绝"}
          </Button>
          <Button
            type="button"
            disabled={expired}
            onClick={() => settle(true)}
          >
            <ShieldCheckIcon data-icon="inline-start" strokeWidth={1.75} />
            信任并继续
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * SSH 主机指纹不匹配（MITM）硬拒绝安全警示窗（§2.1 / §6.3）：
 * - 严禁提供任何一键忽略或覆盖指纹按钮；
 * - 仅提供安全引导：跳转至「设置 → 信任主机」人工核实并移除旧指纹后再重新走 TOFU。
 */
function MitmWarningDialog({
  connection,
  failedHopIndex,
  onClose,
  onOpenTrustedHosts,
}: {
  connection: StoredConnection | null;
  failedHopIndex: number | null;
  onClose: () => void;
  onOpenTrustedHosts: () => void;
}) {
  const hop =
    failedHopIndex !== null ? connection?.ssh.hops[failedHopIndex] : undefined;

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent tier="security" size="md">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-danger-subtle text-danger-foreground">
              <ShieldAlertIcon className="size-4.5" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>SSH 主机指纹不匹配，已拒绝连接</DialogTitle>
              <DialogDescription>
                对端主机返回的公钥指纹与已信任记录不一致，可能存在中间人攻击或服务器重装更换密钥。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {connection && (
          <ConnectionIdentityBadge
            target={createOperationTarget(connection)}
            sshHopCount={
              connection.ssh.enabled ? connection.ssh.hops.length : undefined
            }
            variant="sheet"
            className="w-full"
          />
        )}

        {hop && failedHopIndex !== null && (
          <div className="flex items-center justify-between rounded-xl border border-destructive/20 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
            <span>异常跳点</span>
            <span className="font-mono font-medium tabular-nums">
              第 {failedHopIndex + 1} 跳 · {hop.host}:{hop.port}
            </span>
          </div>
        )}

        <p className="text-xs leading-relaxed text-muted-foreground">
          为防止误信被劫持的跳板机，tiny-sql 不提供一键忽略选项。若你已向运维确认该服务器确实更换了
          SSH 主机密钥，可前往「设置 → 信任主机」手动移除旧指纹，随后重新发起连接并完成标准 TOFU 核验。
        </p>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            关闭
          </Button>
          <Button type="button" onClick={onOpenTrustedHosts}>
            <FingerprintIcon data-icon="inline-start" strokeWidth={1.75} />
            前往信任主机设置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 私钥 passphrase 输入弹窗（默认仅会话内存；主密码解锁后可勾选持久化） */
function PassphraseDialog({
  onSubmit,
  onCancel,
}: {
  onSubmit: (passphrase: string, remember: boolean) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(false);
  const canPersist = useSecurityStore((s) => s.canPersistPassphrase);

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        tier="security"
        size="md"
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
              <KeyRoundIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>输入私钥 passphrase</DialogTitle>
              <DialogDescription>
                该 SSH 私钥已加密，请输入 passphrase
                {canPersist
                  ? "（可选择主密码加密保存，或仅用于本次会话内存）。"
                  : "（未启用主密码，仅保留在本次会话内存中）。"}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Input
              type={show ? "text" : "password"}
              autoFocus
              placeholder="输入私钥 passphrase"
              aria-label="私钥 passphrase"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onSubmit(value, remember && canPersist);
              }}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              tabIndex={-1}
              aria-label={show ? "隐藏 passphrase" : "显示 passphrase"}
              title={show ? "隐藏" : "显示"}
              className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
            >
              {show ? (
                <EyeOffIcon className="size-4" strokeWidth={1.75} />
              ) : (
                <EyeIcon className="size-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          {canPersist && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="size-3.5 accent-primary"
              />
              <span>记住 passphrase（使用主密码加密保存，下次连接免输入）</span>
            </label>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => onSubmit(value, remember && canPersist)}
          >
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * SSH 交互式认证（OTP / 2FA）挑战弹窗：
 * - 严格使用 `tier="security"`（z-[60]），按服务端 `echo` 标志切换明文/密码掩码输入；
 * - 禁用自动填充并在提交或取消时立即清空 React state，凭据绝不落盘。
 */
function KeyboardInteractiveDialog({
  req,
  receivedAt,
  pendingCount,
  onSubmit,
  onCancel,
}: {
  req: KeyboardInteractiveRequestPayload;
  receivedAt: number;
  pendingCount: number;
  onSubmit: (answers: string[]) => void;
  onCancel: () => void;
}) {
  const [answers, setAnswers] = useState<string[]>(() =>
    req.prompts.map(() => ""),
  );
  const settledRef = useRef(false);
  const [expired, setExpired] = useState(
    () => Date.now() - receivedAt >= TOFU_TIMEOUT_MS,
  );

  useEffect(() => {
    const remaining = TOFU_TIMEOUT_MS - (Date.now() - receivedAt);
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    const timer = globalThis.setTimeout(() => setExpired(true), remaining);
    return () => globalThis.clearTimeout(timer);
  }, [receivedAt]);

  function settle(result: string[] | null) {
    if (settledRef.current) return;
    settledRef.current = true;
    const snapshot = result ? [...result] : null;
    // 提交或取消瞬间立即清空本地 React 敏感输入状态
    setAnswers(req.prompts.map(() => ""));
    if (snapshot) {
      onSubmit(snapshot);
    } else {
      onCancel();
    }
  }

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) settle(null);
      }}
    >
      <DialogContent
        tier="security"
        size="md"
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
              <KeyRoundIcon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle>SSH 交互式身份验证</DialogTitle>
              <DialogDescription>
                请输入跳板机请求的口令或动态验证码，内容仅驻留内存且绝不落盘。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!expired) settle(answers);
          }}
          className="space-y-3"
        >
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/45 px-3 py-2 text-xs">
            <Badge variant="info" size="xs" className="tabular-nums">
              第 {req.hopIndex + 1} 跳
            </Badge>
            <span className="truncate font-mono text-foreground tabular-nums">
              {req.username ? `${req.username}@` : ""}
              {req.host}:{req.port}
            </span>
          </div>

          {(req.name.trim() || req.instructions.trim()) && (
            <div className="space-y-1 rounded-xl border border-border bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
              {req.name.trim() && (
                <div className="font-medium text-foreground">{req.name}</div>
              )}
              {req.instructions.trim() && (
                <p className="whitespace-pre-wrap leading-relaxed">
                  {req.instructions}
                </p>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            {req.prompts.map((item, idx) => (
              <label key={idx} className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium text-foreground">
                  {item.prompt || `验证输入 ${idx + 1}`}
                </span>
                <Input
                  type={item.echo ? "text" : "password"}
                  autoFocus={idx === 0}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={expired}
                  aria-label={item.prompt || `验证输入 ${idx + 1}`}
                  value={answers[idx] ?? ""}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setAnswers((prev) =>
                      prev.map((v, i) => (i === idx ? nextVal : v)),
                    );
                  }}
                />
              </label>
            ))}
          </div>

          {expired && (
            <p className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
              <ClockIcon
                className="mt-0.5 size-3.5 shrink-0"
                strokeWidth={1.75}
              />
              <span>该交互验证请求已超过 120 秒时限，请取消后重新连接。</span>
            </p>
          )}

          <DialogFooter>
            {pendingCount > 0 && (
              <span className="mr-auto text-xs text-muted-foreground tabular-nums">
                另有 {pendingCount} 项验证待处理
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => settle(null)}
            >
              取消
            </Button>
            <Button type="submit" disabled={expired}>
              提交验证
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
