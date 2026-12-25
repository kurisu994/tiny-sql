"use client";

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
 * 连接表单「SSL」标签页组件（同时适用于 MySQL 与 PostgreSQL）。
 */
export function ConnectionFormSsl({ ssl, onChange }: ConnectionFormSslProps) {
  const enabled = ssl.mode !== "disabled";
  const set = <K extends keyof SslConfig>(key: K, value: SslConfig[K]) =>
    onChange({ ...ssl, [key]: value });

  return (
    <div className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-neutral-600 dark:text-neutral-400">SSL 模式</span>
        <select
          value={ssl.mode}
          onChange={(e) => set("mode", e.target.value as SslMode)}
          className="rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
        >
          {SSL_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FileField
          label="CA 证书路径"
          value={ssl.caPath}
          disabled={!enabled}
          onChange={(v) => set("caPath", v)}
        />
        <FileField
          label="客户端证书路径"
          value={ssl.clientCertPath}
          disabled={!enabled}
          onChange={(v) => set("clientCertPath", v)}
        />
        <FileField
          label="客户端私钥路径"
          value={ssl.clientKeyPath}
          disabled={!enabled}
          onChange={(v) => set("clientKeyPath", v)}
        />
      </div>
    </div>
  );
}

/** 证书文件选择字段（FR-103）：文本输入 + 「浏览」系统文件选择器。 */
function FileField({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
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
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <div className="flex gap-1">
        <input
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded-md border border-neutral-300 px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900"
        />
        <button
          type="button"
          onClick={browse}
          disabled={disabled}
          className="shrink-0 rounded-md border border-neutral-300 px-2 text-xs hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-600 dark:hover:bg-neutral-800"
        >
          浏览
        </button>
      </div>
    </label>
  );
}
