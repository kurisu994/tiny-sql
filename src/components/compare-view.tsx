"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  Columns3Icon,
  CopyIcon,
  DownloadIcon,
  InfoIcon,
  Loader2Icon,
  PlayIcon,
  Rows3Icon,
  SquareIcon,
} from "lucide-react";

import { CompareQuickOpenBar } from "@/components/compare/compare-quick-open-bar";
import { CompareTargetPicker } from "@/components/compare/compare-target-picker";
import {
  EMPTY_SIDE_PICK,
  isSameSchemaScope,
  useSideDatabases,
  useSideSchemas,
  type CompareMode,
  type SidePick,
} from "@/components/compare/compare-types";
import { SchemaDiffView } from "@/components/compare/schema-diff-view";
import { SchemaSyncPreview } from "@/components/compare/schema-sync-preview";
import { TableCopyPanel } from "@/components/compare/table-copy-panel";
import { DataDiffView, type DataDiffSide } from "@/components/data-diff-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  diffSchemas,
  formatDiffReport,
  tableCounts,
  type SchemaDiffResult,
} from "@/lib/schema-diff";
import { loadSchemaSnapshot } from "@/lib/schema-snapshot";
import type { SyncDirection } from "@/lib/schema-sync";
import {
  sqlFileApi,
  translateError,
  type DatabaseMeta,
  type SchemaMeta,
} from "@/lib/tauri-api";
import { useConnectionStore } from "@/stores/connection-store";
import { useSessionStore } from "@/stores/session-store";

/**
 * 双连接三模式对比工作台（FR-220 / FR-261 / FR-266 / Apple HIG §5.2）：
 * - 顶层 Apple 分段切换：结构对比 | 数据对比 | 表数据拷贝；
 * - 仅操作已打开连接，绝不隐式 connection_open；
 * - 任意目标切换或一键 A ⇄ B 互换均递增请求代次并作废旧快照/旧预览（P0-02）。
 */
export function CompareView() {
  const openSessions = useSessionStore((s) => s.openSessions);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const connections = useConnectionStore((s) => s.connections);

  const [compareMode, setCompareMode] = useState<CompareMode>("schema");
  const [left, setLeft] = useState<SidePick>(EMPTY_SIDE_PICK);
  const [right, setRight] = useState<SidePick>(EMPTY_SIDE_PICK);
  const [leftDbs, setLeftDbs] = useState<DatabaseMeta[]>([]);
  const [rightDbs, setRightDbs] = useState<DatabaseMeta[]>([]);
  const [leftSchemas, setLeftSchemas] = useState<SchemaMeta[]>([]);
  const [rightSchemas, setRightSchemas] = useState<SchemaMeta[]>([]);

  const [loading, setLoading] = useState(false);
  const [syncExecuting, setSyncExecuting] = useState(false);
  const [copyRunning, setCopyRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diff, setDiff] = useState<SchemaDiffResult | null>(null);
  const [diffMeta, setDiffMeta] = useState<{
    leftSessionId: string;
    rightSessionId: string;
    gen: number;
  } | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [direction, setDirection] = useState<SyncDirection>("toRight");
  const [copyTableSeed, setCopyTableSeed] = useState<{
    key: number;
    source: string;
    dest: string;
  }>({ key: 0, source: "", dest: "" });

  const compareGen = useRef(0);

  const leftSession = openSessions.find((item) => item.id === left.connectionId) ?? null;
  const rightSession = openSessions.find((item) => item.id === right.connectionId) ?? null;
  const leftIsPg = leftSession?.connection.driver === "postgresql";
  const rightIsPg = rightSession?.connection.driver === "postgresql";

  const leftConnection = useMemo(
    () =>
      connections.find((c) => c.id === left.connectionId) ??
      leftSession?.connection ??
      null,
    [connections, left.connectionId, leftSession],
  );
  const rightConnection = useMemo(
    () =>
      connections.find((c) => c.id === right.connectionId) ??
      rightSession?.connection ??
      null,
    [connections, right.connectionId, rightSession],
  );

  /** P0-02：目标/方向上下文或自动选中库/Schema 变动时立刻作废在途对比与旧结果 */
  const invalidateSchemaCompare = useCallback(() => {
    compareGen.current += 1;
    setLoading(false);
    setDiff(null);
    setDiffMeta(null);
    setSelectedTable(null);
    setError(null);
    setNotice(null);
  }, []);

  const handleAutoPickLeftDb = useCallback(
    (connectionId: string, database: string) => {
      invalidateSchemaCompare();
      setLeft((cur) =>
        cur.connectionId === connectionId && !cur.database
          ? { ...cur, database }
          : cur,
      );
    },
    [invalidateSchemaCompare],
  );

  const handleAutoPickRightDb = useCallback(
    (connectionId: string, database: string) => {
      invalidateSchemaCompare();
      setRight((cur) =>
        cur.connectionId === connectionId && !cur.database
          ? { ...cur, database }
          : cur,
      );
    },
    [invalidateSchemaCompare],
  );

  const handleAutoPickLeftSchema = useCallback(
    (connectionId: string, database: string, schema: string) => {
      invalidateSchemaCompare();
      setLeft((cur) =>
        cur.connectionId === connectionId &&
        cur.database === database &&
        !cur.schema
          ? { ...cur, schema }
          : cur,
      );
    },
    [invalidateSchemaCompare],
  );

  const handleAutoPickRightSchema = useCallback(
    (connectionId: string, database: string, schema: string) => {
      invalidateSchemaCompare();
      setRight((cur) =>
        cur.connectionId === connectionId &&
        cur.database === database &&
        !cur.schema
          ? { ...cur, schema }
          : cur,
      );
    },
    [invalidateSchemaCompare],
  );

  useSideDatabases(left, setLeftDbs, handleAutoPickLeftDb);
  useSideDatabases(right, setRightDbs, handleAutoPickRightDb);
  const { loading: leftSchemasLoading } = useSideSchemas(
    left,
    leftIsPg,
    setLeftSchemas,
    handleAutoPickLeftSchema,
  );
  const { loading: rightSchemasLoading } = useSideSchemas(
    right,
    rightIsPg,
    setRightSchemas,
    handleAutoPickRightSchema,
  );

  const pgSchemasLoading = leftSchemasLoading || rightSchemasLoading;
  const pgSchemasReady =
    (!leftIsPg || (!leftSchemasLoading && Boolean(left.schema))) &&
    (!rightIsPg || (!rightSchemasLoading && Boolean(right.schema)));

  const sameSchemaScope = useMemo(
    () => isSameSchemaScope(left, right, leftIsPg, rightIsPg),
    [left, leftIsPg, right, rightIsPg],
  );

  const handleChangeLeft = useCallback(
    (next: SidePick) => {
      invalidateSchemaCompare();
      setLeft(next);
    },
    [invalidateSchemaCompare],
  );

  const handleChangeRight = useCallback(
    (next: SidePick) => {
      invalidateSchemaCompare();
      setRight(next);
    },
    [invalidateSchemaCompare],
  );

  const handleSwapSides = useCallback(() => {
    if (loading || syncExecuting || copyRunning) return;
    invalidateSchemaCompare();
    setLeft(right);
    setRight(left);
  }, [copyRunning, invalidateSchemaCompare, left, loading, right, syncExecuting]);

  const handleSwitchToCopyFromDataDiff = useCallback(
    (dataLeft: DataDiffSide, dataRight: DataDiffSide) => {
      invalidateSchemaCompare();
      setLeft({
        connectionId: dataLeft.connectionId,
        database: dataLeft.database,
        schema: dataLeft.schema,
      });
      setRight({
        connectionId: dataRight.connectionId,
        database: dataRight.database,
        schema: dataRight.schema,
      });
      setCopyTableSeed((prev) => ({
        key: prev.key + 1,
        source: dataLeft.table,
        dest: dataRight.table,
      }));
      setCompareMode("copy");
    },
    [invalidateSchemaCompare],
  );

  async function runCompare() {
    if (!leftSession || !rightSession || !left.database || !right.database) {
      setError("请选择两条已打开连接及其 database");
      return;
    }
    if (!pgSchemasReady) {
      setError("正在等待 PostgreSQL Schema 加载完成，请稍候再试");
      return;
    }
    if (sameSchemaScope) {
      setError("左侧与右侧指向同一连接下的同一库/Schema，请选择不同的对比目标");
      return;
    }
    const token = ++compareGen.current;
    const capturedLeftSessionId = leftSession.sessionId;
    const capturedRightSessionId = rightSession.sessionId;
    setLoading(true);
    setError(null);
    setNotice(null);
    setDiff(null);
    setDiffMeta(null);
    setSelectedTable(null);
    try {
      const [leftSnap, rightSnap] = await Promise.all([
        loadSchemaSnapshot({
          connectionId: leftSession.id,
          connectionName: leftSession.connection.name,
          driver: leftSession.connection.driver,
          database: left.database,
          schema: leftIsPg ? left.schema : null,
        }).catch((e) => {
          throw new Error(`左侧：${translateError(e)}`);
        }),
        loadSchemaSnapshot({
          connectionId: rightSession.id,
          connectionName: rightSession.connection.name,
          driver: rightSession.connection.driver,
          database: right.database,
          schema: rightIsPg ? right.schema : null,
        }).catch((e) => {
          throw new Error(`右侧：${translateError(e)}`);
        }),
      ]);
      if (token !== compareGen.current) return;
      const result = diffSchemas(leftSnap, rightSnap);
      setDiff(result);
      setDiffMeta({
        leftSessionId: capturedLeftSessionId,
        rightSessionId: capturedRightSessionId,
        gen: token,
      });
      const firstChanged = result.tables.find((t) => t.status !== "equal") ?? result.tables[0];
      if (firstChanged) setSelectedTable(firstChanged.name);
    } catch (e) {
      if (token !== compareGen.current) return;
      setError(e instanceof Error ? e.message : translateError(e));
    } finally {
      if (token === compareGen.current) setLoading(false);
    }
  }

  function cancelCompare() {
    compareGen.current += 1;
    setLoading(false);
    setNotice("已取消前端等待（不会中断数据库服务端查询）");
  }

  async function exportReport() {
    if (!diff) return;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: "导出对比报告",
      defaultPath: "schema-diff.md",
      filters: [{ name: "Markdown", extensions: ["md", "txt"] }],
    });
    if (typeof path !== "string") return;
    await sqlFileApi.write(path, formatDiffReport(diff));
  }

  const counts = diff ? tableCounts(diff) : null;
  const pickersLocked = loading || syncExecuting || copyRunning;

  // 兼容方言且尚未打开的已保存连接（仅供显式「快捷打开连接」按钮触发，严禁在 <select> 隐式打开）
  const quickOpenCandidates = useMemo(() => {
    const openIds = new Set(openSessions.map((item) => item.id));
    const preferredDriver =
      leftSession?.connection.driver ??
      rightSession?.connection.driver ??
      activeConnection?.driver ??
      openSessions[0]?.connection.driver ??
      null;
    return connections.filter((conn) => {
      if (openIds.has(conn.id)) return false;
      if (preferredDriver && conn.driver !== preferredDriver) return false;
      return true;
    });
  }, [activeConnection?.driver, connections, leftSession?.connection.driver, openSessions, rightSession?.connection.driver]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-background p-3.5 text-xs">
      {/* 顶栏：三模式 Apple Segmented Control */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <Tabs
          value={compareMode}
          onValueChange={(value) => {
            if (pickersLocked) return;
            setCompareMode(value as CompareMode);
          }}
          className="gap-0"
        >
          <TabsList variant="segmented">
            <TabsTrigger value="schema" disabled={pickersLocked}>
              <Columns3Icon className="size-3.5" strokeWidth={1.75} />
              结构对比
            </TabsTrigger>
            <TabsTrigger value="data" disabled={pickersLocked}>
              <Rows3Icon className="size-3.5" strokeWidth={1.75} />
              数据对比
            </TabsTrigger>
            <TabsTrigger value="copy" disabled={pickersLocked}>
              <CopyIcon className="size-3.5" strokeWidth={1.75} />
              表数据拷贝
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {compareMode === "schema" && diff && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
            <span>
              快照 {diff.left.capturedAt} / {diff.right.capturedAt}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void exportReport()}
            >
              <DownloadIcon className="size-3.5" strokeWidth={1.75} />
              导出报告
            </Button>
          </div>
        )}
      </div>

      {openSessions.length < 2 && (
        <div className="flex shrink-0 items-center gap-2 rounded-xl border border-info/25 bg-info-subtle px-3 py-2 text-xs text-info-foreground">
          <InfoIcon className="size-4 shrink-0" strokeWidth={1.75} />
          <span>
            在左侧列表双击可同时保持多条连接打开（切换焦点不会断开旧连接）；单条连接也可跨库对比。
          </span>
        </div>
      )}

      {compareMode === "data" ? (
        <DataDiffView
          initialLeft={left}
          initialRight={right}
          onSwitchToCopy={handleSwitchToCopyFromDataDiff}
        />
      ) : (
        <>
          <CompareTargetPicker
            leftLabel={compareMode === "copy" ? "源连接（读取）" : "左侧（参考）"}
            rightLabel={compareMode === "copy" ? "目标连接（写入）" : "右侧（对照）"}
            left={left}
            right={right}
            sessions={openSessions}
            leftDbs={leftDbs}
            rightDbs={rightDbs}
            leftSchemas={leftSchemas}
            rightSchemas={rightSchemas}
            writeTargetSide={
              compareMode === "copy"
                ? "right"
                : direction === "toLeft"
                  ? "left"
                  : "right"
            }
            disabled={pickersLocked}
            onChangeLeft={handleChangeLeft}
            onChangeRight={handleChangeRight}
            onSwap={handleSwapSides}
          />

          <CompareQuickOpenBar
            candidates={quickOpenCandidates}
            disabled={pickersLocked}
            onOpened={(conn) => {
              setError(null);
              setNotice(`已打开连接「${conn.name}」，可在上方选择器中直接选用。`);
            }}
            onError={setError}
          />

          {compareMode === "copy" ? (
            <TableCopyPanel
              key={copyTableSeed.key}
              left={left}
              right={right}
              leftSession={leftSession}
              rightSession={rightSession}
              initialSourceTable={copyTableSeed.source}
              initialDestTable={copyTableSeed.dest}
              onRunningChange={setCopyRunning}
            />
          ) : (
            <>
              {/* 结构对比动作栏 */}
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    loading ||
                    syncExecuting ||
                    !leftSession ||
                    !rightSession ||
                    !left.database ||
                    !right.database ||
                    !pgSchemasReady ||
                    sameSchemaScope
                  }
                  onClick={() => void runCompare()}
                >
                  {loading ? (
                    <>
                      <Loader2Icon className="size-3.5 animate-spin" />
                      对比中…
                    </>
                  ) : (
                    <>
                      <PlayIcon className="size-3.5" strokeWidth={1.75} />
                      开始对比
                    </>
                  )}
                </Button>

                {pgSchemasLoading && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Loader2Icon className="size-3 animate-spin" />
                    正在加载 Schema…
                  </span>
                )}

                {loading && (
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

                {counts && (
                  <div className="ml-auto flex flex-wrap items-center gap-1.5 tabular-nums">
                    <Badge variant="info" size="xs">
                      仅左 {counts.leftOnly}
                    </Badge>
                    <Badge variant="success" size="xs">
                      仅右 {counts.rightOnly}
                    </Badge>
                    <Badge variant="warning" size="xs">
                      变更 {counts.changed}
                    </Badge>
                    <Badge variant="muted" size="xs">
                      一致 {counts.equal}
                    </Badge>
                  </div>
                )}
              </div>

              {sameSchemaScope && (
                <div className="flex shrink-0 items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
                  <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
                  两侧指向同一连接下的同一库/Schema，请选择不同的库或连接。
                </div>
              )}
              {diff?.crossDriver && (
                <div className="flex shrink-0 items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground">
                  <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
                  方言不同，仅供人工阅读，不能一键生成或执行同步脚本。
                </div>
              )}
              {error && (
                <p className="shrink-0 rounded-xl bg-danger-subtle px-3 py-2 text-xs text-danger-foreground">
                  {error}
                </p>
              )}
              {notice && (
                <p className="shrink-0 rounded-xl bg-muted px-3 py-1.5 text-xs text-muted-foreground">
                  {notice}
                </p>
              )}

              {diff && diffMeta ? (
                <>
                  <SchemaDiffView
                    diff={diff}
                    selectedTable={selectedTable}
                    onSelectTable={setSelectedTable}
                  />
                  <SchemaSyncPreview
                    diff={diff}
                    direction={direction}
                    leftConnection={leftConnection}
                    rightConnection={rightConnection}
                    expectedTargetSessionId={
                      direction === "toRight"
                        ? diffMeta.rightSessionId
                        : diffMeta.leftSessionId
                    }
                    expectedGen={diffMeta.gen}
                    getCurrentGen={() => compareGen.current}
                    targetSessionOpen={Boolean(
                      direction === "toRight"
                        ? rightSession &&
                            rightSession.sessionId === diffMeta.rightSessionId
                        : leftSession &&
                            leftSession.sessionId === diffMeta.leftSessionId,
                    )}
                    executing={syncExecuting}
                    onDirectionChange={setDirection}
                    onExecutingChange={setSyncExecuting}
                    onError={setError}
                    onSuccessAfterExecute={runCompare}
                  />
                </>
              ) : (
                !loading && (
                  <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-border bg-card/60 p-8 text-center">
                    <div className="flex max-w-sm flex-col items-center gap-2">
                      <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                        <Columns3Icon className="size-5" strokeWidth={1.75} />
                      </div>
                      <p className="text-sm font-medium text-foreground">
                        双连接结构对比
                      </p>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        选择左右两侧已打开连接与库后点击「开始对比」，即可按表检视列、索引与约束差异并审阅同步 DDL。
                      </p>
                    </div>
                  </div>
                )
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
