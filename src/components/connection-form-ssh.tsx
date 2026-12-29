"use client";

import { useId, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeOffIcon,
  FileInputIcon,
  FolderOpenIcon,
  NetworkIcon,
  Trash2Icon,
} from "lucide-react";

import { SshConfigImportDialog } from "@/components/ssh-config-import-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import type {
  ExtendedSshAuthType,
  SshConfigImportResponse,
} from "@/lib/api/ssh";
import type { SshConfig, SshHopConfig } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 连接表单「SSH」标签页属性 */
export interface ConnectionFormSshProps {
  /** 当前 SSH 隧道配置 */
  ssh: SshConfig;
  /** SSH 配置变更回调 */
  onChange: (ssh: SshConfig) => void;
  /** 仅用于本次测试连接的私钥 passphrase */
  testPassphrase: string;
  /** 更新测试 passphrase */
  onTestPassphraseChange: (passphrase: string) => void;
}

const EMPTY_HOP: SshHopConfig = {
  host: "",
  port: 22,
  username: "",
  authType: "password",
  password: "",
  privateKeyPath: "",
};

/**
 * 连接表单「SSH」标签页组件：
 * - 多跳隧道开关、步进时间轴跳板卡片（支持上下移、删除与私钥文件浏览）、Agent 认证与 `~/.ssh/config` 单次只读导入。
 */
export function ConnectionFormSsh({
  ssh,
  onChange,
  testPassphrase,
  onTestPassphraseChange,
}: ConnectionFormSshProps) {
  const [importOpen, setImportOpen] = useState(false);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  const setHop = (i: number, patch: Partial<SshHopConfig>) =>
    onChange({
      ...ssh,
      hops: ssh.hops.map((h, idx) => (idx === i ? { ...h, ...patch } : h)),
    });

  const addHop = () =>
    onChange({ ...ssh, hops: [...ssh.hops, { ...EMPTY_HOP }] });

  const removeHop = (i: number) =>
    onChange({ ...ssh, hops: ssh.hops.filter((_, idx) => idx !== i) });

  const moveHop = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= ssh.hops.length) return;
    const hops = [...ssh.hops];
    [hops[i], hops[j]] = [hops[j], hops[i]];
    onChange({ ...ssh, hops });
  };

  const handleImported = (result: SshConfigImportResponse) => {
    onChange({
      enabled: true,
      hops: result.hops,
    });
    setImportWarnings(result.warnings ?? []);
  };

  return (
    <div className="space-y-3">
      {/* SSH 总开关与导入入口卡片 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 shadow-2xs">
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-foreground">
            <input
              type="checkbox"
              checked={ssh.enabled}
              onChange={(e) => onChange({ ...ssh, enabled: e.target.checked })}
              className="size-4 accent-primary"
            />
            <span>通过 SSH 跳板连接</span>
          </label>
          {ssh.enabled && ssh.hops.length > 0 && (
            <Badge variant="info" size="xs" className="tabular-nums">
              <NetworkIcon className="size-2.5" strokeWidth={1.75} />
              {ssh.hops.length} 跳
            </Badge>
          )}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setImportOpen(true)}
        >
          <FileInputIcon data-icon="inline-start" strokeWidth={1.75} />
          从 SSH Config 导入
        </Button>
      </div>

      {importWarnings.length > 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-foreground">
          <div className="flex items-center justify-between gap-2 font-medium">
            <span className="flex items-center gap-1.5">
              <AlertTriangleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              导入提示（存在未自动展开指令，请核对跳板配置）：
            </span>
            <button
              type="button"
              onClick={() => setImportWarnings([])}
              className="text-xs underline underline-offset-2 hover:opacity-80"
            >
              忽略
            </button>
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
            {importWarnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {ssh.enabled && (
        <div className="space-y-3">
          {ssh.hops.length === 0 && (
            <div className="rounded-xl border border-dashed border-border bg-muted/35 px-4 py-5 text-center text-xs text-muted-foreground">
              还没有跳板，点下方「+ 添加跳板」或右上角「从 SSH Config 导入」。第 1 跳为本地直连的堡垒机。
            </div>
          )}

          {ssh.hops.map((hop, i) => (
            <HopEditor
              key={i}
              index={i}
              total={ssh.hops.length}
              hop={hop}
              onChange={(patch) => setHop(i, patch)}
              onRemove={() => removeHop(i)}
              onMove={(dir) => moveHop(i, dir)}
            />
          ))}

          <div className="flex items-center justify-between gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={addHop}
              className="border-dashed"
            >
              + 添加跳板
            </Button>
            <p className="text-[11px] text-muted-foreground">
              私钥 passphrase 仅按需输入；SSH Agent 直接复用本机密钥。
            </p>
          </div>

          {ssh.hops.some((hop) => hop.authType === "privateKey") && (
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs">
              <SshField
                label="私钥 passphrase（仅测试）"
                type="password"
                placeholder="仅用于本次测试连接，不会随配置保存"
                value={testPassphrase}
                onChange={onTestPassphraseChange}
              />
            </div>
          )}
        </div>
      )}

      <SshConfigImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={handleImported}
        hasExistingHops={ssh.hops.length > 0}
      />
    </div>
  );
}

/** 单跳 SSH 步进卡片编辑器 */
function HopEditor({
  index,
  total,
  hop,
  onChange,
  onRemove,
  onMove,
}: {
  index: number;
  total: number;
  hop: SshHopConfig;
  onChange: (patch: Partial<SshHopConfig>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const keyInputId = useId();
  const authType = hop.authType as ExtendedSshAuthType;

  async function pickPrivateKey() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        title: `选择第 ${index + 1} 跳 SSH 私钥文件`,
        directory: false,
        multiple: false,
      });
      if (typeof selected === "string") {
        onChange({ privateKeyPath: selected });
      }
    } catch {
      // Web 预览环境无原生文件选择器，保留手动输入
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
      {/* 卡片顶栏：跳序号 + 排序与删除 */}
      <div className="flex items-center gap-2 border-b border-border/75 bg-muted/45 px-3.5 py-2">
        <Badge variant="info" size="xs" className="tabular-nums">
          第 {index + 1} 跳
        </Badge>
        <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
          {hop.host ? `${hop.username ? `${hop.username}@` : ""}${hop.host}:${hop.port}` : "未填写主机"}
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label="上移"
            title="上移"
          >
            <ArrowUpIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onMove(1)}
            disabled={index === total - 1}
            aria-label="下移"
            title="下移"
          >
            <ArrowDownIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onRemove}
            aria-label="删除该跳"
            title="删除该跳"
            className="text-muted-foreground hover:bg-danger-subtle hover:text-danger-foreground"
          >
            <Trash2Icon className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
        <SshField
          label="主机"
          placeholder="bastion.example.com"
          value={hop.host}
          onChange={(v) => onChange({ host: v })}
          mono
        />
        <SshField
          label="端口"
          type="number"
          value={String(hop.port)}
          onChange={(v) => onChange({ port: Number(v) })}
          mono
        />
        <SshField
          label="用户"
          placeholder="ops"
          value={hop.username}
          onChange={(v) => onChange({ username: v })}
        />
        <label className="flex flex-col gap-1.5 text-xs">
          <span className="font-medium text-foreground">认证方式</span>
          <NativeSelect
            value={authType}
            onChange={(e) =>
              onChange({ authType: e.target.value as SshHopConfig["authType"] })
            }
            wrapperClassName="w-full"
          >
            <option value="password">密码</option>
            <option value="privateKey">私钥</option>
            <option value="agent">SSH Agent</option>
            <option value="keyboardInteractive">交互式认证 (OTP / 2FA)</option>
          </NativeSelect>
        </label>

        {authType === "password" && (
          <div className="sm:col-span-2">
            <SshField
              label="SSH 密码"
              type="password"
              value={hop.password ?? ""}
              onChange={(v) => onChange({ password: v })}
            />
          </div>
        )}

        {authType === "privateKey" && (
          <div className="flex flex-col gap-1.5 text-xs sm:col-span-2">
            <label htmlFor={keyInputId} className="font-medium text-foreground">
              私钥路径（支持 ~）
            </label>
            <div className="flex gap-2">
              <Input
                id={keyInputId}
                value={hop.privateKeyPath ?? ""}
                placeholder="~/.ssh/id_ed25519"
                onChange={(e) => onChange({ privateKeyPath: e.target.value })}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                className="flex-1 font-mono"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => void pickPrivateKey()}
              >
                <FolderOpenIcon data-icon="inline-start" strokeWidth={1.75} />
                浏览…
              </Button>
            </div>
          </div>
        )}

        {authType === "agent" && (
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
            通过本机 SSH Agent 公钥签名认证（macOS / Linux 读取 SSH_AUTH_SOCK），无需密码或指定私钥路径。
          </p>
        )}

        {authType === "keyboardInteractive" && (
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
            适用于 JumpServer / Teleport / PAM + TOTP 等多轮动态验证；连接或测试时将实时弹窗输入口令或验证码，凭据仅驻留内存且绝不落盘。
          </p>
        )}
      </div>
    </div>
  );
}

function SshField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  mono = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  mono?: boolean;
}) {
  const isPassword = type === "password";
  const [show, setShow] = useState(false);
  const inputType = isPassword ? (show ? "text" : "password") : type;

  return (
    <label className="flex flex-col gap-1.5 text-xs">
      <span className="font-medium text-foreground">{label}</span>
      <div className="relative">
        <Input
          type={inputType}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className={cn(isPassword && "pr-9", mono && "font-mono tabular-nums")}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            tabIndex={-1}
            aria-label={show ? `隐藏${label}` : `显示${label}`}
            title={show ? "隐藏" : "显示"}
            className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground"
          >
            {show ? (
              <EyeOffIcon className="size-4" strokeWidth={1.75} />
            ) : (
              <EyeIcon className="size-4" strokeWidth={1.75} />
            )}
          </button>
        )}
      </div>
    </label>
  );
}
