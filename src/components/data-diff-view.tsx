"use client";

import { useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  CopyIcon,
  Loader2Icon,
  LockIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";

import { validateWriteTargetAfterConfirm } from "@/components/compare/compare-types";
import { DataDiffDmlDrawer } from "@/components/compare/data-diff-dml-drawer";
import {
  DataDiffTargetPicker,
  useDataDiffSideMetadata,
} from "@/components/compare/data-diff-picker";
import { DataDiffTable } from "@/components/compare/data-diff-table";
import { createOperationTarget } from "@/components/shared/operation-target";
import { Button } from "@/components/ui/button";
import {
  dataDiffApi,
  translateDataDiffError,
  type DataDiffKind,
  type DataDiffResult,
} from "@/lib/api/data-diff";
import { isReadOnly } from "@/lib/connection-meta";
import {
  buildDmlPreview,
  buildTableEditsFromDiff,
  filterDiffRows,
  summarizeDiffCounts,
} from "@/lib/data-diff";
import type {
  DatabaseMeta,
  SchemaMeta,
  StoredConnection,
  TableMeta,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";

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
  /** 可选：在超行数 / 无主键边界时提供非自动降级的「表数据拷贝」跳转入口 */
  onSwitchToCopy?: (left: DataDiffSide, right: DataDiffSide) => void;
}

const emptySide: DataDiffSide = {
  connectionId: "",
  database: "",
  schema: "",
  table: "",
};

/** 已完成对比对应的冻结目标快照，确保 DML 预览与同步回写与当前 diff 100% 绑定（P0-02） */
interface ComparedSnapshot {
  left: DataDiffSide;
  right: DataDiffSide;
  rightConnection: StoredConnection;
  rightSessionId: string;
  gen: number;
}

/**
 * 小表主键级单向数据对比与勾选同步视图（FR-261c / P0-02 / Apple HIG §5.3）：
 * - 任意连接/库/Schema/表变更或一键互换都会立刻递增请求代次作废在途请求；
 * - 合并统计与筛选胶囊，表头提供三态复选框并透明告知隐藏已选行与删除条数；
 * - 遇到超 1 万行、主键缺失/不一致或二进制列边界时提供显式「前往表数据拷贝」引导（绝不自动降级）。
 */
export function DataDiffView({
  initialLeft,
  initialRight,
  onSwitchToCopy,
}: DataDiffViewProps) {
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
  const [suggestCopyGuide, setSuggestCopyGuide] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [diff, setDiff] = useState<DataDiffResult | null>(null);
  const [snapshot, setSnapshot] = useState<ComparedSnapshot | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [filterKind, setFilterKind] = useState<DataDiffKind | "all">("all");
  const [search, setSearch] = useState("");

  const compareGen = useRef(0);

  const leftSession = openSessions.find((s) => s.id === left.connectionId) ?? null;
  const rightSession = openSessions.find((s) => s.id === right.connectionId) ?? null;
  const storedDestConn = useConnectionStore((s) =>
    s.connections.find((c) => c.id === right.connectionId),
  );
  const activeDestConn = storedDestConn ?? rightSession?.connection ?? null;
  const destReadOnly = isReadOnly(activeDestConn);
  const crossDriver =
    Boolean(leftSession && rightSession) &&
    leftSession?.connection.driver !== rightSession?.connection.driver;

  const sameTable = useMemo(() => {
    if (!left.connectionId || !left.database || !left.table) return false;
    const leftSchema =
      leftSession?.connection.driver === "postgresql" ? left.schema || "public" : "";
    const rightSchema =
      rightSession?.connection.driver === "postgresql" ? right.schema || "public" : "";
    return (
      left.connectionId === right.connectionId &&
      left.database === right.database &&
      leftSchema === rightSchema &&
      left.table === right.table
    );
  }, [left, leftSession, right, rightSession]);

  useDataDiffSideMetadata(
    left,
    leftSession,
    setLeft,
    setLeftDbs,
    setLeftSchemas,
    setLeftTables,
  );
  useDataDiffSideMetadata(
    right,
    rightSession,
    setRight,
    setRightDbs,
    setRightSchemas,
    setRightTables,
  );

  /** P0-02：任意目标变化立即递增代次作废在途请求并清空旧差异与选择集 */
  function invalidateComparison() {
    compareGen.current += 1;
    setComparing(false);
    setDiff(null);
    setSnapshot(null);
    setSelectedKeys(new Set());
    setError(null);
    setSuggestCopyGuide(false);
    setNotice(null);
  }

  function updateLeft(next: DataDiffSide) {
    invalidateComparison();
    setLeft(next);
  }

  function updateRight(next: DataDiffSide) {
    invalidateComparison();
    setRight(next);
  }

  function swapSides() {
    if (comparing || applying) return;
    invalidateComparison();
    setLeft(right);
    setRight(left);
  }

  const counts = useMemo(() => (diff ? summarizeDiffCounts(diff) : null), [diff]);
  const visibleRows = useMemo(
    () => (diff ? filterDiffRows(diff.rows, { kind: filterKind, search }) : []),
    [diff, filterKind, search],
  );
  const visibleSelectedCount = useMemo(
    () => visibleRows.filter((row) => selectedKeys.has(row.key)).length,
    [selectedKeys, visibleRows],
  );
  const hiddenSelectedCount = selectedKeys.size - visibleSelectedCount;
  const selectedDeleteCount = useMemo(
    () =>
      diff
        ? diff.rows.filter((row) => selectedKeys.has(row.key) && row.kind === "deleted")
            .length
        : 0,
    [diff, selectedKeys],
  );

  const edits = useMemo(
    () => (diff ? buildTableEditsFromDiff(diff, selectedKeys) : []),
    [diff, selectedKeys],
  );

  const dmlPreview = useMemo(() => {
    if (!diff || !snapshot) return "";
    const conn = snapshot.rightConnection;
    return buildDmlPreview(diff, selectedKeys, {
      driver: conn.driver,
      database: snapshot.right.database,
      schema: conn.driver === "postgresql" ? snapshot.right.schema || "public" : null,
      table: snapshot.right.table,
    });
  }, [diff, selectedKeys, snapshot]);

  const locked = comparing || applying;
  const canCompare = Boolean(
    leftSession &&
      rightSession &&
      left.database &&
      right.database &&
      left.table &&
      right.table &&
      !sameTable &&
      !crossDriver &&
      (leftSession.connection.driver !== "postgresql" || left.schema) &&
      (rightSession.connection.driver !== "postgresql" || right.schema),
  );

  async function runCompare(afterSuccessNotice?: string) {
    if (!leftSession || !rightSession || !canCompare) {
      setError(
        sameTable
          ? "源表与目标表不能为同一张表"
          : "请完整选择源表与目标表的已打开连接、库和表",
      );
      return;
    }
    const token = ++compareGen.current;
    const frozenLeft = { ...left };
    const frozenRight = { ...right };
    const frozenRightConn = rightSession.connection;
    const frozenRightSessionId = rightSession.sessionId;

    setComparing(true);
    setError(null);
    setSuggestCopyGuide(false);
    setNotice(null);
    try {
      const result = await dataDiffApi.compare({
        source: {
          id: frozenLeft.connectionId,
          database: frozenLeft.database,
          schema:
            leftSession.connection.driver === "postgresql"
              ? frozenLeft.schema || "public"
              : null,
          table: frozenLeft.table,
        },
        dest: {
          id: frozenRight.connectionId,
          database: frozenRight.database,
          schema:
            frozenRightConn.driver === "postgresql"
              ? frozenRight.schema || "public"
              : null,
          table: frozenRight.table,
        },
      });
      if (token !== compareGen.current) return;
      setDiff(result);
      setSnapshot({
        left: frozenLeft,
        right: frozenRight,
        rightConnection: frozenRightConn,
        rightSessionId: frozenRightSessionId,
        gen: token,
      });
      setSelectedKeys(new Set());
      setFilterKind("all");
      if (afterSuccessNotice) setNotice(afterSuccessNotice);
    } catch (e) {
      if (token !== compareGen.current) return;
      setDiff(null);
      setSnapshot(null);
      setSelectedKeys(new Set());
      const translated = translateDataDiffError(e);
      setError(translated);
      if (afterSuccessNotice) {
        setNotice(`${afterSuccessNotice}（自动重新对比失败，请稍后手动重新对比）`);
      }
      if (
        translated.includes("1 万行") ||
        translated.includes("主键") ||
        translated.includes("二进制")
      ) {
        setSuggestCopyGuide(true);
      }
    } finally {
      if (token === compareGen.current) setComparing(false);
    }
  }

  function cancelCompare() {
    compareGen.current += 1;
    setComparing(false);
    setNotice("已取消前端等待（不会中断数据库服务端查询）");
  }

  function toggleRow(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const allSelected =
        visibleRows.length > 0 && visibleRows.every((row) => prev.has(row.key));
      if (allSelected) {
        for (const row of visibleRows) next.delete(row.key);
      } else {
        for (const row of visibleRows) next.add(row.key);
      }
      return next;
    });
  }

  const targetSessionOpen = Boolean(
    snapshot &&
      openSessions.some(
        (s) =>
          s.id === snapshot.right.connectionId &&
          s.sessionId === snapshot.rightSessionId,
      ),
  );

  async function applySelected() {
    if (
      !diff ||
      !snapshot ||
      !targetSessionOpen ||
      destReadOnly ||
      comparing ||
      applying ||
      edits.length === 0
    ) {
      return;
    }
    const destConn = snapshot.rightConnection;
    const destSchema =
      destConn.driver === "postgresql" ? snapshot.right.schema || "public" : null;
    const targetIdentity = createOperationTarget(destConn, {
      database: snapshot.right.database,
      schema: destSchema,
      table: snapshot.right.table,
    });

    const hiddenTip =
      hiddenSelectedCount > 0
        ? `（其中 ${hiddenSelectedCount} 行正被当前筛选隐藏）`
        : "";
    const deleteTip =
      selectedDeleteCount > 0 ? `，包含 ${selectedDeleteCount} 条删除操作` : "";

    const ok = await confirm({
      title: "单事务同步数据差异到目标表",
      message: `将按完整选择集同步 ${edits.length} 行变更${hiddenTip}${deleteTip}。\n单事务原子提交，任一语句失败自动整体回滚。`,
      sql: dmlPreview,
      target: targetIdentity,
      confirmText: `同步 ${edits.length} 行`,
      danger: selectedDeleteCount > 0,
    });
    if (!ok) return;

    // P0-02：确认返回后重读最新会话、sessionId、只读态与对比代次
    const abortReason = validateWriteTargetAfterConfirm({
      targetConnectionId: snapshot.right.connectionId,
      expectedSessionId: snapshot.rightSessionId,
      expectedGen: snapshot.gen,
      currentGen: compareGen.current,
      openSessions: useSessionStore.getState().openSessions,
      storedConnections: useConnectionStore.getState().connections,
    });
    if (abortReason) {
      setError(abortReason);
      return;
    }

    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await dataDiffApi.apply({
        dest: {
          id: snapshot.right.connectionId,
          database: snapshot.right.database,
          schema: destSchema,
          table: snapshot.right.table,
        },
        pkColumns: diff.pkColumns,
        edits,
      });
      // 同步成功后立刻失效并清空旧快照与勾选集，防止后续刷新被取消或失败导致重复提交
      const successMsg = `已在一个事务内成功同步 ${res.applied} 条变更`;
      setDiff(null);
      setSnapshot(null);
      setSelectedKeys(new Set());
      setNotice(successMsg);
      await runCompare(successMsg);
    } catch (e) {
      setError(translateDataDiffError(e));
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden text-xs">
      <DataDiffTargetPicker
        left={left}
        right={right}
        leftSession={leftSession}
        rightSession={rightSession}
        sessions={openSessions}
        leftDbs={leftDbs}
        rightDbs={rightDbs}
        leftSchemas={leftSchemas}
        rightSchemas={rightSchemas}
        leftTables={leftTables}
        rightTables={rightTables}
        disabled={locked}
        onChangeLeft={updateLeft}
        onChangeRight={updateRight}
        onSwap={swapSides}
      />

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={!canCompare || locked}
          onClick={() => void runCompare()}
        >
          {comparing ? (
            <>
              <Loader2Icon className="size-3.5 animate-spin" />
              对比中…
            </>
          ) : (
            <>
              <PlayIcon className="size-3.5" strokeWidth={1.75} />
              开始数据对比
            </>
          )}
        </Button>
        {comparing && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={cancelCompare}
          >
            <SquareIcon className="size-3" strokeWidth={2} />
            取消
          </Button>
        )}
        <span className="text-[11px] text-muted-foreground">
          仅支持含显式主键、单侧 ≤ 10,000 行的同方言基表
        </span>
      </div>

      {sameTable && (
        <div className="flex shrink-0 items-center gap-2 rounded-xl border border-destructive/30 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
          <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
          源表与目标表相同，请选择两张不同的表进行对比。
        </div>
      )}
      {crossDriver && (
        <div className="flex shrink-0 items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
          <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
          不能跨数据库类型对比表数据。
        </div>
      )}
      {destReadOnly && (
        <div className="flex shrink-0 items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
          <LockIcon className="size-4 shrink-0" strokeWidth={1.75} />
          目标连接已设为应用只读：可查看差异，禁止同步写回。
        </div>
      )}
      {error && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
          <span className="flex items-center gap-1.5">
            <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
            {error}
          </span>
          {suggestCopyGuide && onSwitchToCopy && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onSwitchToCopy(left, right)}
            >
              <CopyIcon className="size-3" strokeWidth={1.75} />
              前往表数据拷贝
            </Button>
          )}
        </div>
      )}
      {notice && (
        <p className="shrink-0 rounded-xl bg-success-subtle px-3 py-1.5 text-xs text-success-foreground">
          {notice}
        </p>
      )}

      {diff && counts && (
        <>
          <DataDiffTable
            diff={diff}
            counts={counts}
            visibleRows={visibleRows}
            selectedKeys={selectedKeys}
            visibleSelectedCount={visibleSelectedCount}
            filterKind={filterKind}
            search={search}
            onFilterKindChange={setFilterKind}
            onSearchChange={setSearch}
            onClearSelection={() => setSelectedKeys(new Set())}
            onToggleAllVisible={toggleAllVisible}
            onToggleRow={toggleRow}
          />
          <DataDiffDmlDrawer
            selectedCount={selectedKeys.size}
            hiddenSelectedCount={hiddenSelectedCount}
            selectedDeleteCount={selectedDeleteCount}
            editsCount={edits.length}
            dmlPreview={dmlPreview}
            destReadOnly={destReadOnly || !targetSessionOpen}
            applying={comparing || applying}
            onApply={() => void applySelected()}
          />
        </>
      )}
    </div>
  );
}
