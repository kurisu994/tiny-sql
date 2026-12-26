"use client";

import { useId } from "react";
import { FolderOpenIcon, ShieldCheckIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import type { SslConfig, SslMode } from "@/lib/tauri-api";

/** 连接表单「SSL」标签页属性 */
export interface ConnectionFormSslProps {
  /** 当前 SSL 参数 */
  ssl: SslConfig;
  /** SSL 参数变更回调 */
  onChange: (ssl: SslConfig) => void;
}

const SSL_MODE_OPTIONS: { value: SslMode; label: string }[] = [
  { value: "disabled", label: "禁用" },
  { value: "preferred", label: "优先使用" },
  { value: "required", label: "必须使用" },
  { value: "verify_ca", label: "验证 CA" },
  { value: "verify_identity", label: "验证主机名" },
];

/**
 * 连接表单「SSL」标签页组件（同时适用于 MySQL 与 PostgreSQL）：
 * 采用纵向全宽单列证书选择器（§6.1），避免窄列截断长路径。
 */
export function ConnectionFormSsl({ ssl, onChange }: ConnectionFormSslProps) {
  const enabled = ssl.mode !== "disabled";
  const set = <K extends keyof SslConfig>(key: K, value: SslConfig[K]) =>
    onChange({ ...ssl, [key]: value });

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
          <ShieldCheckIcon className="size-3.5" strokeWidth={1.75} />
          <span>TLS / SSL 加密模式</span>
        </div>

        <label className="flex flex-col gap-1.5 text-xs">
          <span className="font-medium text-foreground">SSL 模式</span>
          <NativeSelect
            value={ssl.mode}
            onChange={(e) => set("mode", e.target.value as SslMode)}
            wrapperClassName="w-full"
          >
            {SSL_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </label>
      </div>

      <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
          证书与私钥路径（可选）
        </div>

        <FileField
          label="CA 证书路径"
          placeholder="/path/to/ca.pem"
          value={ssl.caPath}
          disabled={!enabled}
          onChange={(v) => set("caPath", v)}
        />
        <FileField
          label="客户端证书路径"
          placeholder="/path/to/client-cert.pem"
          value={ssl.clientCertPath}
          disabled={!enabled}
          onChange={(v) => set("clientCertPath", v)}
        />
        <FileField
          label="客户端私钥路径"
          placeholder="/path/to/client-key.pem"
          value={ssl.clientKeyPath}
          disabled={!enabled}
          onChange={(v) => set("clientKeyPath", v)}
        />
      </div>
    </div>
  );
}

/** 证书文件选择字段（FR-103）：全宽文本输入 + 「浏览」系统文件选择器。 */
function FileField({
  label,
  placeholder,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const inputId = useId();

  async function browse() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: false,
        multiple: false,
        filters: [
          {
            name: "证书 / 私钥",
            extensions: ["pem", "crt", "cer", "key", "der"],
          },
          { name: "全部文件", extensions: ["*"] },
        ],
      });
      if (typeof selected === "string") onChange(selected);
    } catch {
      // Web 预览环境无系统对话框，保留手动输入
    }
  }

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <label
        htmlFor={inputId}
        className={
          disabled ? "font-medium text-muted-foreground" : "font-medium text-foreground"
        }
      >
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          type="text"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className="flex-1 font-mono"
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => void browse()}
          disabled={disabled}
        >
          <FolderOpenIcon data-icon="inline-start" strokeWidth={1.75} />
          浏览
        </Button>
      </div>
    </div>
  );
}
