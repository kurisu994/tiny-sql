"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { ErCanvasOverlays } from "@/components/er/er-canvas-overlays";
import { ErEdgeLine } from "@/components/er/er-edge-line";
import { ErEntityCard } from "@/components/er/er-entity-card";
import { ErRelationsDrawer } from "@/components/er/er-relations-drawer";
import { useErViewport, type Point } from "@/components/er/use-er-viewport";
import { createOperationTarget } from "@/components/shared/operation-target";
import {
  buildErExportSvg,
  downloadErSvg,
  exportErPng,
} from "@/lib/er-export";
import {
  inferVirtualErEdges,
  type ErVisualEdge,
} from "@/lib/er-virtual-relations";
import { metadataCache } from "@/lib/metadata-cache";
import {
  buildErGraph,
  layoutErGraph,
  parseForeignKey,
  type ErEdge,
  type ErNode,
} from "@/lib/schema-er";
import { dbApi, translateError, type TableOverview } from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";

/** 超过这个表数默认折叠成表头，避免首屏一片密密麻麻 */
const COLLAPSE_THRESHOLD = 40;

/**
 * 当前库的只读 ER 关系图（FR-263，Apple Freeform 无边际画布风格）：
 * 实体按「表头 + 列清单」渲染，主键置顶；悬浮毛玻璃工具胶囊不挤压画布高度；
 * 缩放与平移由 useErViewport 经 ref + rAF 直写 DOM，避免高频手势引发 React 重排。
 */
export function ErView() {
  const openId = useSessionStore((s) => s.openId);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const selectedDb = useSessionStore((s) => s.selectedDb);
  const selectedSchema = useSessionStore((s) => s.selectedSchema);
  const selectTable = useSessionStore((s) => s.selectTable);
  const setWorkspace = useSessionStore((s) => s.setWorkspace);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nodes, setNodes] = useState<ErNode[]>([]);
  const [edges, setEdges] = useState<ErEdge[]>([]);
  const [unparsed, setUnparsed] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [hideIsolated, setHideIsolated] = useState(false);
  const [showInferred, setShowInferred] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [moved, setMoved] = useState<Record<string, Point>>({});
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  /** 手动刷新计数：+1 表示失效缓存重新拉取库结构 */
  const [reloadKey, setReloadKey] = useState(0);

  const activeSchema =
    activeConnection?.driver === "postgresql" ? selectedSchema : null;

  const scopeTarget = useMemo(
    () =>
      activeConnection
        ? createOperationTarget(activeConnection, {
            database: selectedDb,
            schema: activeSchema,
          })
        : null,
    [activeConnection, activeSchema, selectedDb],
  );

  useEffect(() => {
    if (!openId || !activeConnection || !selectedDb) {
      setNodes([]);
      setEdges([]);
      setUnparsed([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const schema = activeConnection.driver === "postgresql" ? selectedSchema : null;
    const cacheKey = {
      connectionId: openId,
      driver: activeConnection.driver,
      database: selectedDb,
      schema,
      resource: "overview" as const,
    };
    if (reloadKey > 0) metadataCache.invalidateScope(cacheKey);
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const tables =
          metadataCache.get<TableOverview[]>(cacheKey) ??
          (await dbApi.schemaOverview(openId, selectedDb, schema));
        if (cancelled) return;
        metadataCache.set(cacheKey, tables);
        const graph = buildErGraph(tables);
        const failed: string[] = [];
        for (const table of tables) {
          for (const constraint of table.constraints) {
            if (constraint.constraintType === "FOREIGN KEY" && !parseForeignKey(constraint)) {
              failed.push(`${table.name}.${constraint.name}`);
            }
          }
        }
        setNodes(graph.nodes);
        setEdges(graph.edges);
        setUnparsed(failed);
        setMoved({});
        setSelected(null);
        setSelectedEdge(null);
        setExportMsg(null);
        setCollapsed(graph.nodes.length > COLLAPSE_THRESHOLD);
      } catch (e) {
        if (!cancelled) setError(translateError(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openId, activeConnection, selectedDb, selectedSchema, reloadKey]);

  const inferredEdges = useMemo<ErVisualEdge[]>(
    () => (showInferred ? inferVirtualErEdges(nodes, edges) : []),
    [showInferred, nodes, edges],
  );

  const allEdges = useMemo<ErVisualEdge[]>(
    () => (inferredEdges.length > 0 ? [...edges, ...inferredEdges] : edges),
    [edges, inferredEdges],
  );

  const related = useMemo(() => {
    const names = new Set<string>();
    for (const edge of allEdges) {
      names.add(edge.from);
      names.add(edge.to);
    }
    return names;
  }, [allEdges]);

  const layout = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    const visible = nodes.filter((node) => {
      if (keyword && !node.name.toLowerCase().includes(keyword)) return false;
      if (hideIsolated && !related.has(node.name)) return false;
      return true;
    });
    const ids = new Set(visible.map((node) => node.id));
    const keptEdges = allEdges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
    const computed = layoutErGraph(visible, keptEdges, { collapsed });
    return { ...computed, edges: keptEdges };
  }, [nodes, allEdges, filter, hideIsolated, collapsed, related]);

  const graph = useMemo(() => {
    const placed = layout.nodes.map((node) => {
      const override = moved[node.id];
      return override ? { ...node, x: override.x, y: override.y } : node;
    });
    let width = layout.width;
    let height = layout.height;
    for (const node of placed) {
      width = Math.max(width, node.x + node.width + 40);
      height = Math.max(height, node.y + node.height + 40);
    }
    return { nodes: placed, edges: layout.edges, width, height };
  }, [layout, moved]);

  const nodeById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes],
  );

  const handleMoveNode = useCallback((id: string, point: Point) => {
    setMoved((prev) => ({ ...prev, [id]: point }));
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelected(null);
    setSelectedEdge(null);
  }, []);

  const viewport = useErViewport({
    layoutIdentity: layout,
    graph,
    nodeById,
    onMoveNode: handleMoveNode,
    onClearSelection: handleClearSelection,
  });

  const focusNode = useCallback(
    (nodeId: string) => {
      setSelected(nodeId);
      setSelectedEdge(null);
      viewport.centerOnNode(nodeId);
    },
    [viewport],
  );

  const handleCardClick = useCallback(
    (node: ErNode) => {
      if (viewport.draggedRef.current) return;
      setSelected(node.id);
      setSelectedEdge(null);
    },
    [viewport.draggedRef],
  );

  const handleOpenTable = useCallback(
    (node: ErNode) => {
      if (!selectedDb) return;
      void selectTable(node.name, { database: selectedDb, schema: activeSchema });
      setWorkspace?.("browse");
    },
    [activeSchema, selectTable, selectedDb, setWorkspace],
  );

  const activeEdge = useMemo(
    () => graph.edges.find((edge) => edge.id === selectedEdge) ?? null,
    [graph.edges, selectedEdge],
  );

  const highlighted = useMemo(() => {
    if (activeEdge) {
      return new Set<string>([activeEdge.from, activeEdge.to]);
    }
    if (!selected) return null;
    const names = new Set<string>([selected]);
    for (const edge of graph.edges) {
      if (edge.from === selected) names.add(edge.to);
      if (edge.to === selected) names.add(edge.from);
    }
    return names;
  }, [activeEdge, selected, graph.edges]);

  // 仅渲染视口及周围 300px 余量内的实体卡片，大库下控制 DOM 体量
  const visibleNodes = useMemo(() => {
    if (viewport.viewSize.width === 0) return graph.nodes;
    const margin = 300;
    const { scale, x, y } = viewport.viewSync;
    const left = (-x - margin) / scale;
    const top = (-y - margin) / scale;
    const right = (-x + viewport.viewSize.width + margin) / scale;
    const bottom = (-y + viewport.viewSize.height + margin) / scale;
    return graph.nodes.filter(
      (node) =>
        node.x + node.width >= left &&
        node.x <= right &&
        node.y + node.height >= top &&
        node.y <= bottom,
    );
  }, [graph.nodes, viewport.viewSize, viewport.viewSync]);

  const handleSelectEdgeFromDrawer = useCallback(
    (edgeId: string) => {
      setSelectedEdge(edgeId);
      setSelected(null);
      const edge = graph.edges.find((item) => item.id === edgeId);
      const from = edge ? nodeById.get(edge.from) : undefined;
      const to = edge ? nodeById.get(edge.to) : undefined;
      if (!from || !to) return;
      viewport.centerOnPoint(
        (from.x + from.width / 2 + to.x + to.width / 2) / 2,
        (from.y + from.height / 2 + to.y + to.height / 2) / 2,
        0.65,
        1.1,
      );
    },
    [graph.edges, nodeById, viewport],
  );

  const visibleInferredEdgeCount = useMemo(
    () => graph.edges.filter((edge) => edge.inferred).length,
    [graph.edges],
  );

  const exportFileStem = useMemo(() => {
    const scope = [selectedDb, activeSchema].filter(Boolean).join("-");
    return scope ? `er-${scope}` : "er-diagram";
  }, [activeSchema, selectedDb]);

  useEffect(() => {
    if (!exportMsg) return;
    const timer = setTimeout(() => setExportMsg(null), 2400);
    return () => clearTimeout(timer);
  }, [exportMsg]);

  const handleExportSvg = useCallback(() => {
    if (graph.nodes.length === 0) return;
    const isDark =
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark");
    try {
      const svg = buildErExportSvg(graph, { collapsed, dark: isDark });
      downloadErSvg(svg, `${exportFileStem}.svg`);
      setExportMsg("已导出 SVG");
    } catch {
      setExportMsg("导出 SVG 失败");
    }
  }, [collapsed, exportFileStem, graph]);

  const handleExportPng = useCallback(() => {
    if (graph.nodes.length === 0 || exporting) return;
    const isDark =
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark");
    setExporting(true);
    setExportMsg(null);
    const svg = buildErExportSvg(graph, { collapsed, dark: isDark });
    void exportErPng(svg, graph.width, graph.height, `${exportFileStem}.png`)
      .then(() => {
        setExportMsg("已导出 PNG");
      })
      .catch(() => {
        setExportMsg("导出 PNG 失败");
      })
      .finally(() => {
        setExporting(false);
      });
  }, [collapsed, exportFileStem, exporting, graph]);

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-background text-xs">
      <div
        ref={viewport.viewportRef}
        data-testid="er-canvas"
        className="relative min-h-0 flex-1 cursor-grab overflow-hidden overscroll-none bg-sidebar/35 select-none touch-none active:cursor-grabbing dark:bg-background"
        style={{
          backgroundImage:
            "radial-gradient(circle, var(--input) 0.9px, transparent 1px)",
        }}
        onPointerDown={viewport.handleCanvasPointerDown}
      >
        <div
          ref={viewport.contentRef}
          data-testid="er-canvas-content"
          className="absolute left-0 top-0 origin-top-left will-change-transform"
          style={{ width: graph.width, height: graph.height }}
        >
          <svg
            width={graph.width}
            height={graph.height}
            className="absolute left-0 top-0 overflow-visible"
          >
            {graph.edges.map((edge) => {
              const isActive = selectedEdge === edge.id;
              const isConnected =
                Boolean(selected) && (edge.from === selected || edge.to === selected);
              const isDimmed = highlighted !== null && !isActive && !isConnected;
              return (
                <ErEdgeLine
                  key={edge.id}
                  edge={edge}
                  from={nodeById.get(edge.from)}
                  to={nodeById.get(edge.to)}
                  collapsed={collapsed}
                  active={isActive}
                  connected={isConnected}
                  dimmed={isDimmed}
                  onSelect={(id) => {
                    setSelectedEdge(id);
                    setSelected(null);
                  }}
                />
              );
            })}
          </svg>
          {visibleNodes.map((node) => (
            <ErEntityCard
              key={node.id}
              node={node}
              collapsed={collapsed}
              selected={selected === node.id}
              dimmed={highlighted !== null && !highlighted.has(node.id)}
              onPointerDown={viewport.handleCardPointerDown}
              onClick={handleCardClick}
              onOpenTable={handleOpenTable}
            />
          ))}
        </div>

        <ErCanvasOverlays
          filter={filter}
          onFilterChange={setFilter}
          hideIsolated={hideIsolated}
          onHideIsolatedChange={setHideIsolated}
          showInferred={showInferred}
          onShowInferredChange={setShowInferred}
          drawerOpen={drawerOpen}
          onToggleDrawer={() => setDrawerOpen((v) => !v)}
          scopeTarget={scopeTarget}
          selectedDb={selectedDb}
          loading={loading}
          error={error}
          totalNodes={nodes.length}
          visibleNodeCount={graph.nodes.length}
          visibleEdgeCount={graph.edges.length}
          visibleInferredEdgeCount={visibleInferredEdgeCount}
          unparsed={unparsed}
          collapsed={collapsed}
          exporting={exporting}
          exportMsg={exportMsg}
          onExportSvg={handleExportSvg}
          onExportPng={handleExportPng}
          onReload={() => setReloadKey((n) => n + 1)}
          onToggleCollapse={() => {
            setCollapsed((v) => !v);
            setMoved({});
          }}
          onZoomIn={() => viewport.zoomByButton(1.2)}
          onZoomOut={() => viewport.zoomByButton(1 / 1.2)}
          onFitToView={viewport.fitToView}
          onResetLayout={() => {
            setMoved({});
            viewport.applyView({ scale: 1, x: 0, y: 0 });
          }}
          zoomLabelRef={viewport.zoomLabelRef}
          activeEdge={activeEdge}
          onFocusNode={focusNode}
          onClearActiveEdge={() => setSelectedEdge(null)}
          onClearFilter={() => {
            setFilter("");
            setHideIsolated(false);
          }}
        />

        <ErRelationsDrawer
          open={drawerOpen}
          nodes={graph.nodes}
          edges={graph.edges}
          unparsed={unparsed}
          selectedNodeId={selected}
          selectedEdgeId={selectedEdge}
          onClose={() => setDrawerOpen(false)}
          onSelectNode={focusNode}
          onOpenTable={handleOpenTable}
          onSelectEdge={handleSelectEdgeFromDrawer}
        />
      </div>
    </div>
  );
}
