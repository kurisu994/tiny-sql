"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from "lucide-react";

import {
  resolveTopologyNodeIcon,
  TOPOLOGY_DOT_CLASS,
  TOPOLOGY_LINE_CLASS,
  TOPOLOGY_STATUS_LABEL,
  TopologyCanvas,
  TopologyRttLabel,
  TopologySegment,
  type TopologyNode,
  type TopologyNodeStatus,
} from "@/components/workbench/topology-canvas";
import {
  driverLabel,
  isFileBasedDriver,
  translateError,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { TopologyHopStatus, TopologyRttMetric } from "@/stores/session-store";
import {
  TOPOLOGY_MODE_CHOICES,
  TOPOLOGY_MODE_LABELS,
  useSettingsStore,
  type TopologyMode,
} from "@/stores/settings-store";

const MODE_SHORT_LABEL: Record<TopologyMode, string> = {
  auto: "自动",
  expanded: "展开",
  compact: "紧凑",
};

const IDLE_RTT: TopologyRttMetric = { rttState: "idle", rttMs: null };

export interface TopologyGraphProps {
  connection: StoredConnection;
  sessionStatus: "idle" | "connecting" | "connected" | "error";
  hopStatuses: Record<number, TopologyHopStatus>;
  databaseRtt?: TopologyRttMetric;
  /**
   * 允许在 `topologyMode === "auto"` 且链路健康时自动收起为 34px 紧凑脉冲条。
   * 工作台主视图传 true；独立挂载默认 false，保持展开画布默认单测契约。
   */
  collapsible?: boolean;
}

/**
 * 三模式 SSH 多跳拓扑可观测条（Apple HIG §3.2.2）：
 * - 连接 `settings-store.topologyMode`（自动紧凑 / 始终展开 / 手动紧凑）；
 * - 严禁鼠标悬停自动展开画布，避免下方编辑器和结果表跳动；
 * - 展开态委托 `TopologyCanvas` 提供平移/缩放交互与中文错误归因。
 */
export function TopologyGraph({
  connection,
  sessionStatus,
  hopStatuses,
  databaseRtt = IDLE_RTT,
  collapsible = false,
}: TopologyGraphProps) {
  const topologyMode = useSettingsStore((s) => s.topologyMode);
  const updateSettings = useSettingsStore((s) => s.update);

  const nodes = useMemo(
    () => buildTopologyNodes(connection, sessionStatus, hopStatuses, databaseRtt),
    [connection, sessionStatus, hopStatuses, databaseRtt],
  );

  const hasFault = useMemo(
    () =>
      sessionStatus === "error" ||
      nodes.some((n) => n.status === "failed" || n.status === "lost"),
    [nodes, sessionStatus],
  );
  const needsAttention = sessionStatus === "connecting" || hasFault;

  const [autoOverride, setAutoOverride] = useState<"compact" | "expanded" | null>(
    null,
  );
  const prevFaultRef = useRef(hasFault);

  useEffect(() => {
    setAutoOverride(null);
  }, [connection.id, topologyMode]);

  useEffect(() => {
    if (!prevFaultRef.current && hasFault && topologyMode === "auto") {
      setAutoOverride(null);
    }
    prevFaultRef.current = hasFault;
  }, [hasFault, topologyMode]);

  const isCompact =
    topologyMode === "compact"
      ? true
      : topologyMode === "expanded"
        ? false
        : autoOverride !== null
          ? autoOverride === "compact"
          : collapsible && !needsAttention;

  const faultNodes = useMemo(
    () =>
      nodes.filter(
        (n) => (n.status === "failed" || n.status === "lost") && n.reason,
      ),
    [nodes],
  );

  const isFileBased = isFileBasedDriver(connection.driver);

  function handleSelectMode(nextMode: TopologyMode) {
    setAutoOverride(null);
    updateSettings({ topologyMode: nextMode });
  }

  function handleQuickToggle() {
    if (topologyMode === "auto") {
      setAutoOverride(isCompact ? "expanded" : "compact");
    } else {
      updateSettings({ topologyMode: isCompact ? "expanded" : "compact" });
    }
  }

  if (isCompact) {
    return (
      <div
        data-testid="topology-compact-strip"
        className="flex h-[34px] shrink-0 items-center gap-2 border-b border-border bg-sidebar/80 px-3 text-xs"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5">
          {nodes.map((node, index) => (
            <CompactSegment
              key={node.id}
              node={node}
              nextNode={nodes[index + 1] ?? null}
              isLast={index === nodes.length - 1}
              isFileBased={isFileBased}
            />
          ))}
        </div>
        <TopologyModeControls
          mode={topologyMode}
          isCompact={true}
          onSelectMode={handleSelectMode}
          onQuickToggle={handleQuickToggle}
        />
      </div>
    );
  }

  return (
    <div className="shrink-0 border-b border-border bg-sidebar/75 px-3 py-1.5">
      <TopologyCanvas
        controls={
          <TopologyModeControls
            mode={topologyMode}
            isCompact={false}
            onSelectMode={handleSelectMode}
            onQuickToggle={handleQuickToggle}
          />
        }
      >
        {nodes.map((node, index) => (
          <TopologySegment
            key={node.id}
            node={node}
            nextNode={nodes[index + 1] ?? null}
            isLast={index === nodes.length - 1}
            isFileBased={isFileBased}
          />
        ))}
      </TopologyCanvas>
      {faultNodes.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-danger/25 bg-danger-subtle px-2.5 py-1 text-[11px] text-danger-foreground"
        >
          <AlertTriangleIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">
            {faultNodes
              .map(
                (n) => `${n.title}（${n.subtitle}）：${translateError(n.reason!)}`,
              )
              .join("；")}
          </span>
        </div>
      )}
    </div>
  );
}

function TopologyModeControls({
  mode,
  isCompact,
  onSelectMode,
  onQuickToggle,
}: {
  mode: TopologyMode;
  isCompact: boolean;
  onSelectMode: (mode: TopologyMode) => void;
  onQuickToggle: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <div
        role="group"
        aria-label="拓扑展示模式"
        className="inline-flex items-center rounded-md bg-muted/90 p-0.5 ring-1 ring-border/70"
      >
        {TOPOLOGY_MODE_CHOICES.map((choice) => {
          const active = mode === choice;
          return (
            <button
              key={choice}
              type="button"
              onClick={() => onSelectMode(choice)}
              aria-pressed={active}
              title={TOPOLOGY_MODE_LABELS[choice]}
              className={cn(
                "rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-2xs dark:bg-card"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {MODE_SHORT_LABEL[choice]}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onQuickToggle}
        aria-label={isCompact ? "展开拓扑画布" : "收起为紧凑拓扑条"}
        title={isCompact ? "展开拓扑画布" : "收起为紧凑拓扑条"}
        className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {isCompact ? (
          <ChevronDownIcon className="size-3.5" strokeWidth={1.75} />
        ) : (
          <ChevronUpIcon className="size-3.5" strokeWidth={1.75} />
        )}
      </button>
    </div>
  );
}

function CompactSegment({
  node,
  nextNode,
  isLast,
  isFileBased,
}: {
  node: TopologyNode;
  nextNode: TopologyNode | null;
  isLast: boolean;
  isFileBased: boolean;
}) {
  const Icon = resolveTopologyNodeIcon(node.role, isFileBased);
  const isFault = node.status === "failed" || node.status === "lost";
  return (
    <>
      <div
        title={
          node.reason
            ? `${node.title} (${node.subtitle}) — ${translateError(node.reason)}`
            : `${node.title} (${node.subtitle})`
        }
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-none",
          isFault
            ? "border-danger/35 bg-danger-subtle text-danger-foreground"
            : "border-border/80 bg-card/90 text-foreground",
        )}
      >
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", TOPOLOGY_DOT_CLASS[node.status])}
        />
        <Icon
          className="size-3 shrink-0 opacity-75"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span className="max-w-28 truncate font-medium">{node.title}</span>
        {node.role === "database" && isFileBased && node.subtitle && (
          <span className="max-w-28 truncate font-mono text-[10px] text-muted-foreground">
            {node.subtitle.split("/").pop() || node.subtitle}
          </span>
        )}
        {isFault && (
          <span className="font-semibold">{TOPOLOGY_STATUS_LABEL[node.status]}</span>
        )}
      </div>
      {!isLast && (
        <div className="flex shrink-0 items-center gap-1 px-0.5">
          <span
            aria-hidden="true"
            className={cn(
              "h-px w-3 rounded-full",
              nextNode
                ? TOPOLOGY_LINE_CLASS[nextNode.status]
                : TOPOLOGY_LINE_CLASS.pending,
            )}
          />
          {nextNode && <TopologyRttLabel node={nextNode} inline />}
          <span
            aria-hidden="true"
            className={cn(
              "h-px w-3 rounded-full",
              nextNode
                ? TOPOLOGY_LINE_CLASS[nextNode.status]
                : TOPOLOGY_LINE_CLASS.pending,
            )}
          />
        </div>
      )}
    </>
  );
}

/** 构造拓扑节点列表，避免在 SSH 跳点尚未归因时把未知错误错标到数据库节点。 */
function buildTopologyNodes(
  connection: StoredConnection,
  sessionStatus: "idle" | "connecting" | "connected" | "error",
  hopStatuses: Record<number, TopologyHopStatus>,
  databaseRtt: TopologyRttMetric,
): TopologyNode[] {
  const hops =
    !isFileBasedDriver(connection.driver) && connection.ssh.enabled
      ? connection.ssh.hops
      : [];
  const hasFailedOrLostHop = Object.values(hopStatuses).some(
    (s) => s.status === "failed" || s.status === "lost",
  );
  const allHopsConnected =
    hops.length === 0 ||
    hops.every((_, index) => hopStatuses[index]?.status === "connected");
  const dbStatus: TopologyNodeStatus =
    sessionStatus === "connected"
      ? "connected"
      : sessionStatus === "error" && !hasFailedOrLostHop && allHopsConnected
        ? "failed"
        : "pending";

  return [
    {
      id: "local",
      role: "local",
      title: "本机",
      subtitle: "127.0.0.1",
      status: "connected",
      reason: null,
      rttKind: "ssh",
      rttState: "idle",
      rttMs: null,
    },
    ...hops.map((hop, index) => {
      const tracked = hopStatuses[index];
      return {
        id: `hop-${index}`,
        role: "hop" as const,
        title: `第 ${index + 1} 跳`,
        subtitle: `${hop.host}:${hop.port}`,
        status:
          tracked?.status ??
          (sessionStatus === "connected" ? "connected" : "pending"),
        reason: tracked?.reason ?? null,
        rttKind: "ssh" as const,
        rttState: tracked?.rttState ?? "idle",
        rttMs: tracked?.rttMs ?? null,
      } satisfies TopologyNode;
    }),
    {
      id: "database",
      role: "database",
      title: driverLabel(connection.driver),
      subtitle: isFileBasedDriver(connection.driver)
        ? connection.database || "本地文件"
        : `${connection.host}:${connection.port}`,
      status: dbStatus,
      reason: null,
      rttKind: "db",
      rttState: databaseRtt.rttState,
      rttMs: databaseRtt.rttMs,
    },
  ];
}
