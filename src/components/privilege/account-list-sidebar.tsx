"use client";

import {
  InfoIcon,
  Loader2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldIcon,
  UserIcon,
  XIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import type { OperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DriverKind, PrivilegeAccount } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

export type LoginFilter = "all" | "login" | "nologin";

/** 生成稳定的账号列表键（name@host） */
export function accountKey(account: PrivilegeAccount): string {
  return `${account.name}@${account.host ?? ""}`;
}

export interface AccountListSidebarProps {
  driver: DriverKind;
  totalCount: number;
  accounts: PrivilegeAccount[];
  selected: PrivilegeAccount | null;
  loading: boolean;
  canCreate: boolean;
  search: string;
  loginFilter: LoginFilter;
  onSearchChange: (value: string) => void;
  onLoginFilterChange: (filter: LoginFilter) => void;
  onReload: () => void;
  onOpenCreate: () => void;
  onSelect: (account: PrivilegeAccount) => void;
}

/**
 * 权限视图左侧主列表（Apple 系统设置 Master 侧栏）：
 * 支持账号检索、可登录状态筛选、手动刷新、MySQL 快捷建号以及清晰 Accent 选中高亮。
 */
export function AccountListSidebar({
  driver,
  totalCount,
  accounts,
  selected,
  loading,
  canCreate,
  search,
  loginFilter,
  onSearchChange,
  onLoginFilterChange,
  onReload,
  onOpenCreate,
  onSelect,
}: AccountListSidebarProps) {
  return (
    <aside className="flex min-h-0 flex-col border-b border-border bg-sidebar/55 md:border-r md:border-b-0">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-foreground">
              {driver === "postgresql" ? "角色清单" : "用户清单"}
            </span>
            <Badge variant="muted" size="xs" className="tabular-nums">
              {totalCount}
            </Badge>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label="刷新账号列表"
              title="刷新账号列表"
              disabled={loading}
              onClick={onReload}
            >
              <RefreshCwIcon
                className={cn("size-3.5", loading && "animate-spin")}
                strokeWidth={1.75}
              />
            </Button>
            {canCreate && (
              <Button type="button" size="xs" onClick={onOpenCreate}>
                <PlusIcon className="size-3.5" strokeWidth={1.75} />
                新建用户
              </Button>
            )}
          </div>
        </div>

        <div className="relative flex items-center">
          <SearchIcon
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            sizeVariant="sm"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索用户名或主机…"
            aria-label="搜索数据库账号"
            className="h-7 pl-7 pr-6 text-xs"
          />
          {search && (
            <button
              type="button"
              aria-label="清除账号搜索"
              onClick={() => onSearchChange("")}
              className="absolute right-1.5 flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {(
            [
              { key: "all", label: "全部" },
              { key: "login", label: "可登录" },
              { key: "nologin", label: "不可登录" },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onLoginFilterChange(item.key)}
              className={cn(
                "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                loginFilter === item.key
                  ? "bg-primary-subtle text-primary-accent"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {loading && totalCount === 0 ? (
          <li className="flex items-center justify-center gap-1.5 py-8 text-xs text-muted-foreground">
            <Loader2Icon className="size-3.5 animate-spin text-primary-accent" />
            正在加载账号…
          </li>
        ) : accounts.length === 0 ? (
          <li className="px-3 py-8 text-center text-xs text-muted-foreground">
            {totalCount > 0 ? "当前筛选下无匹配账号" : "暂无可见账号记录"}
          </li>
        ) : (
          accounts.map((account) => {
            const key = accountKey(account);
            const isSelected = selected !== null && accountKey(selected) === key;
            return (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => onSelect(account)}
                  aria-current={isSelected ? "true" : undefined}
                  className={cn(
                    "relative flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                    isSelected
                      ? "bg-primary-subtle font-medium text-foreground"
                      : "text-foreground/85 hover:bg-accent/70",
                  )}
                >
                  {isSelected && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-primary-accent"
                    />
                  )}
                  {account.canLogin ? (
                    <UserIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        isSelected ? "text-primary-accent" : "text-muted-foreground",
                      )}
                      strokeWidth={1.75}
                    />
                  ) : (
                    <ShieldIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {account.name}
                    {account.host ? (
                      <span className="text-muted-foreground">@{account.host}</span>
                    ) : null}
                  </span>
                  {!account.canLogin && (
                    <Badge variant="muted" size="xs">
                      不可登录
                    </Badge>
                  )}
                </button>
              </li>
            );
          })
        )}
      </ul>
    </aside>
  );
}

/** PostgreSQL 只读角色详情卡片（不显示 MySQL 的 SHOW GRANTS 提示） */
export function PostgresRoleDetail({
  account,
  target,
}: {
  account: PrivilegeAccount | null;
  target: OperationTarget | null;
}) {
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      {account ? (
        <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-4 shadow-2xs">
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
              </h3>
              <Badge variant={account.canLogin ? "success" : "muted"} size="xs">
                {account.canLogin ? "LOGIN" : "NOLOGIN"}
              </Badge>
            </div>
            {target && <ConnectionIdentityBadge target={target} variant="compact" />}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-border bg-card p-6 text-center">
          <ShieldIcon className="size-6 text-muted-foreground/70" strokeWidth={1.75} />
          <p className="text-sm font-medium text-foreground">PostgreSQL 角色只读视图</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            在左侧选择一个角色以查看其登录属性（LOGIN / NOLOGIN）。
          </p>
        </div>
      )}

      <div className="flex items-start gap-2.5 rounded-2xl border border-info/25 bg-info-subtle/70 p-3.5 text-xs leading-relaxed text-info-foreground">
        <InfoIcon className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
        <div className="flex flex-col gap-1">
          <p className="font-medium">PostgreSQL 角色与权限变更指引</p>
          <p className="opacity-90">
            本版仅以只读方式列出 PostgreSQL 角色属性。如需创建角色、修改登录权限或分配对象授权，请切回「浏览」工作区的 SQL 编辑器执行{" "}
            <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[11px]">
              GRANT
            </code>
            、
            <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[11px]">
              REVOKE
            </code>{" "}
            或{" "}
            <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[11px]">
              ALTER ROLE
            </code>
            。
          </p>
        </div>
      </div>
    </div>
  );
}
