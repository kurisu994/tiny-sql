"use client";

import { useState } from "react";

import { EyeIcon, EyeOffIcon } from "@/components/icons";
import { SshConfigImportDialog } from "@/components/ssh-config-import-dialog";
import { Button } from "@/components/ui/button";
import type { SshConfigImportResponse } from "@/lib/api/ssh";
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
 * 连接表单「SSH」标签页组件：多跳隧道开关、N 跳编辑、Agent 认证与 `~/.ssh/config` 只读导入。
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
    <div className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={ssh.enabled}
            onChange={(e) => onChange({ ...ssh, enabled: e.target.checked })}
          />
          通过 SSH 跳板连接
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setImportOpen(true)}
        >
          从 SSH Config 导入
        </Button>
      </div>

      {importWarnings.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
          <div className="flex items-center justify-between gap-2 font-medium">
            <span>导入提示（存在未自动展开指令，请核对跳板配置）：</span>
            <button
              type="button"
              onClick={() => setImportWarnings([])}
              className="text-amber-600 hover:underline dark:text-amber-400"
            >
              忽略
            </button>
          </div>
          <ul className="mt-1 list-disc pl-4">
            {importWarnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {ssh.enabled && (
        <div className="flex flex-col gap-3">
          {ssh.hops.length === 0 && (
            <p className="text-xs text-neutral-500">
              还没有跳板，点下方「+ 添加跳板」或右上角「从 SSH Config 导入」。第 1 跳为本地直连的堡垒机。
            </p>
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
          <button
            type="button"
            onClick={addHop}
            className="self-start rounded-md border border-dashed border-neutral-400 px-3 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
          >
            + 添加跳板
          </button>
          <p className="text-xs text-neutral-500">
            私钥 passphrase 仅在连接时按需输入，不会保存；SSH Agent 方式直接复用本机已加载的密钥。
          </p>
          {ssh.hops.some((hop) => hop.authType === "privateKey") && (
            <SshField
              label="私钥 passphrase（仅测试）"
              type="password"
              value={testPassphrase}
              onChange={onTestPassphraseChange}
            />
          )}
        </div>
      )}

      <SshConfigImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={handleImported}
      />
    </div>
  );
}

/** 单跳 SSH 编辑器 */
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
  return (
    <div className="flex flex-col gap-2 rounded-md bg-neutral-50 p-2 dark:bg-neutral-900">
      <div className="flex items-center gap-2 text-xs text-neutral-500">
        <span className="font-medium">第 {index + 1} 跳</span>
        <button
          type="button"
          onClick={() => onMove(-1)}
          disabled={index === 0}
          className="rounded px-1 hover:bg-neutral-200 disabled:opacity-30 dark:hover:bg-neutral-700"
          title="上移"
        >
          ↑
        </button>
        <button
          type="button"
          onClick={() => onMove(1)}
          disabled={index === total - 1}
          className="rounded px-1 hover:bg-neutral-200 disabled:opacity-30 dark:hover:bg-neutral-700"
          title="下移"
        >
          ↓
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="ml-auto rounded px-1 text-red-600 hover:bg-red-100 dark:hover:bg-red-950"
          title="删除该跳"
        >
          ✕
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <SshField
          label="主机"
          value={hop.host}
          onChange={(v) => onChange({ host: v })}
        />
        <SshField
          label="端口"
          type="number"
          value={String(hop.port)}
          onChange={(v) => onChange({ port: Number(v) })}
        />
        <SshField
          label="用户"
          value={hop.username}
          onChange={(v) => onChange({ username: v })}
        />
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-neutral-600 dark:text-neutral-400">认证方式</span>
          <select
            value={hop.authType}
            onChange={(e) =>
              onChange({ authType: e.target.value as SshHopConfig["authType"] })
            }
            className="rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
          >
            <option value="password">密码</option>
            <option value="privateKey">私钥</option>
            <option value="agent">SSH Agent</option>
          </select>
        </label>
        {hop.authType === "password" && (
          <SshField
            label="SSH 密码"
            type="password"
            value={hop.password ?? ""}
            onChange={(v) => onChange({ password: v })}
          />
        )}
        {hop.authType === "privateKey" && (
          <SshField
            label="私钥路径（支持 ~）"
            value={hop.privateKeyPath ?? ""}
            onChange={(v) => onChange({ privateKeyPath: v })}
          />
        )}
        {hop.authType === "agent" && (
          <p className="col-span-2 text-xs text-neutral-500">
            通过本机 SSH Agent 公钥签名认证（macOS / Linux 读取 SSH_AUTH_SOCK），无需密码或指定私钥路径。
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
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  const isPassword = type === "password";
  const [show, setShow] = useState(false);
  const inputType = isPassword ? (show ? "text" : "password") : type;

  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <div className="relative">
        <input
          type={inputType}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className={cn(
            "w-full rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900",
            isPassword && "pr-9",
          )}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            tabIndex={-1}
            title={show ? "隐藏" : "显示"}
            className="absolute inset-y-0 right-0 flex items-center px-2 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
          >
            {show ? (
              <EyeOffIcon className="h-4 w-4" />
            ) : (
              <EyeIcon className="h-4 w-4" />
            )}
          </button>
        )}
      </div>
    </label>
  );
}
