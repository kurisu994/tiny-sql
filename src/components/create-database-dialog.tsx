"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  DatabaseIcon,
} from "lucide-react";

import { SqlPreviewTray } from "@/components/ddl/sql-preview-tray";
import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { connectionEnv } from "@/lib/connection-meta";
import { translateError, type StoredConnection } from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useSessionStore } from "@/stores/session-store";

const CHARSET_OPTIONS = [
  {
    value: "utf8mb4",
    label: "utf8mb4",
    collations: ["utf8mb4_general_ci", "utf8mb4_unicode_ci", "utf8mb4_bin"],
  },
  {
    value: "utf8",
    label: "utf8",
    collations: ["utf8_general_ci", "utf8_unicode_ci", "utf8_bin"],
  },
  {
    value: "latin1",
    label: "latin1",
    collations: ["latin1_swedish_ci", "latin1_general_ci", "latin1_bin"],
  },
  {
    value: "gbk",
    label: "gbk",
    collations: ["gbk_chinese_ci", "gbk_bin"],
  },
] as const;

/** CreateDatabaseDialog 公开属性契约 */
export interface CreateDatabaseDialogProps {
  open: boolean;
  connection: StoredConnection | null;
  onOpenChange: (open: boolean) => void;
}

/**
 * 新建数据库对话框（Apple macOS 紧凑 Sheet 风格，sm:max-w-md / 448px）：
 * - 统一垂直标签排版（无英文冒号），同屏内联 3 行实时 CREATE DATABASE 预览；
 * - 生产环境连接下显式标示并在创建前走全局确认队列保护。
 */
export function CreateDatabaseDialog({
  open,
  connection,
  onOpenChange,
}: CreateDatabaseDialogProps) {
  const createDatabase = useSessionStore((s) => s.createDatabase);
  const confirm = useConfirmStore((s) => s.confirm);
  const [name, setName] = useState("");
  const [charset, setCharset] = useState("");
  const [collation, setCollation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setCharset("");
    setCollation("");
    setSaving(false);
    setError(null);
  }, [open, connection?.id]);

  const collationOptions = useMemo(
    () =>
      CHARSET_OPTIONS.find((option) => option.value === charset)?.collations ??
      [],
    [charset],
  );
  const sqlPreview = useMemo(
    () => buildCreateDatabaseSqlPreview(name, charset, collation),
    [name, charset, collation],
  );
  const operationTarget = useMemo(
    () =>
      connection
        ? createOperationTarget(connection, {
            database: name.trim() || null,
          })
        : null,
    [connection, name],
  );

  const isProd = connectionEnv(connection) === "prod";
  const canSubmit = name.trim().length > 0 && !saving && connection !== null;

  function updateCharset(next: string) {
    setCharset(next);
    const nextCollations =
      CHARSET_OPTIONS.find((option) => option.value === next)?.collations ?? [];
    setCollation((current) =>
      current === "" || nextCollations.some((value) => value === current)
        ? current
        : "",
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!connection || !canSubmit) return;

    if (isProd) {
      const ok = await confirm({
        title: "在生产连接新建数据库",
        message: `即将在生产环境连接「${connection.name}」下新建数据库「${name.trim()}」，确定继续吗？`,
        sql: sqlPreview,
        target: operationTarget,
        confirmText: "创建数据库",
        danger: true,
      });
      if (!ok) return;
    }

    setSaving(true);
    setError(null);
    try {
      await createDatabase(connection.id, {
        name,
        charset: charset || null,
        collation: collation || null,
      });
      onOpenChange(false);
    } catch (err) {
      setError(translateError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open && connection !== null} onOpenChange={onOpenChange}>
      <DialogContent size="md" showCloseButton={false}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <DatabaseIcon
                className="size-4 text-primary-accent"
                strokeWidth={1.75}
              />
              <DialogTitle>新建数据库</DialogTitle>
            </div>
            {operationTarget && (
              <ConnectionIdentityBadge
                target={operationTarget}
                variant="sheet"
                className="mt-1"
              />
            )}
          </DialogHeader>

          <div className="flex flex-col gap-3 text-xs">
            <label className="flex flex-col gap-1.5">
              <span className="font-medium text-foreground">数据库名称</span>
              <Input
                autoFocus
                sizeVariant="sm"
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如 app_analytics"
                spellCheck={false}
                className="font-mono"
              />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="font-medium text-foreground">字符集</span>
                <NativeSelect
                  sizeVariant="sm"
                  wrapperClassName="w-full"
                  value={charset}
                  disabled={saving}
                  onChange={(e) => updateCharset(e.target.value)}
                >
                  <option value="">服务器默认</option>
                  {CHARSET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="font-medium text-foreground">排序规则</span>
                <NativeSelect
                  sizeVariant="sm"
                  wrapperClassName="w-full"
                  value={collation}
                  disabled={saving || charset === ""}
                  onChange={(e) => setCollation(e.target.value)}
                >
                  <option value="">服务器默认</option>
                  {collationOptions.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </div>

            {isProd && (
              <div className="flex items-center gap-1.5 rounded-lg border border-danger/25 bg-danger-subtle/50 px-2.5 py-1.5 text-[11px] text-danger-foreground">
                <AlertTriangleIcon
                  className="size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <span>当前目标为生产环境连接，提交前会要求二次确认。</span>
              </div>
            )}

            {/* 同屏可折叠实时 SQL 预览 */}
            <SqlPreviewTray
              sql={sqlPreview}
              maxHeightClassName="max-h-24"
            />

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-danger/25 bg-danger-subtle/55 px-3 py-2 text-xs text-danger-foreground"
              >
                <AlertCircleIcon
                  className="mt-0.5 size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <span>{error}</span>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {saving ? "创建中…" : "创建数据库"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function buildCreateDatabaseSqlPreview(
  name: string,
  charset: string,
  collation: string,
) {
  const lines = [
    `CREATE DATABASE ${quotePreviewIdentifier(name.trim() || "数据库名称")}`,
  ];
  if (charset) lines.push(`  DEFAULT CHARACTER SET = ${charset}`);
  if (collation) lines.push(`  DEFAULT COLLATE = ${collation}`);
  return `${lines.join("\n")};`;
}

function quotePreviewIdentifier(value: string) {
  return "`" + value.replace(/`/g, "``") + "`";
}
