"use client";

import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { Button } from "@/components/ui/button";
import {
  dataDiffApi,
  translateDataDiffError,
  type DataDiffKind,
  type DataDiffResult,
  type DataDiffRow,
} from "@/lib/api/data-diff";
import { isReadOnly } from "@/lib/connection-meta";
import {
  buildDmlPreview,
  buildTableEditsFromDiff,
  filterDiffRows,
  summarizeDiffCounts,
} from "@/lib/data-diff";
import { preferredDatabase } from "@/lib/databases";
import { baseTablesOnly } from "@/lib/schema-diff";
import {
  dbApi,
  type DatabaseMeta,
  type SchemaMeta,
  type TableMeta,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore, type OpenSessionInfo } from "@/stores/session-store";

export interface DataDiffSide {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
}

export interface DataDiffViewProps {
  /** 可选：从外部对比台带入的源/目标连接与库作用域 */
  initialLeft?: Partial<DataDiffSide>;
  initialRight?: Partial<DataDiffSide>;
}

const emptySide: DataDiffSide = {
  connectionId: "",
  database: "",
  schema: "",
  table: "",
};

function useSideMetadata(
  side: DataDiffSide,
  session: OpenSessionInfo | null,
  setSide: Dispatch<SetStateAction<DataDiffSide>>,
  setDatabases: Dispatch<SetStateAction<DatabaseMeta[]>>,
  setSchemas: Dispatch<SetStateAction<SchemaMeta[]>>,
  setTables: Dispatch<SetStateAction<TableMeta[]>>,
) {
  useEffect(() => {
    if (!side.connectionId) {
      setDatabases([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listDatabases(side.connectionId)
      .then((dbs) => {
        if (cancelled) return;
        setDatabases(dbs);
        setSide((cur) => {
          if (cur.connectionId !== side.connectionId || cur.database) return cur;
          const db = preferredDatabase(dbs);
          return db ? { ...cur, database: db } : cur;
        });
      })
      .catch(() => {
        if (!cancelled) setDatabases([]);
      });
    return () => {
      cancelled = true;
    };
  }, [side.connectionId, setDatabases, setSide]);

  useEffect(() => {
    if (!session || session.connection.driver !== "postgresql" || !side.database) {
      setSchemas([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listSchemas(side.connectionId, side.database)
      .then((list) => {
        if (cancelled) return;
        setSchemas(list);
        setSide((cur) => {
          if (cur.connectionId !== side.connectionId || cur.database !== side.database || cur.schema) {
            return cur;
          }
          const def = list.find((s) => s.isDefault)?.name ?? list[0]?.name ?? "public";
          return { ...cur, schema: def };
        });
      })
      .catch(() => {
        if (!cancelled) setSchemas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, side.connectionId, side.database, setSchemas, setSide]);

  useEffect(() => {
    if (!session || !side.database) {
      setTables([]);
      return;
    }
    const isPg = session.connection.driver === "postgresql";
    if (isPg && !side.schema) {
      setTables([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listTables(side.connectionId, side.database, isPg ? side.schema : null)
      .then((list) => {
        if (cancelled) return;
        setTables(baseTablesOnly(list));
      })
      .catch(() => {
        if (!cancelled) setTables([]);
      });
    return () => {
      cancelled = true;
    };
  }, [session, side.connectionId, side.database, side.schema, setTables]);
}

/**
 * 小表主键级单向数据对比与勾选同步视图（FR-261c）。
 * 仅对比已打开且同方言的表（≤ 1 万行、显式主键），单事务参数化回写目标表。
 */
export function DataDiffView({ initialLeft, initialRight }: DataDiffViewProps) {
  const openSessions = useSessionStore((s) => s.openSessions);
  const confirm = useConfirmStore((s) => s.confirm);

  const [left, setLeft] = useState<DataDiffSide>(() => ({
    ...emptySide,
    ...initialLeft,
  }));
  const [right, setRight] = useState<DataDiffSide>(() => ({
    ...emptySide,
    ...initialRight,
  }));
  const [leftDbs, setLeftDbs] = useState<DatabaseMeta[]>([]);
  const [rightDbs, setRightDbs] = useState<DatabaseMeta[]>([]);
  const [leftSchemas, setLeftSchemas] = useState<SchemaMeta[]>([]);
  const [rightSchemas, setRightSchemas] = useState<SchemaMeta[]>([]);
  const [leftTables, setLeftTables] = useState<TableMeta[]>([]);
  const [rightTables, setRightTables] = useState<TableMeta[]>([]);

  const [comparing, setComparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diff, setDiff] = useState<DataDiffResult | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [filterKind, setFilterKind] = useState<DataDiffKind | "all">("all");
  const [search, setSearch] = useState("");
  const compareGen = useRef(0);

  const leftSession = openSessions.find((s) => s.id === left.connectionId) ?? null;
  const rightSession = openSessions.find((s) => s.id === right.connectionId) ?? null;
  const destConn = useConnectionStore((s) =>
    s.connections.find((c) => c.id === right.connectionId),
  );
  const destReadOnly = isReadOnly(destConn);
  const crossDriver =
    Boolean(leftSession && rightSession) &&
    leftSession?.connection.driver !== rightSession?.connection.driver;

  useSideMetadata(left, leftSession, setLeft, setLeftDbs, setLeftSchemas, setLeftTables);
  useSideMetadata(right, rightSession, setRight, setRightDbs, setRightSchemas, setRightTables);

  const counts = useMemo(() => (diff ? summarizeDiffCounts(diff) : null), [diff]);
  const visibleRows = useMemo(
    () => (diff ? filterDiffRows(diff.rows, { kind: filterKind, search }) : []),
    [diff, filterKind, search],
  );

  const edits = useMemo(
    () => (diff ? buildTableEditsFromDiff(diff, selectedKeys) : []),
    [diff, selectedKeys],
  );

  const dmlPreview = useMemo(() => {
    if (!diff || !rightSession) return "";
    return buildDmlPreview(diff, selectedKeys, {
      driver: rightSession.connection.driver,
      database: right.database,
      schema: rightSession.connection.driver === "postgresql" ? right.schema || "public" : null,
      table: right.table,
    });
  }, [diff, right.database, right.schema, right.table, rightSession, selectedKeys]);

  const canCompare = Boolean(
    leftSession &&
      rightSession &&
      left.database &&
      right.database &&
      left.table &&
      right.table &&
      (leftSession.connection.driver !== "postgresql" || left.schema) &&
      (rightSession.connection.driver !== "postgresql" || right.schema),
  );

  async function runCompare() {
    if (!leftSession || !rightSession || !canCompare) {
      setError("请完整选择源表与目标表的已打开连接、库和表");
      return;
    }
    const token = ++compareGen.current;
    setComparing(true);
    setError(null);
    setNotice(null);
    try {
      const result = await dataDiffApi.compare({
        source: {
          id: left.connectionId,
          database: left.database,
          schema:
            leftSession.connection.driver === "postgresql"
              ? left.schema || "public"
              : null,
          table: left.table,
        },
        dest: {
          id: right.connectionId,
          database: right.database,
          schema:
            rightSession.connection.driver === "postgresql"
              ? right.schema || "public"
              : null,
          table: right.table,
        },
      });
      if (token !== compareGen.current) return;
      setDiff(result);
      setSelectedKeys(new Set());
      setFilterKind("all");
    } catch (e) {
      if (token !== compareGen.current) return;
      setDiff(null);
      setSelectedKeys(new Set());
      setError(translateDataDiffError(e));
    } finally {
      if (token === compareGen.current) setComparing(false);
    }
  }

  function toggleRow(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const row of visibleRows) next.add(row.key);
      return next;
    });
  }

  function clearSelection() {
    setSelectedKeys(new Set());
  }

  async function applySelected() {
    if (!diff || !rightSession || destReadOnly || edits.length === 0) return;
    const hasDelete = diff.rows.some(
      (row) => selectedKeys.has(row.key) && row.kind === "deleted",
    );
    const ok = await confirm({
      title: "单事务同步数据差异到目标表",
      message: `目标：${rightSession.connection.name} / ${right.database}.${right.table}\n将同步 ${edits.length} 行变更（单事务原子提交，任一失败自动回滚）。\n\n${dmlPreview}`,
      confirmText: "执行同步",
      danger: hasDelete,
    });
    if (!ok) return;

    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await dataDiffApi.apply({
        dest: {
          id: right.connectionId,
          database: right.database,
          schema:
            rightSession.connection.driver === "postgresql"
              ? right.schema || "public"
              : null,
          table: right.table,
        },
        pkColumns: diff.pkColumns,
        edits,
      });
      setNotice(`已在一个事务内成功同步 ${res.applied} 条变更`);
      await runCompare();
    } catch (e) {
      setError(translateDataDiffError(e));
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden text-xs">
      <div className="grid shrink-0 grid-cols-2 gap-3">
        <DataSidePicker
          label="源表（参考）"
          side={left}
          sessions={openSessions}
          databases={leftDbs}
          schemas={leftSchemas}
          tables={leftTables}
          onChange={(next) => {
            setLeft(next);
            setDiff(null);
            setSelectedKeys(new Set());
          }}
        />
        <DataSidePicker
          label="目标表（将被同步）"
          side={right}
          sessions={openSessions}
          databases={rightDbs}
          schemas={rightSchemas}
          tables={rightTables}
          onChange={(next) => {
            setRight(next);
            setDiff(null);
            setSelectedKeys(new Set());
          }}
        />
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!canCompare || comparing || crossDriver}
          onClick={() => void runCompare()}
        >
          {comparing ? "对比中…" : "开始数据对比"}
        </Button>
        <span className="text-neutral-400">
          仅支持含显式主键、行数 ≤ 10,000 行的同方言表
        </span>
        {counts && diff && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              新增 {counts.added}
            </span>
            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
              修改 {counts.modified}
            </span>
            <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700 dark:bg-red-950 dark:text-red-300">
              删除 {counts.deleted}
            </span>
            <span className="text-neutral-500">
              一致 {counts.unchanged} · 源 {diff.sourceTotal} / 目标 {diff.destTotal}
            </span>
          </div>
        )}
      </div>

      {crossDriver && (
        <p className="shrink-0 rounded border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          不能跨数据库类型对比表数据。
        </p>
      )}
      {destReadOnly && (
        <p className="shrink-0 rounded border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          目标连接已设为应用只读：可查看差异，禁止同步写回。
        </p>
      )}
      {error && <p className="shrink-0 text-red-600">{error}</p>}
      {notice && <p className="shrink-0 text-emerald-600 dark:text-emerald-400">{notice}</p>}

      {diff && (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {(["all", "added", "modified", "deleted"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setFilterKind(kind)}
                className={cn(
                  "rounded border px-2 py-0.5",
                  filterKind === kind
                    ? "border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200"
                    : "border-neutral-200 text-neutral-600 dark:border-neutral-800 dark:text-neutral-300",
                )}
              >
                {kind === "all"
                  ? "全部"
                  : kind === "added"
                    ? "新增"
                    : kind === "modified"
                      ? "修改"
                      : "删除"}
              </button>
            ))}
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="按主键值或列值筛选…"
              className="h-7 w-48 rounded border border-neutral-300 bg-white px-2 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={visibleRows.length === 0}
              onClick={selectAllVisible}
            >
              全选当前
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={selectedKeys.size === 0}
              onClick={clearSelection}
            >
              取消选择 ({selectedKeys.size})
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded border border-neutral-200 dark:border-neutral-800">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-neutral-100 dark:bg-neutral-900">
                <tr className="border-b border-neutral-200 dark:border-neutral-800">
                  <th className="w-8 px-2 py-1">选</th>
                  <th className="w-16 px-2 py-1">类型</th>
                  <th className="px-2 py-1">主键 ({diff.pkColumns.join(", ")})</th>
                  <th className="px-2 py-1">共享列差异详情</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <DiffTableRow
                    key={row.key}
                    row={row}
                    diff={diff}
                    checked={selectedKeys.has(row.key)}
                    onToggle={() => toggleRow(row.key)}
                  />
                ))}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-neutral-400">
                      {diff.rows.length === 0 ? "两侧数据完全一致" : "当前筛选下无差异行"}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="shrink-0 rounded border border-neutral-200 p-2 dark:border-neutral-800">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-medium">
                参数化 DML 预览（已选 {selectedKeys.size} 行 · 单事务执行）
              </span>
              <Button
                type="button"
                size="sm"
                disabled={destReadOnly || applying || edits.length === 0}
                onClick={() => void applySelected()}
              >
                {applying ? "同步中…" : "预览并同步到目标"}
              </Button>
            </div>
            <pre className="max-h-36 overflow-auto bg-neutral-50 p-2 font-mono text-[11px] dark:bg-neutral-950">
              {dmlPreview}
            </pre>
          </div>
        </>
      )}
    </div>
  );
}

function DataSidePicker({
  label,
  side,
  sessions,
  databases,
  schemas,
  tables,
  onChange,
}: {
  label: string;
  side: DataDiffSide;
  sessions: OpenSessionInfo[];
  databases: DatabaseMeta[];
  schemas: SchemaMeta[];
  tables: TableMeta[];
  onChange: (next: DataDiffSide) => void;
}) {
  const session = sessions.find((s) => s.id === side.connectionId);
  const pg = session?.connection.driver === "postgresql";

  return (
    <fieldset className="rounded border border-neutral-200 p-2 dark:border-neutral-800">
      <legend className="px-1 font-medium">{label}</legend>
      <div className="grid grid-cols-2 gap-1.5">
        <select
          value={side.connectionId}
          onChange={(e) =>
            onChange({
              connectionId: e.target.value,
              database: "",
              schema: "",
              table: "",
            })
          }
          className="h-7 rounded border border-neutral-300 bg-white px-1 dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">选择已打开连接</option>
          {sessions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.connection.name}（{item.connection.driver}）
            </option>
          ))}
        </select>
        <select
          value={side.database}
          onChange={(e) =>
            onChange({
              ...side,
              database: e.target.value,
              schema: "",
              table: "",
            })
          }
          className="h-7 rounded border border-neutral-300 bg-white px-1 dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">database</option>
          {databases.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </select>
        {pg && (
          <select
            value={side.schema}
            onChange={(e) => onChange({ ...side, schema: e.target.value, table: "" })}
            className="h-7 rounded border border-neutral-300 bg-white px-1 dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="">schema</option>
            {schemas.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <select
          value={side.table}
          onChange={(e) => onChange({ ...side, table: e.target.value })}
          className={cn(
            "h-7 rounded border border-neutral-300 bg-white px-1 font-mono dark:border-neutral-700 dark:bg-neutral-950",
            !pg && "col-span-2",
          )}
        >
          <option value="">选择表</option>
          {tables.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}

function renderCellValue(value: string | null) {
  if (value === null) {
    return <span className="italic text-neutral-400">NULL</span>;
  }
  if (value === "") {
    return <span className="italic text-neutral-400">""</span>;
  }
  return <span className="font-mono">{value}</span>;
}

function DiffTableRow({
  row,
  diff,
  checked,
  onToggle,
}: {
  row: DataDiffRow;
  diff: DataDiffResult;
  checked: boolean;
  onToggle: () => void;
}) {
  const badgeClass =
    row.kind === "added"
      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
      : row.kind === "modified"
        ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
        : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300";
  const badgeText =
    row.kind === "added" ? "+ 新增" : row.kind === "modified" ? "~ 修改" : "- 删除";

  const changedSet = new Set(row.changedColumns);

  return (
    <tr
      className={cn(
        "border-b border-neutral-100 align-top hover:bg-neutral-50 dark:border-neutral-900 dark:hover:bg-neutral-900/60",
        checked && "bg-blue-50/40 dark:bg-blue-950/20",
      )}
    >
      <td className="px-2 py-1.5">
        <input type="checkbox" checked={checked} onChange={onToggle} />
      </td>
      <td className="px-2 py-1.5">
        <span className={cn("inline-block rounded px-1.5 py-0.5 text-[11px]", badgeClass)}>
          {badgeText}
        </span>
      </td>
      <td className="px-2 py-1.5 font-mono">{row.pkValues.map((v) => v ?? "NULL").join(", ")}</td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {diff.sharedColumns.map((col, idx) => {
            const srcVal = row.sourceValues?.[idx] ?? null;
            const dstVal = row.destValues?.[idx] ?? null;
            if (row.kind === "modified" && !changedSet.has(idx)) {
              return null;
            }
            return (
              <span key={col} className="inline-flex items-center gap-1">
                <span className="text-neutral-500">{col}:</span>
                {row.kind === "added" && renderCellValue(srcVal)}
                {row.kind === "deleted" && renderCellValue(dstVal)}
                {row.kind === "modified" && (
                  <>
                    <span className="line-through opacity-60">{renderCellValue(dstVal)}</span>
                    <span>→</span>
                    <span className="font-medium text-amber-700 dark:text-amber-300">
                      {renderCellValue(srcVal)}
                    </span>
                  </>
                )}
              </span>
            );
          })}
        </div>
      </td>
    </tr>
  );
}
