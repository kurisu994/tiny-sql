"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  DatabaseIcon,
  HardDriveIcon,
  LaptopIcon,
  MinusIcon,
  PlusIcon,
  RotateCcwIcon,
  ServerIcon,
} from "lucide-react";

import { translateError } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import type { TopologyHopStatus } from "@/stores/session-store";

export type TopologyNodeStatus = "pending" | "connected" | "failed" | "lost";
export type TopologyRttKind = "ssh" | "db";
export type TopologyNodeRole = "local" | "hop" | "database";

/** 拓扑图单个展示节点的数据结构 */
export interface TopologyNode {
  id: string;
  role: TopologyNodeRole;
  title: string;
  subtitle: string;
  status: TopologyNodeStatus;
  reason: string | null;
  rttKind: TopologyRttKind;
  rttState: TopologyHopStatus["rttState"];
  rttMs: number | null;
}

export const TOPOLOGY_STATUS_LABEL: Record<TopologyNodeStatus, string> = {
  pending: "连接中",
  connected: "正常",
  failed: "失败",
  lost: "断开",
};

export const TOPOLOGY_DOT_CLASS: Record<TopologyNodeStatus, string> = {
  pending: "bg-primary-accent animate-pulse",
  connected: "bg-success",
  failed: "bg-danger",
  lost: "bg-danger",
};

export const TOPOLOGY_LINE_CLASS: Record<TopologyNodeStatus, string> = {
  pending: "bg-border",
  connected: "bg-success/80",
  failed: "bg-danger/85",
  lost: "bg-danger/85",
};

const NODE_CARD_CLASS: Record<TopologyNodeStatus, string> = {
  pending: "border-border bg-card text-foreground",
  connected: "border-success/30 bg-success-subtle text-success-foreground",
  failed: "border-danger/35 bg-danger-subtle text-danger-foreground",
  lost: "border-danger/45 bg-danger-subtle text-danger-foreground",
};

const MIN_SCALE = 0.7;
const MAX_SCALE = 1.5;
const SCALE_STEP = 0.15;

/** 按节点角色与是否文件型驱动解析 Lucide 图标 */
export function resolveTopologyNodeIcon(
  role: TopologyNodeRole,
  isFileBased: boolean,
) {
  if (role === "local") return LaptopIcon;
  if (role === "hop") return ServerIcon;
  return isFileBased ? HardDriveIcon : DatabaseIcon;
}

/** 拓扑延迟标签（保留累计 SSH / SELECT 1 语义 Tooltip，不含冗余前缀） */
export function TopologyRttLabel({
  node,
  inline = false,
}: {
  node: TopologyNode;
  inline?: boolean;
}) {
  if (node.rttState === "idle") return null;
  const label =
    node.rttState === "measured" && node.rttMs !== null
      ? node.rttMs < 1
        ? "<1 ms"
        : `${Math.round(node.rttMs)} ms`
      : node.rttState === "timeout"
        ? "超时"
        : "不可用";
  const title =
    node.rttKind === "db"
      ? `累计到${node.title}的 SELECT 1 往返时间；经过整条链路，不是单段延迟`
      : `累计到${node.title}的 SSH 协议探测 RTT；不是 ICMP，也不是单段链路延迟`;
  return (
    <span
      title={title}
      className={cn(
        "whitespace-nowrap rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tabular-nums",
        !inline && "absolute -top-3.5 left-1/2 -translate-x-1/2",
        node.rttState === "measured"
          ? "bg-success-subtle text-success-foreground"
          : "bg-warning-subtle text-warning-foreground",
      )}
    >
      {label}
    </span>
  );
}

/** 展开画布中的单个节点卡片 + 后继连接线 */
export function TopologySegment({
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
  return (
    <>
      <div
        title={node.reason ? translateError(node.reason) : undefined}
        className={cn(
          "flex h-12 w-auto min-w-30 max-w-72 shrink-0 flex-col justify-between rounded-xl border px-2.5 py-1.5 text-left shadow-2xs transition-colors",
          NODE_CARD_CLASS[node.status],
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon
              className="size-3.5 shrink-0 opacity-80"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="truncate text-xs leading-none font-semibold">
              {node.title}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-background/75 px-1.5 py-0.5 text-[10px] leading-none font-medium text-foreground/85 dark:bg-black/25 dark:text-foreground">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                TOPOLOGY_DOT_CLASS[node.status],
              )}
            />
            {TOPOLOGY_STATUS_LABEL[node.status]}
          </span>
        </div>
        <div
          title={node.subtitle}
          className="truncate font-mono text-[11px] leading-none opacity-80"
        >
          {node.subtitle}
        </div>
      </div>

      {!isLast && (
        <div className="relative flex w-16 shrink-0 items-center px-2">
          {nextNode && <TopologyRttLabel node={nextNode} />}
          <div
            aria-hidden="true"
            className={cn(
              "h-0.5 w-full rounded-full",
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

/** 展开态交互式平移 / 缩放画布（纯 CSS 布局，不引 @xyflow/react） */
export function TopologyCanvas({
  children,
  controls,
}: {
  children: ReactNode;
  controls: ReactNode;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const offsetRef = useRef({ x: 0, y: 0 });
  const scaleRef = useRef(1);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [scale, setScale] = useState(1);
  const [grabbing, setGrabbing] = useState(false);

  /** 按当前缩放倍率计算内容真实像素尺寸并约束平移边界，防止放大后无法拖到右/下边缘 */
  function clampOffsetForScale(
    next: { x: number; y: number },
    currentScale: number,
  ) {
    const view = viewportRef.current;
    const content = contentRef.current;
    if (!view?.clientWidth || !content?.offsetWidth) return next;
    const keep = 80;
    const scaledWidth = content.offsetWidth * currentScale;
    const scaledHeight = content.offsetHeight * currentScale;
    const minX = Math.min(keep, view.clientWidth - keep) - scaledWidth;
    const maxX = Math.max(0, view.clientWidth - keep);
    const minY = Math.min(keep, view.clientHeight - keep) - scaledHeight;
    const maxY = Math.max(0, view.clientHeight - keep);
    return {
      x: Math.min(maxX, Math.max(minX, next.x)),
      y: Math.min(maxY, Math.max(minY, next.y)),
    };
  }

  function applyScale(nextRaw: number) {
    const clampedScale = Math.min(
      MAX_SCALE,
      Math.max(MIN_SCALE, Number(nextRaw.toFixed(2))),
    );
    scaleRef.current = clampedScale;
    setScale(clampedScale);
    const clampedOffset = clampOffsetForScale(offsetRef.current, clampedScale);
    offsetRef.current = clampedOffset;
    setOffset(clampedOffset);
  }

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    function applyOffset(next: { x: number; y: number }) {
      const clamped = clampOffsetForScale(next, scaleRef.current);
      offsetRef.current = clamped;
      setOffset(clamped);
    }

    function onDown(event: globalThis.PointerEvent) {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-topology-controls='true']")) return;
      dragRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        originX: offsetRef.current.x,
        originY: offsetRef.current.y,
      };
      setGrabbing(true);
    }

    function onMove(event: globalThis.PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      applyOffset({
        x: drag.originX + (event.clientX - drag.startX),
        y: drag.originY + (event.clientY - drag.startY),
      });
    }

    function onUp() {
      if (!dragRef.current) return;
      dragRef.current = null;
      setGrabbing(false);
    }

    function onWheel(event: WheelEvent) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const delta = event.deltaY < 0 ? SCALE_STEP : -SCALE_STEP;
        applyScale(scaleRef.current + delta);
        return;
      }
      applyOffset({
        x: offsetRef.current.x - event.deltaX - (event.shiftKey ? event.deltaY : 0),
        y: offsetRef.current.y - (event.shiftKey ? 0 : event.deltaY),
      });
    }

    viewport.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      viewport.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      viewport.removeEventListener("wheel", onWheel);
    };
  }, []);

  function resetView() {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setOffset({ x: 0, y: 0 });
    setScale(1);
  }

  // scale === 1 时保持精确 `translate(Xpx, Ypx)` 字符串，兼容平移测试契约
  const transform =
    scale === 1
      ? `translate(${offset.x}px, ${offset.y}px)`
      : `translate(${offset.x}px, ${offset.y}px) scale(${scale})`;

  return (
    <div
      ref={viewportRef}
      data-testid="topology-canvas"
      className={cn(
        "relative h-20 overflow-hidden overscroll-none rounded-lg border border-border/70 bg-background/60 select-none touch-none dark:bg-background/40",
        grabbing ? "cursor-grabbing" : "cursor-grab",
      )}
      style={{
        backgroundImage:
          "radial-gradient(circle, color-mix(in srgb, var(--muted-foreground) 26%, transparent) 0.7px, transparent 0.8px)",
        backgroundSize: "12px 12px",
      }}
    >
      <div
        ref={contentRef}
        data-testid="topology-canvas-content"
        className="flex h-full w-max origin-left items-center px-3"
        style={{ transform }}
      >
        {children}
      </div>

      <div
        data-topology-controls="true"
        className="surface-frosted absolute top-1.5 right-1.5 flex items-center gap-1.5 rounded-lg border border-border/80 px-1.5 py-0.5 shadow-xs"
      >
        <div className="hidden items-center gap-0.5 sm:inline-flex">
          <button
            type="button"
            onClick={() => applyScale(scaleRef.current - SCALE_STEP)}
            disabled={scale <= MIN_SCALE}
            aria-label="缩小拓扑"
            title="缩小拓扑"
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <MinusIcon className="size-3" strokeWidth={1.75} />
          </button>
          <span className="min-w-9 text-center font-mono text-[10px] text-muted-foreground tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => applyScale(scaleRef.current + SCALE_STEP)}
            disabled={scale >= MAX_SCALE}
            aria-label="放大拓扑"
            title="放大拓扑"
            className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <PlusIcon className="size-3" strokeWidth={1.75} />
          </button>
          {(scale !== 1 || offset.x !== 0 || offset.y !== 0) && (
            <button
              type="button"
              onClick={resetView}
              aria-label="重置拓扑视图"
              title="重置平移与缩放"
              className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <RotateCcwIcon className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>
        {controls}
      </div>
    </div>
  );
}
