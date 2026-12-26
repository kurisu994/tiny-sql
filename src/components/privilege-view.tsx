"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircleIcon,
  DatabaseIcon,
  HardDriveIcon,
  LockIcon,
  UserIcon,
} from "lucide-react";

import {
  AccountListSidebar,
  accountKey,
  PostgresRoleDetail,
  type LoginFilter,
} from "@/components/privilege/account-list-sidebar";
import { CreateUserDialog } from "@/components/privilege/create-user-dialog";
import { GrantMatrixPanel } from "@/components/privilege/grant-matrix-panel";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Button } from "@/components/ui/button";
import { isReadOnly } from "@/lib/connection-meta";
import {
  buildCreateUserPreviewSql,
  buildCreateUserSql,
  buildDropUserSql,
} from "@/lib/privilege";
import {
  dbApi,
  translateError,
  type PrivilegeAccount,
  type PrivilegeListResult,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

/**
 * 数据库用户与权限管理视图（FR-262 / P0-05 / Apple 系统设置主从分栏）：
 * - MySQL：左侧可搜索账号列表 + 独立新建用户弹窗（密码脱敏预览）+ 右侧 SHOW GRANTS 与权限矩阵；
 * - PostgreSQL：左侧角色列表 + 右侧角色属性名片与 SQL 编辑器引导（无 SHOW GRANTS 穿帮）；
 * - SQLite：专属嵌入式文件数据库空状态。
 */
export function PrivilegeView() {
  const openId = useSessionStore((s) => s.openId);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const databases = useSessionStore((s) => s.databases);
  const confirm = useConfirmStore((s) => s.confirm);

  const driver = activeConnection?.driver ?? "mysql";
  const appReadOnly = isReadOnly(activeConnection);

  const [list, setList] = useState<PrivilegeListResult | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<PrivilegeAccount | null>(null);
  const [grants, setGrants] = useState<string[]>([]);
  const [loadingGrants, setLoadingGrants] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [loginFilter, setLoginFilter] = useState<LoginFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);

  // 请求代次与选中代次守卫：防止快速切换账号/连接或授权请求返回后覆盖新选中账号的权限
  const accountsGen = useRef(0);
  const grantsGen = useRef(0);
  const selectionGen = useRef(0);
  const selectedKeyRef = useRef<string | null>(null);
  selectedKeyRef.current = selected ? accountKey(selected) : null;

  const connectionTarget = useMemo(
    () => (activeConnection ? createOperationTarget(activeConnection) : null),
    [activeConnection],
  );

  const reload = useCallback(async () => {
    if (!openId || driver === "sqlite") {
      setList(null);
      setError(null);
      return;
    }
    const token = ++accountsGen.current;
    setLoadingList(true);
    setError(null);
    try {
      const next = await dbApi.listAccounts(openId);
      if (token !== accountsGen.current) return;
      setList(next);
    } catch (e) {
      if (token !== accountsGen.current) return;
      setList(null);
      setError(translateError(e));
    } finally {
      if (token === accountsGen.current) setLoadingList(false);
    }
  }, [driver, openId]);

  useEffect(() => {
    accountsGen.current += 1;
    grantsGen.current += 1;
    selectionGen.current += 1;
    selectedKeyRef.current = null;
    setSelected(null);
    setGrants([]);
    setNotice(null);
    setError(null);
    void reload();
  }, [openId, driver, reload]);

  const loadGrants = useCallback(
    async (account: PrivilegeAccount) => {
      if (!openId || driver !== "mysql") {
        setGrants([]);
        setLoadingGrants(false);
        return;
      }
      const token = ++grantsGen.current;
      const expectedOpenId = openId;
      const expectedSelGen = selectionGen.current;
      const expectedKey = accountKey(account);
      setLoadingGrants(true);
      setError(null);
      try {
        const rows = await dbApi.showGrants(expectedOpenId, account.name, account.host);
        if (
          token !== grantsGen.current ||
          useSessionStore.getState().openId !== expectedOpenId ||
          selectionGen.current !== expectedSelGen ||
          selectedKeyRef.current !== expectedKey
        ) {
          return;
        }
        setGrants(rows);
      } catch (e) {
        if (
          token !== grantsGen.current ||
          useSessionStore.getState().openId !== expectedOpenId ||
          selectionGen.current !== expectedSelGen
        ) {
          return;
        }
        setGrants([]);
        setError(translateError(e));
      } finally {
        if (token === grantsGen.current) setLoadingGrants(false);
      }
    },
    [driver, openId],
  );

  function handleSelectAccount(account: PrivilegeAccount) {
    selectionGen.current += 1;
    selectedKeyRef.current = accountKey(account);
    setSelected(account);
    setNotice(null);
    if (driver === "mysql") {
      void loadGrants(account);
    } else {
      grantsGen.current += 1;
      setGrants([]);
      setLoadingGrants(false);
    }
  }

  /** P0-05：建号确认框使用脱敏预览 SQL，实际执行使用真实密码 SQL，绝不在 UI/报错回显密码 */
  async function handleCreateUser(
    user: string,
    host: string,
    password: string,
  ): Promise<boolean> {
    if (appReadOnly) {
      setError("该连接已设为应用只读，已拒绝创建用户。");
      return false;
    }
    const targetOpenId = openId;
    if (!targetOpenId) return false;
    const realSql = buildCreateUserSql(user, host, password);
    const previewSql = buildCreateUserPreviewSql(user, host, password);
    if (!realSql || !previewSql) {
      setError("用户名、主机或密码格式不合法。");
      return false;
    }

    const ok = await confirm({
      title: "创建 MySQL 用户",
      message: `将在目标数据库创建账号 '${user}'@'${host}'（下方预览已隐藏明文密码）。`,
      sql: previewSql,
      target: connectionTarget,
      confirmText: "创建用户",
    });
    const liveSession = useSessionStore.getState();
    if (!ok || liveSession.openId !== targetOpenId || isReadOnly(liveSession.activeConnection)) {
      return false;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await dbApi.query(targetOpenId, realSql, { allowWrite: true });
      if (useSessionStore.getState().openId !== targetOpenId) return true;
      await reload();
      if (useSessionStore.getState().openId !== targetOpenId) return true;
      const created: PrivilegeAccount = { name: user, host, canLogin: true };
      selectionGen.current += 1;
      selectedKeyRef.current = accountKey(created);
      setSelected(created);
      await loadGrants(created);
      setNotice(`已创建用户 '${user}'@'${host}'`);
      return true;
    } catch (e) {
      setError(translateError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteGrant(
    sql: string,
    mode: "grant" | "revoke",
  ): Promise<void> {
    if (appReadOnly) {
      setError("该连接已设为应用只读，已拒绝权限变更。");
      return;
    }
    const targetOpenId = openId;
    const targetAccount = selected;
    if (!targetOpenId || !targetAccount) return;
    const targetKey = accountKey(targetAccount);
    const targetSelGen = selectionGen.current;

    const ok = await confirm({
      title: mode === "grant" ? "授予数据库权限" : "收回数据库权限",
      message:
        mode === "grant"
          ? `确定为 ${targetKey} 授予以下权限？`
          : `确定从 ${targetKey} 收回以下权限？收回后可能立刻影响线上业务连接。`,
      sql,
      target: connectionTarget,
      confirmText: mode === "grant" ? "执行 GRANT" : "执行 REVOKE",
      danger: mode === "revoke",
    });
    const liveSession = useSessionStore.getState();
    if (
      !ok ||
      liveSession.openId !== targetOpenId ||
      isReadOnly(liveSession.activeConnection)
    ) {
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await dbApi.query(targetOpenId, sql, { allowWrite: true });
      // 仅当连接未切换且当前仍选中原账号时刷新 SHOW GRANTS，避免覆盖用户已切换的新账号（如 Bob）
      if (
        useSessionStore.getState().openId === targetOpenId &&
        selectionGen.current === targetSelGen &&
        selectedKeyRef.current === targetKey
      ) {
        await loadGrants(targetAccount);
        setNotice(mode === "grant" ? "权限授予已生效" : "权限已收回");
      }
    } catch (e) {
      if (useSessionStore.getState().openId === targetOpenId) {
        setError(translateError(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDropAccount(account: PrivilegeAccount): Promise<void> {
    if (appReadOnly) {
      setError("该连接已设为应用只读，已拒绝删除用户。");
      return;
    }
    const targetOpenId = openId;
    if (!targetOpenId) return;
    const sql = buildDropUserSql(account.name, account.host ?? "%");
    if (!sql) {
      setError("账号标识符不合法，无法生成 DROP USER 语句。");
      return;
    }

    const ok = await confirm({
      title: "永久删除 MySQL 用户",
      message: `删除账号 ${accountKey(account)} 后不可撤销，正在使用该账号的服务将无法重新建立连接。`,
      sql,
      target: connectionTarget,
      confirmText: "删除用户",
      danger: true,
    });
    const liveSession = useSessionStore.getState();
    if (
      !ok ||
      liveSession.openId !== targetOpenId ||
      isReadOnly(liveSession.activeConnection)
    ) {
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await dbApi.query(targetOpenId, sql, { allowWrite: true });
      if (useSessionStore.getState().openId !== targetOpenId) return;
      // 先清空选中账号与 grants，再刷新列表，避免对已删除账号二次发起 SHOW GRANTS 报错
      grantsGen.current += 1;
      selectionGen.current += 1;
      selectedKeyRef.current = null;
      setSelected(null);
      setGrants([]);
      await reload();
      setNotice(`已删除用户 ${accountKey(account)}`);
    } catch (e) {
      setError(translateError(e));
    } finally {
      setBusy(false);
    }
  }

  const filteredAccounts = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return (list?.accounts ?? []).filter((account) => {
      if (loginFilter === "login" && !account.canLogin) return false;
      if (loginFilter === "nologin" && account.canLogin) return false;
      if (!keyword) return true;
      return accountKey(account).toLowerCase().includes(keyword);
    });
  }, [list?.accounts, loginFilter, search]);

  if (!openId) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div className="flex max-w-xs flex-col items-center gap-2 rounded-2xl border border-border bg-card px-6 py-5 shadow-2xs">
          <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <DatabaseIcon className="size-5" strokeWidth={1.75} />
          </div>
          <p className="text-sm font-medium text-foreground">尚未打开连接</p>
          <p className="text-xs text-muted-foreground">
            请先在左侧连接栏打开 MySQL 或 PostgreSQL 连接。
          </p>
        </div>
      </div>
    );
  }

  if (driver === "sqlite") {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div className="flex max-w-sm flex-col items-center gap-2.5 rounded-2xl border border-border bg-card px-6 py-6 shadow-2xs">
          <div className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <HardDriveIcon className="size-5" strokeWidth={1.75} />
          </div>
          <p className="text-sm font-semibold text-foreground">
            SQLite 不提供服务端账号与权限系统
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            SQLite 是嵌入式本地文件数据库，没有独立的数据库用户、角色或 GRANT 机制，读写控制由操作系统文件权限与连接只读设置决定。
          </p>
          {connectionTarget && (
            <ConnectionIdentityBadge target={connectionTarget} variant="compact" />
          )}
        </div>
      </div>
    );
  }

  const mysqlWritable = driver === "mysql" && !list?.readOnly && !appReadOnly;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-xs">
      {(appReadOnly || error || notice) && (
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3.5 py-2">
          {appReadOnly && (
            <div className="flex items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-1.5 text-xs text-warning-foreground">
              <LockIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>
                当前连接已设为应用只读：可查阅用户与权限，禁止新建、删除或变更授权。
              </span>
            </div>
          )}
          {error && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-danger-subtle px-3 py-1.5 text-xs text-danger-foreground">
              <span className="flex items-center gap-1.5">
                <AlertCircleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
                {error}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void reload()}
              >
                重试
              </Button>
            </div>
          )}
          {notice && (
            <p className="rounded-xl bg-success-subtle px-3 py-1.5 text-xs text-success-foreground">
              {notice}
            </p>
          )}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[18rem_1fr]">
        <AccountListSidebar
          driver={driver}
          totalCount={list?.accounts.length ?? 0}
          accounts={filteredAccounts}
          selected={selected}
          loading={loadingList}
          canCreate={mysqlWritable}
          search={search}
          loginFilter={loginFilter}
          onSearchChange={setSearch}
          onLoginFilterChange={setLoginFilter}
          onReload={() => void reload()}
          onOpenCreate={() => setCreateOpen(true)}
          onSelect={handleSelectAccount}
        />

        <section className="min-h-0 overflow-hidden bg-background">
          {driver === "postgresql" ? (
            <PostgresRoleDetail account={selected} target={connectionTarget} />
          ) : selected ? (
            <GrantMatrixPanel
              key={accountKey(selected)}
              account={selected}
              grants={grants}
              loadingGrants={loadingGrants}
              databases={databases}
              target={connectionTarget}
              writable={mysqlWritable}
              busy={busy}
              onExecuteGrant={handleExecuteGrant}
              onDropAccount={handleDropAccount}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center">
              <div className="flex max-w-xs flex-col items-center gap-2">
                <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <UserIcon className="size-5" strokeWidth={1.75} />
                </div>
                <p className="text-sm font-medium text-foreground">选择一个 MySQL 账号</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  在左侧选中账号后，可查看其 SHOW GRANTS 明细并在可写连接下授予或收回权限。
                </p>
              </div>
            </div>
          )}
        </section>
      </div>

      <CreateUserDialog
        open={createOpen}
        target={connectionTarget}
        submitting={busy}
        onOpenChange={setCreateOpen}
        onCreate={handleCreateUser}
      />
    </div>
  );
}
