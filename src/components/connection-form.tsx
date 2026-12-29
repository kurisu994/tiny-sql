"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  DatabaseIcon,
  FingerprintIcon,
  Loader2Icon,
  LockIcon,
  PlugZapIcon,
  Trash2Icon,
} from "lucide-react";

import {
  ConnectionFormGeneral,
  type ConnectionGeneralFields,
} from "@/components/connection/connection-form-general";
import { ConnectionFormAdvanced } from "@/components/connection-form-advanced";
import { ConnectionFormSsh } from "@/components/connection-form-ssh";
import { ConnectionFormSsl } from "@/components/connection-form-ssl";
import { createOperationTarget } from "@/components/shared/operation-target";
import { confirmDiscardSessionChanges } from "@/components/shared/unsaved-changes";
import { Badge } from "@/components/ui/badge";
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
import { envLabel, isReadOnly } from "@/lib/connection-meta";
import type { ParsedConnectionUri } from "@/lib/connection-uri";
import {
  connectionApi,
  driverLabel,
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
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { isTabDirty, useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";

const EMPTY: ConnectionGeneralFields = {
  name: "",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: "",
  database: "",
};

const DRIVER_DEFAULTS: Record<
  DriverKind,
  Pick<ConnectionGeneralFields, "port" | "user">
> = {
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
  writeTimeoutEnabled: false,
  writeTimeoutSeconds: 30,
  compressionEnabled: false,
  autoConnect: false,
};

type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; report: ConnectionTestReport }
  | { kind: "err"; msg: string; isMitm?: boolean };

/** 毫秒展示：10ms 以上取整，以下保留一位，避免内网库统统显示 0 ms */
function formatMs(ms: number): string {
  return `${ms >= 10 ? Math.round(ms) : Math.round(ms * 10) / 10} ms`;
}

/**
 * 连接编辑三段式 Sheet 表单 —— 新建（editing=null）或编辑已有连接。
 *
 * 薄层组合常规（`ConnectionFormGeneral`）、SSH、SSL 与高级四个子面板，
 * 并在底部固定测试连接反馈与保存/删除操作栏。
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
  const openSettingsTo = useSettingsStore((s) => s.openSettingsTo);
  const existingGroups = useMemo(
    () => collectGroupNames(connections),
    [connections],
  );

  const [form, setForm] = useState<ConnectionGeneralFields>(() =>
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
  // 单调递增测试请求代次，确保字段编辑或重新测试后丢弃迟到的旧测试结果
  const testReqGenRef = useRef(0);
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

  const invalidateTest = () => {
    testReqGenRef.current += 1;
    setTest((prev) => (prev.kind === "idle" ? prev : { kind: "idle" }));
  };

  const toInput = (): ConnectionInput => {
    const isFile = isFileBasedDriver(driver);
    return {
      name: form.name,
      driver,
      host: isFile ? "" : form.host,
      port: isFile ? 0 : Number(form.port),
      user: isFile ? "" : form.user,
      password: isFile ? "" : form.password,
      database: form.database,
      // 文件型驱动（SQLite）不启用 SSH 与 SSL，避免切驱动前遗留的跳板/证书配置污染持久化与分享摘要
      ssh: isFile ? DEFAULT_SSH : ssh,
      ssl: isFile ? DEFAULT_SSL : ssl,
      advanced,
      readOnly,
      env,
      group: normalizeGroupName(group),
    };
  };

  const setField = <K extends keyof ConnectionGeneralFields>(
    key: K,
    value: ConnectionGeneralFields[K],
  ) => {
    setForm((f) => ({ ...f, [key]: value }));
    invalidateTest();
  };

  const fileBased = isFileBasedDriver(driver);

  async function pickDatabaseFile() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      title: "选择 SQLite 数据库文件",
      filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }],
      multiple: false,
    });
    if (typeof selected !== "string") return;
    setField("database", selected);
  }

  const changeDriver = (next: DriverKind) => {
    const previousDefaults = DRIVER_DEFAULTS[driver];
    const nextDefaults = DRIVER_DEFAULTS[next];
    setDriver(next);
    setForm((current) => ({
      ...current,
      port:
        current.port === previousDefaults.port
          ? nextDefaults.port
          : current.port,
      user:
        current.user === previousDefaults.user
          ? nextDefaults.user
          : current.user,
    }));
    invalidateTest();
  };

  const applyParsedUri = (parsed: ParsedConnectionUri) => {
    setDriver(parsed.driver);
    setForm((current) => ({
      ...current,
      name: current.name.trim() ? current.name : (parsed.suggestedName ?? current.name),
      host: parsed.host,
      port: parsed.port,
      user: parsed.user,
      password: parsed.password,
      database: parsed.database,
    }));
    if (parsed.sslMode) {
      setSsl((current) => ({ ...current, mode: parsed.sslMode! }));
    }
    invalidateTest();
  };

  async function onTest() {
    const reqGen = ++testReqGenRef.current;
    setTest({ kind: "testing" });
    try {
      const report = await connectionApi.test(
        toInput(),
        testPassphrase || undefined,
      );
      if (reqGen !== testReqGenRef.current) return;
      setTest({ kind: "ok", report });
    } catch (e) {
      if (reqGen !== testReqGenRef.current) return;
      const rawKey = typeof e === "string" ? e : String(e);
      setTest({
        kind: "err",
        msg: translateError(e),
        isMitm: rawKey === "error.ssh.host_key_mismatch",
      });
    }
  }

  async function onSave() {
    setSaving(true);
    invalidateTest();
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
          const ok = await confirmDiscardSessionChanges(session.tabs, {
            title: "改为应用只读",
            actionLabel: "切换为应用只读",
            message:
              "当前连接有未提交的表格编辑或未保存 SQL，改为应用只读将丢弃未提交表格草稿。确定继续？",
            confirmText: "丢弃并只读",
            target: createOperationTarget(editing),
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
    const session = useSessionStore.getState();
    if (session.openId === editing.id) {
      const canLeave = await confirmDiscardSessionChanges(session.tabs, {
        title: "删除当前连接",
        actionLabel: "删除连接",
        target: createOperationTarget(editing),
      });
      if (!canLeave) return;
    }
    const ok = await confirm({
      title: "删除连接",
      message: `确定删除连接「${editing.name}」？此操作不可撤销。`,
      target: createOperationTarget(editing),
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    if (session.openId === editing.id) await session.close();
    await remove(editing.id);
    onDone();
  }

  const canSave =
    form.name.trim() !== "" &&
    (fileBased ? form.database.trim() !== "" : form.host.trim() !== "");
  const envText = envLabel(env);

  return (
    <Tabs
      defaultValue="general"
      className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden"
    >
      {/* 固定顶部 Sheet Header + 四段式 Segmented Control */}
      <div className="shrink-0 space-y-3 border-b border-border bg-sidebar/55 px-5 pt-5 pb-3.5 pr-12">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary dark:text-[#409CFF]">
            <DatabaseIcon className="size-4" strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
                {editing ? `编辑连接：${editing.name}` : "新建连接"}
              </h2>
              <Badge variant="muted" size="xs">
                {driverLabel(driver)}
              </Badge>
              {envText && (
                <Badge
                  variant={
                    env === "prod"
                      ? "danger"
                      : env === "staging"
                        ? "warning"
                        : "info"
                  }
                  size="xs"
                >
                  {envText}
                </Badge>
              )}
              {readOnly && (
                <Badge variant="warning" size="xs">
                  <LockIcon className="size-2.5" strokeWidth={2} />
                  应用只读
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              配置数据库目标、SSH 多跳隧道、TLS 证书与连接保活策略。
            </p>
          </div>
        </div>

        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="general">常规</TabsTrigger>
          <TabsTrigger value="ssh" disabled={fileBased}>
            SSH
            {!fileBased && ssh.enabled && (
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-primary-accent"
              />
            )}
          </TabsTrigger>
          <TabsTrigger value="ssl" disabled={fileBased}>
            SSL
            {!fileBased && ssl.mode !== "disabled" && (
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-primary-accent"
              />
            )}
          </TabsTrigger>
          <TabsTrigger value="advanced">高级</TabsTrigger>
        </TabsList>
      </div>

      {/* 独立可滚动分组表单正文 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <TabsContent value="general">
          <ConnectionFormGeneral
            driver={driver}
            onDriverChange={changeDriver}
            form={form}
            onFieldChange={setField}
            onApplyParsedUri={applyParsedUri}
            isNew={!editing}
            onPickDatabaseFile={() => void pickDatabaseFile()}
            group={group}
            onGroupChange={setGroup}
            existingGroups={existingGroups}
            env={env}
            onEnvChange={setEnv}
            readOnly={readOnly}
            onReadOnlyChange={setReadOnly}
          />
        </TabsContent>

        <TabsContent value="ssh">
          <ConnectionFormSsh
            ssh={ssh}
            onChange={(nextSsh) => {
              setSsh(nextSsh);
              invalidateTest();
            }}
            testPassphrase={testPassphrase}
            onTestPassphraseChange={(next) => {
              setTestPassphrase(next);
              invalidateTest();
            }}
          />
        </TabsContent>

        <TabsContent value="ssl">
          <ConnectionFormSsl
            ssl={ssl}
            onChange={(nextSsl) => {
              setSsl(nextSsl);
              invalidateTest();
            }}
          />
        </TabsContent>

        <TabsContent value="advanced">
          <ConnectionFormAdvanced
            advanced={advanced}
            onChange={(nextAdvanced) => {
              setAdvanced(nextAdvanced);
              invalidateTest();
            }}
          />
        </TabsContent>
      </div>

      {/* 固定底部测试反馈与动作栏 */}
      <div className="shrink-0 space-y-2.5 border-t border-border bg-sidebar/70 px-5 py-3.5">
        {test.kind === "ok" && (
          <div className="flex items-start gap-2 rounded-xl border border-success/25 bg-success-subtle px-3 py-2 text-xs text-success-foreground">
            <CheckCircle2Icon
              className="mt-0.5 size-4 shrink-0"
              strokeWidth={1.75}
            />
            <div className="min-w-0 flex-1 tabular-nums">
              <p className="font-medium">
                ✓ 连接成功 · 延迟 {formatMs(test.report.pingMs)}
              </p>
              <p className="mt-0.5 text-[11px] opacity-85">
                {test.report.tunnelMs != null &&
                  `SSH 隧道 ${formatMs(test.report.tunnelMs)} · `}
                建立连接 {formatMs(test.report.connectMs)} · 总计{" "}
                {formatMs(test.report.totalMs)}
              </p>
            </div>
          </div>
        )}

        {test.kind === "err" && (
          <div className="flex items-start justify-between gap-2 rounded-xl border border-destructive/25 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
            <div className="flex min-w-0 items-start gap-2">
              <AlertCircleIcon
                className="mt-0.5 size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>✗ {test.msg}</span>
            </div>
            {test.isMitm && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => openSettingsTo("trusted-hosts")}
                className="shrink-0"
              >
                <FingerprintIcon data-icon="inline-start" strokeWidth={1.75} />
                信任主机设置
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2">
          {editing && (
            <Button
              type="button"
              variant="destructive-subtle"
              onClick={() => void onDelete()}
              disabled={saving}
            >
              <Trash2Icon data-icon="inline-start" strokeWidth={1.75} />
              删除
            </Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void onTest()}
              disabled={test.kind === "testing" || saving}
            >
              {test.kind === "testing" ? (
                <Loader2Icon
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <PlugZapIcon data-icon="inline-start" strokeWidth={1.75} />
              )}
              {test.kind === "testing" ? "测试中…" : "测试连接"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={onDone}
              disabled={saving}
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={() => void onSave()}
              disabled={!canSave || saving}
            >
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </div>
      </div>
    </Tabs>
  );
}
