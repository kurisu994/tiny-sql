"use client";

import { useId, useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  Link2Icon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import {
  looksLikeConnectionUri,
  parseConnectionUri,
  type ParsedConnectionUri,
} from "@/lib/connection-uri";
import {
  driverLabel,
  isFileBasedDriver,
  type ConnectionEnv,
  type DriverKind,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

/** 连接表单常规页的文本/端口字段集合 */
export interface ConnectionGeneralFields {
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** 连接表单「常规」标签页属性 */
export interface ConnectionFormGeneralProps {
  driver: DriverKind;
  onDriverChange: (next: DriverKind) => void;
  form: ConnectionGeneralFields;
  onFieldChange: <K extends keyof ConnectionGeneralFields>(
    key: K,
    value: ConnectionGeneralFields[K],
  ) => void;
  /** 从连接串一键解析填充回调（可选） */
  onApplyParsedUri?: (parsed: ParsedConnectionUri) => void;
  /** 新建模式下自动聚焦连接名称输入框 */
  isNew?: boolean;
  onPickDatabaseFile: () => void;
  group: string;
  onGroupChange: (group: string) => void;
  existingGroups: string[];
  env: ConnectionEnv;
  onEnvChange: (env: ConnectionEnv) => void;
  readOnly: boolean;
  onReadOnlyChange: (readOnly: boolean) => void;
}

/**
 * 连接表单「常规」标签页：
 * - 分组卡片收纳「基本连接」与「分类与安全保护」；
 * - 全部下拉框统一使用 `NativeSelect`，保持 `<select>`/`<option>` 与表单单测 100% 兼容。
 */
export function ConnectionFormGeneral({
  driver,
  onDriverChange,
  form,
  onFieldChange,
  onApplyParsedUri,
  isNew = false,
  onPickDatabaseFile,
  group,
  onGroupChange,
  existingGroups,
  env,
  onEnvChange,
  readOnly,
  onReadOnlyChange,
}: ConnectionFormGeneralProps) {
  const groupDatalistId = useId();
  const dbFileId = useId();
  const uriInputId = useId();
  const [uriText, setUriText] = useState("");
  const [uriFeedback, setUriFeedback] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);
  const fileBased = isFileBasedDriver(driver);

  function applyUri(raw: string) {
    const result = parseConnectionUri(raw);
    if (!result.ok) {
      setUriFeedback({ kind: "err", text: result.error });
      return;
    }
    if (onApplyParsedUri) {
      onApplyParsedUri(result.value);
    } else {
      onDriverChange(result.value.driver);
      onFieldChange("host", result.value.host);
      onFieldChange("port", result.value.port);
      onFieldChange("user", result.value.user);
      onFieldChange("password", result.value.password);
      onFieldChange("database", result.value.database);
    }
    const sslSuffix = result.value.sslMode
      ? `（SSL: ${result.value.sslMode}）`
      : "";
    setUriFeedback({
      kind: "ok",
      text: `已从连接串填充 ${driverLabel(result.value.driver)} 参数${sslSuffix}`,
    });
  }

  return (
    <div className="space-y-4">
      {/* 从连接串一键解析填充 */}
      <div className="space-y-2 rounded-xl border border-border bg-card p-3.5 shadow-2xs">
        <label
          htmlFor={uriInputId}
          className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground"
        >
          <Link2Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span>从连接串填充</span>
        </label>
        <div className="flex gap-2">
          <Input
            id={uriInputId}
            value={uriText}
            onChange={(event) => {
              setUriText(event.target.value);
              if (uriFeedback) setUriFeedback(null);
            }}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text");
              if (pasted && looksLikeConnectionUri(pasted)) {
                event.preventDefault();
                const trimmed = pasted.trim();
                setUriText(trimmed);
                applyUri(trimmed);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                applyUri(uriText);
              }
            }}
            placeholder="粘贴 mysql://、postgresql://、sqlite:// 或 jdbc: 连接串自动填充"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            className="flex-1 font-mono text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => applyUri(uriText)}
            disabled={!uriText.trim()}
          >
            解析填充
          </Button>
        </div>
        {uriFeedback && (
          <p
            role={uriFeedback.kind === "err" ? "alert" : "status"}
            className={cn(
              "flex items-center gap-1.5 text-[11px]",
              uriFeedback.kind === "ok"
                ? "text-success-foreground"
                : "text-danger-foreground",
            )}
          >
            {uriFeedback.kind === "ok" ? (
              <CheckCircle2Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
            ) : (
              <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
            )}
            <span>{uriFeedback.text}</span>
          </p>
        )}
      </div>

      {/* 基本连接卡片 */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
          基本连接
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs">
            <span className="font-medium text-foreground">数据库类型</span>
            <NativeSelect
              value={driver}
              onChange={(event) =>
                onDriverChange(event.target.value as DriverKind)
              }
              wrapperClassName="w-full"
            >
              <option value="mysql">MySQL</option>
              <option value="postgresql">PostgreSQL</option>
              <option value="sqlite">SQLite</option>
            </NativeSelect>
          </label>

          <GeneralField
            label="连接名称"
            placeholder="如：核心账务主库"
            value={form.name}
            onChange={(v) => onFieldChange("name", v)}
            autoFocus={isNew}
          />
        </div>

        {fileBased ? (
          <div className="flex flex-col gap-1.5 text-xs">
            <label htmlFor={dbFileId} className="font-medium text-foreground">
              数据库文件
            </label>
            <div className="flex gap-2">
              <Input
                id={dbFileId}
                value={form.database}
                onChange={(event) => onFieldChange("database", event.target.value)}
                placeholder="/path/to/app.db"
                className="flex-1 font-mono"
              />
              <Button
                type="button"
                variant="outline"
                onClick={onPickDatabaseFile}
              >
                <FolderOpenIcon data-icon="inline-start" strokeWidth={1.75} />
                浏览…
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
              <GeneralField
                label="主机"
                placeholder="127.0.0.1"
                value={form.host}
                onChange={(v) => onFieldChange("host", v)}
                mono
              />
              <GeneralField
                label="端口"
                type="number"
                value={String(form.port)}
                onChange={(v) => onFieldChange("port", Number(v))}
                mono
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <GeneralField
                label="用户"
                value={form.user}
                onChange={(v) => onFieldChange("user", v)}
              />
              <GeneralField
                label="密码"
                type="password"
                value={form.password}
                onChange={(v) => onFieldChange("password", v)}
              />
            </div>

            <GeneralField
              label="默认数据库（可空）"
              placeholder="留空则连接后按需选择"
              value={form.database}
              onChange={(v) => onFieldChange("database", v)}
              mono
            />
          </>
        )}

        {driver === "postgresql" && (
          <p className="rounded-lg bg-muted/55 px-3 py-2 text-xs text-muted-foreground">
            PostgreSQL 默认端口为 5432；可在「SSL」标签页配置 TLS 模式与 CA/客户端证书路径。
          </p>
        )}
        {fileBased && (
          <p className="rounded-lg bg-muted/55 px-3 py-2 text-xs text-muted-foreground">
            SQLite 直接打开本地文件：不需要主机 / 账号，SSH 与 SSL 配置不生效；
            文件不存在时连接会失败，不会自动创建。
          </p>
        )}
      </div>

      {/* 分类与防误操作卡片 */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
          分类与安全保护
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs">
            <span className="font-medium text-foreground">分组（可选）</span>
            <Input
              type="text"
              list={groupDatalistId}
              value={group}
              onChange={(event) => onGroupChange(event.target.value)}
              placeholder="如：核心业务 / 测试环境"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id={groupDatalistId}>
              {existingGroups.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>

          <label className="flex flex-col gap-1.5 text-xs">
            <span className="font-medium text-foreground">环境</span>
            <NativeSelect
              value={env}
              onChange={(event) =>
                onEnvChange(event.target.value as ConnectionEnv)
              }
              wrapperClassName="w-full"
            >
              <option value="none">无</option>
              <option value="prod">生产</option>
              <option value="staging">预发</option>
              <option value="dev">开发</option>
            </NativeSelect>
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2.5 text-xs text-foreground">
          <input
            type="checkbox"
            checked={readOnly}
            onChange={(event) => onReadOnlyChange(event.target.checked)}
            className="size-4 accent-primary"
          />
          <span>应用只读（拒绝写操作，不替代数据库账号权限）</span>
        </label>
      </div>
    </div>
  );
}

function GeneralField({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  disabled = false,
  mono = false,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
  autoFocus?: boolean;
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
          disabled={disabled}
          autoFocus={autoFocus}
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
            disabled={disabled}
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
