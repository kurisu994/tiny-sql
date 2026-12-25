"use client";

import { useId, useMemo, useState } from "react";

import { ConnectionFormAdvanced } from "@/components/connection-form-advanced";
import { ConnectionFormSsh } from "@/components/connection-form-ssh";
import { ConnectionFormSsl } from "@/components/connection-form-ssl";
import { EyeIcon, EyeOffIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  collectGroupNames,
  normalizeGroupName,
} from "@/lib/connection-groups";
import { isReadOnly } from "@/lib/connection-meta";
import {
  connectionApi,
  isFileBasedDriver,
  translateError,
  type AdvancedConfig,
  type ConnectionEnv,
  type ConnectionInput,
  type ConnectionTestReport,
  type DriverKind,
  type SshConfig,
  type SslConfig,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { isTabDirty, useSessionStore } from "@/stores/session-store";

interface FormFields {
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

const EMPTY: FormFields = {
  name: "",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: "",
  database: "",
};

const DRIVER_DEFAULTS: Record<DriverKind, Pick<FormFields, "port" | "user">> = {
  mysql: { port: 3306, user: "root" },
  postgresql: { port: 5432, user: "postgres" },
  // SQLite 连的是本地文件，端口与账号不参与连接，留空占位
  sqlite: { port: 0, user: "" },
};

const DEFAULT_SSH: SshConfig = { enabled: false, hops: [] };

const DEFAULT_SSL: SslConfig = {
  mode: "disabled",
  caPath: "",
  clientCertPath: "",
  clientKeyPath: "",
};

const DEFAULT_ADVANCED: AdvancedConfig = {
  keepAliveEnabled: true,
  keepAliveIntervalSeconds: 60,
  keepAliveFailureThreshold: 3,
  connectTimeoutEnabled: true,
  connectTimeoutSeconds: 30,
  readTimeoutEnabled: false,
  readTimeoutSeconds: 30,
  writeTimeoutEnabled: true,
  writeTimeoutSeconds: 30,
  compressionEnabled: false,
  autoConnect: false,
};

type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; report: ConnectionTestReport }
  | { kind: "err"; msg: string };

/** 毫秒展示：10ms 以上取整，以下保留一位，避免内网库统统显示 0 ms */
function formatMs(ms: number): string {
  return `${ms >= 10 ? Math.round(ms) : Math.round(ms * 10) / 10} ms`;
}

/**
 * 连接编辑表单 —— 新建（editing=null）或编辑已有连接。
 *
 * 薄层组合常规字段、`ConnectionFormSsh`、`ConnectionFormSsl` 与 `ConnectionFormAdvanced`。
 * 父组件用 key 强制重挂载以重置表单。
 */
export function ConnectionForm({
  editing,
  onDone,
}: {
  editing: StoredConnection | null;
  onDone: () => void;
}) {
  const { connections, create, update, remove } = useConnectionStore();
  const confirm = useConfirmStore((s) => s.confirm);
  const groupDatalistId = useId();
  const existingGroups = useMemo(
    () => collectGroupNames(connections),
    [connections],
  );

  const [form, setForm] = useState<FormFields>(() =>
    editing
      ? {
          name: editing.name,
          host: editing.host,
          port: editing.port,
          user: editing.user,
          password: editing.password,
          database: editing.database,
        }
      : EMPTY,
  );
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  // 只用于当前表单的“测试连接”，不会进入 ConnectionInput 或持久化配置。
  const [testPassphrase, setTestPassphrase] = useState("");
  const [saving, setSaving] = useState(false);
  const [driver, setDriver] = useState<DriverKind>(
    () => editing?.driver ?? "mysql",
  );
  const [ssh, setSsh] = useState<SshConfig>(
    () => editing?.ssh ?? DEFAULT_SSH,
  );
  const [ssl, setSsl] = useState<SslConfig>(
    () => ({ ...DEFAULT_SSL, ...editing?.ssl }),
  );
  const [advanced, setAdvanced] = useState<AdvancedConfig>(
    () => ({ ...DEFAULT_ADVANCED, ...editing?.advanced }),
  );
  const [readOnly, setReadOnly] = useState(() => isReadOnly(editing));
  const [env, setEnv] = useState<ConnectionEnv>(() => editing?.env ?? "none");
  const [group, setGroup] = useState<string>(() => editing?.group ?? "");

  const toInput = (): ConnectionInput => ({
    name: form.name,
    driver,
    host: form.host,
    port: Number(form.port),
    user: form.user,
    password: form.password,
    database: form.database,
    ssh,
    ssl,
    advanced,
    readOnly,
    env,
    group: normalizeGroupName(group),
  });

  const set = <K extends keyof FormFields>(key: K, value: FormFields[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  // SQLite 等文件型 driver：database 字段承载数据库文件路径，主机/端口/账号均不适用
  const fileBased = isFileBasedDriver(driver);

  async function pickDatabaseFile() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      title: "选择 SQLite 数据库文件",
      filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }],
      multiple: false,
    });
    if (typeof selected !== "string") return;
    set("database", selected);
    setTest({ kind: "idle" });
  }

  const changeDriver = (next: DriverKind) => {
    const previousDefaults = DRIVER_DEFAULTS[driver];
    const nextDefaults = DRIVER_DEFAULTS[next];
    setDriver(next);
    setForm((current) => ({
      ...current,
      port: current.port === previousDefaults.port ? nextDefaults.port : current.port,
      user: current.user === previousDefaults.user ? nextDefaults.user : current.user,
    }));
    setTest({ kind: "idle" });
  };

  async function onTest() {
    setTest({ kind: "testing" });
    try {
      const report = await connectionApi.test(toInput(), testPassphrase || undefined);
      setTest({ kind: "ok", report });
    } catch (e) {
      setTest({ kind: "err", msg: translateError(e) });
    }
  }

  async function onSave() {
    setSaving(true);
    setTest({ kind: "idle" });
    try {
      const input = toInput();
      if (editing) {
        const session = useSessionStore.getState();
        if (
          input.readOnly &&
          !isReadOnly(editing) &&
          session.openId === editing.id &&
          session.tabs.some(isTabDirty)
        ) {
          const ok = await confirm({
            title: "改为应用只读",
            message: "当前连接有未提交的编辑或未执行 SQL，改为只读将丢弃这些变更。",
            confirmText: "丢弃并只读",
            danger: true,
          });
          if (!ok) return;
          session.discardAllPendingEdits();
        }
        const next = { ...editing, ...input };
        await update(next);
        session.syncStoredConnection(next);
      } else {
        await create(input);
      }
      onDone();
    } catch (e) {
      setTest({ kind: "err", msg: translateError(e) });
    } finally {
      setSaving(false);
    }
  }

  async function onDelete() {
    if (!editing) return;
    const ok = await confirm({
      title: "删除连接",
      message: `确定删除连接「${editing.name}」？此操作不可撤销。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await remove(editing.id);
    onDone();
  }

  // 文件型 driver 校验的是文件路径，网络型校验主机
  const canSave =
    form.name.trim() !== "" &&
    (fileBased ? form.database.trim() !== "" : form.host.trim() !== "");

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">
        {editing ? `编辑连接：${editing.name}` : "新建连接"}
      </h2>

      <Tabs defaultValue="general">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="general">常规</TabsTrigger>
          <TabsTrigger value="ssh" disabled={fileBased}>
            SSH
          </TabsTrigger>
          <TabsTrigger value="ssl" disabled={fileBased}>
            SSL
          </TabsTrigger>
          <TabsTrigger value="advanced">高级</TabsTrigger>
        </TabsList>

        <TabsContent value="general">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-neutral-600 dark:text-neutral-400">数据库类型</span>
              <select
                value={driver}
                onChange={(event) => changeDriver(event.target.value as DriverKind)}
                className="rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
              >
                <option value="mysql">MySQL</option>
                <option value="postgresql">PostgreSQL</option>
                <option value="sqlite">SQLite</option>
              </select>
            </label>
            <Field
              label="连接名称"
              value={form.name}
              onChange={(v) => set("name", v)}
            />
            {fileBased ? (
              <label className="col-span-2 flex flex-col gap-1 text-sm">
                <span className="text-neutral-600 dark:text-neutral-400">数据库文件</span>
                <div className="flex gap-2">
                  <input
                    value={form.database}
                    onChange={(event) => set("database", event.target.value)}
                    placeholder="/path/to/app.db"
                    className="flex-1 rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
                  />
                  <Button type="button" variant="outline" onClick={pickDatabaseFile}>
                    浏览…
                  </Button>
                </div>
              </label>
            ) : (
              <>
                <Field
                  label="默认数据库（可空）"
                  value={form.database}
                  onChange={(v) => set("database", v)}
                />
                <Field label="主机" value={form.host} onChange={(v) => set("host", v)} />
                <Field
                  label="端口"
                  type="number"
                  value={String(form.port)}
                  onChange={(v) => set("port", Number(v))}
                />
                <Field label="用户" value={form.user} onChange={(v) => set("user", v)} />
                <Field
                  label="密码"
                  type="password"
                  value={form.password}
                  onChange={(v) => set("password", v)}
                />
              </>
            )}
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-neutral-600 dark:text-neutral-400">分组（可选）</span>
              <input
                type="text"
                list={groupDatalistId}
                value={group}
                onChange={(event) => setGroup(event.target.value)}
                placeholder="如：核心业务 / 测试环境"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                className="rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
              />
              <datalist id={groupDatalistId}>
                {existingGroups.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-neutral-600 dark:text-neutral-400">环境</span>
              <select
                value={env}
                onChange={(event) => setEnv(event.target.value as ConnectionEnv)}
                className="rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-600 dark:bg-neutral-900"
              >
                <option value="none">无</option>
                <option value="prod">生产</option>
                <option value="staging">预发</option>
                <option value="dev">开发</option>
              </select>
            </label>
            <label className="col-span-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
              />
              <span>应用只读（拒绝写操作，不替代数据库账号权限）</span>
            </label>
          </div>
          {driver === "postgresql" && (
            <p className="mt-3 text-xs text-neutral-500">
              PostgreSQL 默认端口为 5432；可在「SSL」标签页配置 TLS 模式与 CA/客户端证书路径。
            </p>
          )}
          {fileBased && (
            <p className="mt-3 text-xs text-neutral-500">
              SQLite 直接打开本地文件：不需要主机 / 账号，SSH 与 SSL 配置不生效；
              文件不存在时连接会失败，不会自动创建。
            </p>
          )}
        </TabsContent>

        <TabsContent value="ssh">
          <ConnectionFormSsh
            ssh={ssh}
            onChange={setSsh}
            testPassphrase={testPassphrase}
            onTestPassphraseChange={setTestPassphrase}
          />
        </TabsContent>

        <TabsContent value="ssl">
          <ConnectionFormSsl ssl={ssl} onChange={setSsl} />
        </TabsContent>

        <TabsContent value="advanced">
          <ConnectionFormAdvanced advanced={advanced} onChange={setAdvanced} />
        </TabsContent>
      </Tabs>

      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={onTest}
          disabled={test.kind === "testing"}
        >
          {test.kind === "testing" ? "测试中…" : "测试连接"}
        </Button>
        <Button
          type="button"
          onClick={onSave}
          disabled={!canSave || saving}
        >
          {saving ? "保存中…" : "保存"}
        </Button>
        {editing && (
          <Button
            type="button"
            variant="destructive"
            onClick={onDelete}
            className="ml-auto"
          >
            删除
          </Button>
        )}
      </div>

      {test.kind === "ok" && (
        <div className="rounded-md bg-green-100 px-3 py-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-300">
          <p>✓ 连接成功 · 延迟 {formatMs(test.report.pingMs)}</p>
          {/* 延迟是热连接上的 SELECT 1 往返，握手与建隧道单列，方便判断慢在哪一段 */}
          <p className="mt-0.5 text-xs opacity-80">
            {test.report.tunnelMs != null &&
              `SSH 隧道 ${formatMs(test.report.tunnelMs)} · `}
            建立连接 {formatMs(test.report.connectMs)} · 总计{" "}
            {formatMs(test.report.totalMs)}
          </p>
        </div>
      )}
      {test.kind === "err" && (
        <p className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-300">
          ✗ {test.msg}
        </p>
      )}
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  disabled?: boolean;
}) {
  const isPassword = type === "password";
  const [show, setShow] = useState(false);
  // 密码框可切换明文；其余沿用传入 type
  const inputType = isPassword ? (show ? "text" : "password") : type;
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-neutral-600 dark:text-neutral-400">{label}</span>
      <div className="relative">
        <input
          type={inputType}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          // 关闭 WKWebView 的自动首字母大写 / 纠错 / 自动填充 / 拼写检查
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className={cn(
            "w-full rounded-md border border-neutral-300 px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900",
            isPassword && "pr-9",
          )}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            tabIndex={-1}
            title={show ? "隐藏" : "显示"}
            disabled={disabled}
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
