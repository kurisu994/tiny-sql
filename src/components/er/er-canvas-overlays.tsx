"use client";

import type { RefObject } from "react";
import {
  AlertCircleIcon,
  ChevronDownIcon,
  DatabaseIcon,
  DownloadIcon,
  FileCode2Icon,
  ImageIcon,
  Link2Icon,
  ListCollapseIcon,
  ListIcon,
  ListTreeIcon,
  Loader2Icon,
  MaximizeIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import type { OperationTarget } from "@/components/shared/operation-target";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ErVisualEdge } from "@/lib/er-virtual-relations";
import { cn } from "@/lib/utils";

export interface ErCanvasOverlaysProps {
  filter: string;
  onFilterChange: (value: string) => void;
  hideIsolated: boolean;
  onHideIsolatedChange: (checked: boolean) => void;
  showInferred: boolean;
  onShowInferredChange: (checked: boolean) => void;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  scopeTarget: OperationTarget | null;
  selectedDb: string | null;
  loading: boolean;
  error: string | null;
  totalNodes: number;
  visibleNodeCount: number;
  visibleEdgeCount: number;
  visibleInferredEdgeCount: number;
  unparsed: string[];
  collapsed: boolean;
  exporting?: boolean;
  exportMsg?: string | null;
  onExportSvg: () => void;
  onExportPng: () => void;
  onReload: () => void;
  onToggleCollapse: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitToView: () => void;
  onResetLayout: () => void;
  zoomLabelRef: RefObject<HTMLSpanElement | null>;
  activeEdge: ErVisualEdge | null;
  onFocusNode: (nodeId: string) => void;
  onClearActiveEdge: () => void;
  onClearFilter: () => void;
}

/**
 * ER 画布悬浮控制层（Apple Freeform HUD 胶囊）：
 * 包含左上搜索/筛选胶囊、右下缩放与布局控制胶囊、左下统计条、底部居中外键检视器与居中空/错态。
 * 所有浮层采用绝对定位叠加在画布上方，绝不挤压画布 flex 尺寸或触发 ResizeObserver 抖动。
 */
export function ErCanvasOverlays({
  filter,
  onFilterChange,
  hideIsolated,
  onHideIsolatedChange,
  showInferred,
  onShowInferredChange,
  drawerOpen,
  onToggleDrawer,
  scopeTarget,
  selectedDb,
  loading,
  error,
  totalNodes,
  visibleNodeCount,
  visibleEdgeCount,
  visibleInferredEdgeCount,
  unparsed,
  collapsed,
  exporting = false,
  exportMsg = null,
  onExportSvg,
  onExportPng,
  onReload,
  onToggleCollapse,
  onZoomIn,
  onZoomOut,
  onFitToView,
  onResetLayout,
  zoomLabelRef,
  activeEdge,
  onFocusNode,
  onClearActiveEdge,
  onClearFilter,
}: ErCanvasOverlaysProps) {
  const hasFilter = filter.trim().length > 0 || hideIsolated;
  const physicalEdgeCount = Math.max(0, visibleEdgeCount - visibleInferredEdgeCount);

  return (
    <>
      {/* 左上悬浮毛玻璃工具胶囊 */}
      <div
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        className="surface-frosted absolute top-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-xl border border-border px-2.5 py-1.5 shadow-md"
      >
        <div className="relative flex items-center">
          <SearchIcon
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            sizeVariant="sm"
            value={filter}
            onChange={(e) => onFilterChange(e.target.value)}
            placeholder="筛选表名…"
            aria-label="筛选表名"
            className="h-7 w-40 pl-7 pr-6 text-xs"
          />
          {filter && (
            <button
              type="button"
              aria-label="清除表名筛选"
              onClick={() => onFilterChange("")}
              className="absolute right-1.5 flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none hover:text-foreground">
          <Switch
            size="sm"
            checked={hideIsolated}
            onCheckedChange={onHideIsolatedChange}
            aria-label="仅看有关系的表"
          />
          <span>仅关系表</span>
        </label>

        <label
          className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none hover:text-foreground"
          title="按列名 <table_id> 保守推断虚拟逻辑关联（虚线展示，不改动数据库外键）"
        >
          <Switch
            size="sm"
            checked={showInferred}
            onCheckedChange={onShowInferredChange}
            aria-label="显示命名推断关联"
          />
          <span>推断关联</span>
        </label>

        <div className="h-4 w-px bg-border" aria-hidden="true" />

        <Button
          type="button"
          size="xs"
          variant={drawerOpen ? "secondary" : "ghost"}
          aria-label="切换关系清单"
          aria-expanded={drawerOpen}
          onClick={onToggleDrawer}
          className="h-7 gap-1 px-2 text-xs"
        >
          <ListIcon className="size-3.5" strokeWidth={1.75} />
          关系清单
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={loading || exporting || visibleNodeCount === 0}
              aria-label="导出 ER 图"
              className="h-7 gap-1 px-2 text-xs"
            >
              <DownloadIcon className="size-3.5" strokeWidth={1.75} />
              {exporting ? "导出中…" : "导出"}
              <ChevronDownIcon className="size-3 opacity-70" strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-40">
            <DropdownMenuItem onSelect={onExportSvg}>
              <FileCode2Icon className="size-3.5" strokeWidth={1.75} />
              导出 SVG
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onExportPng}>
              <ImageIcon className="size-3.5" strokeWidth={1.75} />
              导出 PNG (2x)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {exportMsg && (
          <span className="text-[11px] text-muted-foreground">{exportMsg}</span>
        )}

        {scopeTarget && selectedDb && (
          <>
            <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
            <ConnectionIdentityBadge
              target={scopeTarget}
              variant="compact"
              className="hidden sm:inline-flex"
            />
          </>
        )}
      </div>

      {/* 右下悬浮缩放与布局控制胶囊 */}
      <div
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        className="surface-frosted absolute right-3 bottom-3 z-20 flex items-center gap-0.5 rounded-xl border border-border p-1 shadow-md"
      >
        <CanvasToolButton label="重新拉取结构" onClick={onReload}>
          <RefreshCwIcon
            className={cn("size-3.5", loading && "animate-spin")}
            strokeWidth={1.75}
          />
        </CanvasToolButton>
        <CanvasToolButton
          label={collapsed ? "展开列" : "折叠为表头"}
          active={collapsed}
          onClick={onToggleCollapse}
        >
          {collapsed ? (
            <ListTreeIcon className="size-3.5" strokeWidth={1.75} />
          ) : (
            <ListCollapseIcon className="size-3.5" strokeWidth={1.75} />
          )}
        </CanvasToolButton>

        <div className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

        <CanvasToolButton label="缩小" onClick={onZoomOut}>
          <ZoomOutIcon className="size-3.5" strokeWidth={1.75} />
        </CanvasToolButton>
        <span
          ref={zoomLabelRef}
          className="w-10 text-center font-mono text-[11px] text-muted-foreground tabular-nums"
        >
          100%
        </span>
        <CanvasToolButton label="放大" onClick={onZoomIn}>
          <ZoomInIcon className="size-3.5" strokeWidth={1.75} />
        </CanvasToolButton>
        <CanvasToolButton label="适应视图" onClick={onFitToView}>
          <MaximizeIcon className="size-3.5" strokeWidth={1.75} />
        </CanvasToolButton>
        <CanvasToolButton label="复位布局" onClick={onResetLayout}>
          <RotateCcwIcon className="size-3.5" strokeWidth={1.75} />
        </CanvasToolButton>
      </div>

      {/* 左下轻量化统计胶囊 */}
      {!drawerOpen && (
        <div className="surface-frosted pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-2 rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground shadow-xs tabular-nums">
          {loading ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2Icon className="size-3 animate-spin text-primary-accent" />
              正在加载表关系…
            </span>
          ) : totalNodes > 0 ? (
            <span>
              {visibleNodeCount} 张表 · {physicalEdgeCount} 条外键
              {visibleInferredEdgeCount > 0
                ? ` · ${visibleInferredEdgeCount} 条推断`
                : ""}
              {unparsed.length > 0 ? ` · ${unparsed.length} 个未解析` : ""}
            </span>
          ) : (
            <span>{selectedDb ? "当前库暂无表" : "未选择数据库"}</span>
          )}
        </div>
      )}

      {/* 底部居中悬浮外键详情检视胶囊 */}
      {(activeEdge || unparsed.length > 0) && (
        <div
          data-testid="er-edge-detail"
          onPointerDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
          className="surface-frosted absolute bottom-3 left-1/2 z-20 flex max-w-[min(38rem,calc(100%-18rem))] -translate-x-1/2 items-center gap-2 rounded-xl border border-border px-3 py-1.5 shadow-lg"
        >
          {activeEdge ? (
            <>
              <Link2Icon
                className="size-3.5 shrink-0 text-primary-accent"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <div className="flex min-w-0 items-center font-mono text-xs text-foreground">
                <button
                  type="button"
                  onClick={() => onFocusNode(activeEdge.from)}
                  className="truncate rounded px-1 py-0.5 hover:bg-accent"
                  title="定位子表"
                >
                  {activeEdge.from}.{activeEdge.fromColumns.join(",")}
                </button>
                <span className="shrink-0 text-muted-foreground"> → </span>
                <button
                  type="button"
                  onClick={() => onFocusNode(activeEdge.to)}
                  className="truncate rounded px-1 py-0.5 hover:bg-accent"
                  title="定位父表"
                >
                  {activeEdge.to}.{activeEdge.toColumns.join(",")}
                </button>
              </div>
              {activeEdge.inferred ? (
                <Badge variant="info" size="xs" className="shrink-0">
                  命名推断
                </Badge>
              ) : (
                <Badge variant="muted" size="xs" className="max-w-36 truncate font-mono">
                  {activeEdge.label}
                </Badge>
              )}
              <button
                type="button"
                aria-label="关闭外键详情"
                onClick={onClearActiveEdge}
                className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon className="size-3" strokeWidth={1.75} />
              </button>
            </>
          ) : (
            <span className="truncate text-xs text-warning-foreground">
              无法连线的外键：{unparsed.join("，")}
            </span>
          )}
        </div>
      )}

      {/* 错误提示浮条 */}
      {error && (
        <div
          onPointerDown={(event) => event.stopPropagation()}
          className="surface-frosted absolute top-16 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-destructive/30 bg-danger-subtle px-3.5 py-2 text-xs text-danger-foreground shadow-md"
        >
          <AlertCircleIcon className="size-4 shrink-0" strokeWidth={1.75} />
          <span>{error}</span>
          <Button type="button" size="xs" variant="outline" onClick={onReload}>
            重试
          </Button>
        </div>
      )}

      {/* 未选库空状态 */}
      {!selectedDb && !loading && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="pointer-events-auto flex max-w-xs flex-col items-center gap-2 rounded-2xl border border-border bg-card/90 px-6 py-5 text-center shadow-sm">
            <div className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <DatabaseIcon className="size-5" strokeWidth={1.75} />
            </div>
            <p className="text-sm font-medium text-foreground">未选择数据库</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              请先在左侧对象树选择一个 database 或 schema，即可自动绘制只读 ER 关系图。
            </p>
          </div>
        </div>
      )}

      {/* 筛选无匹配空状态 */}
      {selectedDb &&
        !loading &&
        !error &&
        totalNodes > 0 &&
        visibleNodeCount === 0 &&
        hasFilter && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div className="pointer-events-auto flex max-w-xs flex-col items-center gap-2.5 rounded-2xl border border-border bg-card/90 px-6 py-5 text-center shadow-sm">
              <p className="text-sm font-medium text-foreground">没有匹配的表</p>
              <p className="text-xs text-muted-foreground">
                当前筛选条件下无可展示的实体卡片。
              </p>
              <Button type="button" size="sm" variant="outline" onClick={onClearFilter}>
                清除筛选
              </Button>
            </div>
          </div>
        )}
    </>
  );
}

/** 悬浮工具胶囊中的图标按钮（保持 ≥24px 可点击热区） */
function CanvasToolButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "flex size-7 items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "bg-primary-subtle text-primary-accent"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
