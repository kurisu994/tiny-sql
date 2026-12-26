"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ErGraph, ErNode } from "@/lib/schema-er";

const MIN_SCALE = 0.2;
const MAX_SCALE = 2.5;

export type Point = { x: number; y: number };

/** 画布视图变换：缩放 + 平移量（内容层坐标 → 视口坐标） */
export type ErViewportTransform = { scale: number; x: number; y: number };

type DragState =
  | { kind: "pan"; startX: number; startY: number; origin: Point; moved: boolean }
  | { kind: "node"; id: string; startX: number; startY: number; origin: Point; moved: boolean };

export interface UseErViewportOptions {
  /** 仅用于检测重新布局（首次加载、筛选、折叠切换）以自动适应视图 */
  layoutIdentity: unknown;
  graph: ErGraph;
  nodeById: Map<string, ErNode>;
  onMoveNode: (id: string, point: Point) => void;
  onClearSelection: () => void;
}

/**
 * ER 画布平移 / 缩放 / 节点拖拽控制器：
 * 缩放和平移经 ref + rAF 直写 DOM，避免高频触控板 wheel 手势触发 React 全量 diff；
 * 仅在手势静止 120ms 后同步 viewSync 供可视区卡片裁剪使用。
 */
export function useErViewport({
  layoutIdentity,
  graph,
  nodeById,
  onMoveNode,
  onClearSelection,
}: UseErViewportOptions) {
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 });
  const [viewSync, setViewSync] = useState<ErViewportTransform>({ scale: 1, x: 0, y: 0 });

  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const viewRef = useRef<ErViewportTransform>({ scale: 1, x: 0, y: 0 });
  const paintRef = useRef<number | null>(null);
  const syncRef = useRef<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const draggedRef = useRef(false);
  const fittedRef = useRef<unknown>(null);

  const paint = useCallback(() => {
    const { scale, x, y } = viewRef.current;
    if (contentRef.current) {
      contentRef.current.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    }
    if (viewportRef.current) {
      viewportRef.current.style.backgroundSize = `${24 * scale}px ${24 * scale}px`;
      viewportRef.current.style.backgroundPosition = `${x}px ${y}px`;
    }
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(scale * 100)}%`;
    }
  }, []);

  const applyView = useCallback(
    (next: ErViewportTransform) => {
      viewRef.current = next;
      if (paintRef.current === null) {
        paintRef.current = requestAnimationFrame(() => {
          paintRef.current = null;
          paint();
        });
      }
      if (syncRef.current !== null) window.clearTimeout(syncRef.current);
      syncRef.current = window.setTimeout(() => {
        syncRef.current = null;
        setViewSync(viewRef.current);
      }, 120);
    },
    [paint],
  );

  const zoomAt = useCallback(
    (factor: number, cx: number, cy: number) => {
      const current = viewRef.current;
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
      if (scale === current.scale) return;
      const ratio = scale / current.scale;
      applyView({
        scale,
        x: cx - ratio * (cx - current.x),
        y: cy - ratio * (cy - current.y),
      });
    },
    [applyView],
  );

  const zoomByButton = useCallback(
    (factor: number) => {
      const view = viewportRef.current;
      zoomAt(factor, (view?.clientWidth ?? 0) / 2, (view?.clientHeight ?? 0) / 2);
    },
    [zoomAt],
  );

  const fitToView = useCallback(() => {
    const view = viewportRef.current;
    if (!view?.clientWidth || graph.nodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of graph.nodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.width);
      maxY = Math.max(maxY, node.y + node.height);
    }
    const boxWidth = Math.max(1, maxX - minX);
    const boxHeight = Math.max(1, maxY - minY);
    const padding = 56;
    const next = Math.min(
      MAX_SCALE,
      Math.max(
        MIN_SCALE,
        Math.min(
          (view.clientWidth - padding * 2) / boxWidth,
          (view.clientHeight - padding * 2) / boxHeight,
          1,
        ),
      ),
    );
    applyView({
      scale: next,
      x: (view.clientWidth - boxWidth * next) / 2 - minX * next,
      y: (view.clientHeight - boxHeight * next) / 2 - minY * next,
    });
  }, [applyView, graph.nodes]);

  const centerOnPoint = useCallback(
    (cx: number, cy: number, minScale = 0.75, maxScale = 1.15) => {
      const view = viewportRef.current;
      if (!view?.clientWidth) return;
      const scale = Math.max(minScale, Math.min(maxScale, viewRef.current.scale));
      applyView({
        scale,
        x: view.clientWidth / 2 - cx * scale,
        y: view.clientHeight / 2 - cy * scale,
      });
    },
    [applyView],
  );

  const centerOnNode = useCallback(
    (nodeId: string) => {
      const node = nodeById.get(nodeId);
      if (!node) return;
      centerOnPoint(node.x + node.width / 2, node.y + node.height / 2);
    },
    [centerOnPoint, nodeById],
  );

  const handleCanvasPointerDown = useCallback((event: React.PointerEvent) => {
    if (event.button !== 0) return;
    dragRef.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      origin: { x: viewRef.current.x, y: viewRef.current.y },
      moved: false,
    };
  }, []);

  const handleCardPointerDown = useCallback(
    (event: React.PointerEvent, node: ErNode) => {
      event.stopPropagation();
      if (event.button !== 0) return;
      dragRef.current = {
        kind: "node",
        id: node.id,
        startX: event.clientX,
        startY: event.clientY,
        origin: { x: node.x, y: node.y },
        moved: false,
      };
    },
    [],
  );

  useLayoutEffect(paint);

  useLayoutEffect(() => {
    const view = viewportRef.current;
    if (fittedRef.current === layoutIdentity || graph.nodes.length === 0) return;
    if (!view?.clientWidth) return;
    fittedRef.current = layoutIdentity;
    fitToView();
  }, [fitToView, graph.nodes.length, layoutIdentity]);

  useEffect(
    () => () => {
      if (paintRef.current !== null) cancelAnimationFrame(paintRef.current);
      if (syncRef.current !== null) window.clearTimeout(syncRef.current);
    },
    [],
  );

  useEffect(() => {
    const view = viewportRef.current;
    if (!view) return;
    const observer = new ResizeObserver(() => {
      setViewSize({ width: view.clientWidth, height: view.clientHeight });
    });
    observer.observe(view);
    setViewSize({ width: view.clientWidth, height: view.clientHeight });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const view = viewportRef.current;
    if (!view) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const rect = view!.getBoundingClientRect();
        zoomAt(
          Math.exp(-event.deltaY / 240),
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
        return;
      }
      const current = viewRef.current;
      applyView({
        scale: current.scale,
        x: current.x - event.deltaX,
        y: current.y - event.deltaY,
      });
    }
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, [applyView, zoomAt]);

  useEffect(() => {
    function onMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.kind === "pan") {
        applyView({
          scale: viewRef.current.scale,
          x: drag.origin.x + dx,
          y: drag.origin.y + dy,
        });
        return;
      }
      const zoom = viewRef.current.scale;
      onMoveNode(drag.id, {
        x: drag.origin.x + dx / zoom,
        y: drag.origin.y + dy / zoom,
      });
    }
    function onUp() {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;
      draggedRef.current = drag.moved;
      if (drag.kind === "pan" && !drag.moved) {
        onClearSelection();
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [applyView, onClearSelection, onMoveNode]);

  return {
    viewportRef,
    contentRef,
    zoomLabelRef,
    draggedRef,
    viewSize,
    viewSync,
    applyView,
    zoomByButton,
    fitToView,
    centerOnPoint,
    centerOnNode,
    handleCanvasPointerDown,
    handleCardPointerDown,
  };
}
