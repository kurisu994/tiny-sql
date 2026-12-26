"use client";

import { useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  ShieldCheckIcon,
  ShieldIcon,
  ShieldMinusIcon,
  Trash2Icon,
  UserIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import type { OperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  buildGrantSql,
  buildRevokeSql,
  MYSQL_PRIVILEGES,
  type MysqlPrivilege,
} from "@/lib/privilege";
import type { DatabaseMeta, PrivilegeAccount } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

export interface GrantMatrixPanelProps {
  account: PrivilegeAccount;
  grants: string[];
  loadingGrants: boolean;
  databases: DatabaseMeta[];
  target: OperationTarget | null;
  writable: boolean;
  busy: boolean;
  onExecuteGrant: (sql: string, mode: "grant" | "revoke") => Promise<void>;
  onDropAccount: (account: PrivilegeAccount) => Promise<void>;
}

const PRIVILEGE_GROUPS: { title: string; items: readonly MysqlPrivilege[] }[] = [
  { title: "数据读写", items: ["SELECT", "INSERT", "UPDATE", "DELETE"] },
  { title: "结构与索引", items: ["CREATE", "ALTER", "DROP", "INDEX"] },
  { title: "管理权限", items: ["GRANT OPTION", "ALL PRIVILEGES"] },
];

/**
 * MySQL 账号右侧详情面板（Apple 系统设置风格）：
 * 顶部账号名片与隔离的高危删号按钮；下方分段切换「已授予权限（SHOW GRANTS 卡片）」与「权限操作矩阵」。
 */
export function GrantMatrixPanel({
  account,
  grants,
  loadingGrants,
  databases,
  target,
  writable,
  busy,
  onExecuteGrant,
  onDropAccount,
}: GrantMatrixPanelProps) {
  const [tab, setTab] = useState<"grants" | "manage">("grants");
  const [actionMode, setActionMode] = useState<"grant" | "revoke">("grant");
  const [privilege, setPrivilege] = useState<MysqlPrivilege>("SELECT");
  const [allDatabases, setAllDatabases] = useState(true);
  const [database, setDatabase] = useState("");
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const host = account.host ?? "%";
  const trimmedDb = database.trim();
  // 单库模式下禁止输入通配符 *，避免无意生成全局 *.* 授权
  const wildcardInSingleDb = !allDatabases && trimmedDb === "*";
  const effectiveDb = allDatabases ? "*" : wildcardInSingleDb ? "" : trimmedDb;
  const previewSql = wildcardInSingleDb
    ? null
    : actionMode === "grant"
      ? buildGrantSql(account.name, host, privilege, effectiveDb)
      : buildRevokeSql(account.name, host, privilege, effectiveDb);

  const selectableDbs = databases.filter((db) => !db.temporary);

  async function copyGrant(text: string, idx: number) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(idx);
      window.setTimeout(() => setCopiedIndex(null), 1500);
    } catch {
      // 剪贴板权限受限时静默忽略
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      {/* 账号名片头 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-2xs">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-xl",
              account.canLogin
                ? "bg-primary-subtle text-primary-accent"
                : "bg-muted text-muted-foreground",
            )}
          >
            {account.canLogin ? (
              <UserIcon className="size-5" strokeWidth={1.75} />
            ) : (
              <ShieldIcon className="size-5" strokeWidth={1.75} />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-mono text-sm font-semibold text-foreground">
                {account.name}
                {account.host ? `@${account.host}` : ""}
              </h3>
              <Badge variant={account.canLogin ? "success" : "muted"} size="xs">
                {account.canLogin ? "可登录" : "不可登录"}
              </Badge>
            </div>
            {target && <ConnectionIdentityBadge target={target} variant="compact" />}
          </div>
        </div>

        {/* 删除用户按钮刻意远离常规授权区域，降低误触风险 */}
        {writable && (
          <Button
            type="button"
            size="sm"
            variant="destructive-subtle"
            disabled={busy}
            onClick={() => void onDropAccount(account)}
          >
            <Trash2Icon className="size-3.5" strokeWidth={1.75} />
            删除用户
          </Button>
        )}
      </div>

      {/* 分段切换：已授予权限 / 权限操作 */}
      <Tabs
        value={writable ? tab : "grants"}
        onValueChange={(value) => setTab(value as "grants" | "manage")}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <div className="flex shrink-0 items-center justify-between gap-2">
          <TabsList variant="segmented">
            <TabsTrigger value="grants">
              <KeyRoundIcon className="size-3.5" strokeWidth={1.75} />
              已授予权限 ({grants.length})
            </TabsTrigger>
            {writable && (
              <TabsTrigger value="manage">
                <ShieldCheckIcon className="size-3.5" strokeWidth={1.75} />
                授予 / 收回权限
              </TabsTrigger>
            )}
          </TabsList>
        </div>

        <TabsContent value="grants" className="min-h-0 flex-1 overflow-y-auto">
          {loadingGrants ? (
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-6 text-xs text-muted-foreground">
              <Loader2Icon className="size-4 animate-spin text-primary-accent" />
              正在查询 SHOW GRANTS…
            </div>
          ) : grants.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
              暂无 SHOW GRANTS 记录
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {grants.map((grant, idx) => (
                <div
                  key={`${idx}-${grant.slice(0, 28)}`}
                  className="group flex items-start justify-between gap-2 rounded-xl border border-border bg-card p-3 shadow-2xs"
                >
                  <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground select-text">
                    {grant}
                  </pre>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label="复制该条 GRANT 语句"
                    title="复制语句"
                    onClick={() => void copyGrant(grant, idx)}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    {copiedIndex === idx ? (
                      <CheckIcon className="size-3.5 text-success" strokeWidth={2} />
                    ) : (
                      <CopyIcon className="size-3.5" strokeWidth={1.75} />
                    )}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        {writable && (
          <TabsContent value="manage" className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-2xs">
              {/* 动作切换：授予 vs 收回 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="inline-flex rounded-lg bg-muted p-0.5 ring-1 ring-border/70">
                  <button
                    type="button"
                    onClick={() => setActionMode("grant")}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all",
                      actionMode === "grant"
                        ? "bg-background text-foreground shadow-xs dark:bg-card"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ShieldCheckIcon className="size-3.5 text-success" strokeWidth={1.75} />
                    授予权限 (GRANT)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionMode("revoke")}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-all",
                      actionMode === "revoke"
                        ? "bg-background text-danger-foreground shadow-xs dark:bg-card"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ShieldMinusIcon
                      className="size-3.5 text-danger"
                      strokeWidth={1.75}
                    />
                    收回权限 (REVOKE)
                  </button>
                </div>

                {/* 同步下拉框：方便纯键盘快速选择全部 10 项白名单权限 */}
                <NativeSelect
                  sizeVariant="sm"
                  aria-label="选择权限项"
                  value={privilege}
                  onChange={(e) => setPrivilege(e.target.value as MysqlPrivilege)}
                >
                  {MYSQL_PRIVILEGES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </NativeSelect>
              </div>

              {/* 作用域选择：全局 *.* 开关 + 库名选择 */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-col">
                    <span className="text-xs font-medium text-foreground">
                      全局作用域（*.*）
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      关闭后可针对单个数据库（`db`.*）授予或收回权限
                    </span>
                  </div>
                  <Switch
                    checked={allDatabases}
                    onCheckedChange={(checked) => {
                      setAllDatabases(checked);
                      if (!checked && !database && selectableDbs[0]) {
                        setDatabase(selectableDbs[0].name);
                      }
                    }}
                    aria-label="全局作用域"
                  />
                </div>

                {!allDatabases && (
                  <div className="flex flex-col gap-1.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {selectableDbs.length > 0 && (
                        <NativeSelect
                          sizeVariant="sm"
                          wrapperClassName="w-full"
                          aria-label="选择目标数据库"
                          value={
                            selectableDbs.some((d) => d.name === database)
                              ? database
                              : ""
                          }
                          onChange={(e) => {
                            if (e.target.value) setDatabase(e.target.value);
                          }}
                        >
                          <option value="">从当前库列表快选…</option>
                          {selectableDbs.map((db) => (
                            <option key={db.name} value={db.name}>
                              {db.name}
                            </option>
                          ))}
                        </NativeSelect>
                      )}
                      <Input
                        sizeVariant="sm"
                        value={database}
                        aria-invalid={wildcardInSingleDb || undefined}
                        onChange={(e) => setDatabase(e.target.value)}
                        placeholder="输入库名（字母、数字、下划线）"
                        aria-label="目标数据库名"
                        className="font-mono"
                      />
                    </div>
                    {wildcardInSingleDb && (
                      <p className="text-[11px] text-danger-foreground">
                        单库模式不允许输入通配符 *；如需授予全局权限（*.*），请开启上方「全局作用域」开关。
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* 分类权限矩阵 */}
              <div className="flex flex-col gap-2.5">
                {PRIVILEGE_GROUPS.map((group) => (
                  <div key={group.title} className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {group.title}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {group.items.map((item) => {
                        const selected = privilege === item;
                        return (
                          <button
                            key={item}
                            type="button"
                            onClick={() => setPrivilege(item)}
                            className={cn(
                              "rounded-lg border px-2.5 py-1 font-mono text-[11px] font-medium transition-all",
                              selected
                                ? actionMode === "revoke"
                                  ? "border-destructive/50 bg-danger-subtle text-danger-foreground ring-1 ring-destructive/25"
                                  : "border-primary/50 bg-primary-subtle text-primary-accent ring-1 ring-primary/25"
                                : "border-border bg-background text-foreground/85 hover:bg-accent/70",
                            )}
                          >
                            {item}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* 实时 SQL 预览与执行按钮 */}
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <span className="text-[11px] font-medium text-muted-foreground">
                  待执行 SQL 预览
                </span>
                <pre className="overflow-x-auto rounded-xl border border-border bg-muted/60 px-3 py-2 font-mono text-[11px] text-foreground">
                  {previewSql ?? "-- 请填写合法的数据库名（字母、数字与下划线）"}
                </pre>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant={actionMode === "revoke" ? "destructive" : "default"}
                    disabled={busy || !previewSql}
                    onClick={() => {
                      if (previewSql) void onExecuteGrant(previewSql, actionMode);
                    }}
                  >
                    {actionMode === "grant" ? "预览并授予 GRANT" : "预览并收回 REVOKE"}
                  </Button>
                </div>
              </div>
            </div>
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
