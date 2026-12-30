"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { Maximize2Icon, Minimize2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 支持的边缘与角部缩放方向（居中 Sheet：右/左/下/左下/右下） */
export type ResizeEdge = "e" | "w" | "s" | "se" | "sw";

export interface ResizableSheetOptions {
  open: boolean;
  defaultWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
  /** 可选 localStorage 键，记忆用户拖拽后的弹窗尺寸 */
  storageKey?: string;
}

interface SheetDimensions {
  width: number;
  height: number;
}

const VIEWPORT_MARGIN_PX = 32;

function viewportBounds(minWidth: number, minHeight: number) {
  if (typeof window === "undefined") {
    return { maxWidth: 1200, maxHeight: 820 };
  }
  return {
    maxWidth: Math.max(minWidth, window.innerWidth - VIEWPORT_MARGIN_PX),
    maxHeight: Math.max(minHeight, window.innerHeight - VIEWPORT_MARGIN_PX),
  };
}

function clampDimensions(
  size: SheetDimensions,
  minWidth: number,
  minHeight: number,
): SheetDimensions {
  const { maxWidth, maxHeight } = viewportBounds(minWidth, minHeight);
  return {
    width: Math.round(Math.min(maxWidth, Math.max(minWidth, size.width))),
    height: Math.round(Math.min(maxHeight, Math.max(minHeight, size.height))),
  };
}

function readStoredSize(
  storageKey: string | undefined,
  fallback: SheetDimensions,
): SheetDimensions {
  if (!storageKey || typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SheetDimensions>;
    if (
      typeof parsed.width === "number" &&
      Number.isFinite(parsed.width) &&
      typeof parsed.height === "number" &&
      Number.isFinite(parsed.height)
    ) {
      return { width: parsed.width, height: parsed.height };
    }
  } catch {
    // 忽略损坏缓存
  }
  return fallback;
}

function writeStoredSize(
  storageKey: string | undefined,
  size: SheetDimensions,
): void {
  if (!storageKey || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(size));
  } catch {
    // 忽略配额或隐私模式异常
  }
}

/**
 * 居中 macOS Sheet 弹窗拖拽缩放 hook：
 * - 支持左/右/下边缘及左下/右下角指针拖拽缩放，因弹窗采用 50% 居中定位，
 *   拖拽位移乘以 2 使被拖边缘与鼠标光标保持 1:1 跟手对齐；
 * - 支持一键最大化/还原、双击右下角抓手恢复默认尺寸及 localStorage 记忆。
 */
export function useResizableSheet({
  open,
  defaultWidth = 860,
  defaultHeight = 660,
  minWidth = 640,
  minHeight = 440,
  storageKey = "tiny-sql:ddl-sheet-size",
}: ResizableSheetOptions) {
  const [size, setSize] = useState<SheetDimensions>(() =>
    clampDimensions(
      readStoredSize(storageKey, {
        width: defaultWidth,
        height: defaultHeight,
      }),
      minWidth,
      minHeight,
    ),
  );
  const [isMaximized, setIsMaximized] = useState(false);

  // 打开弹窗或浏览器视口缩小时重新钳位，确保弹窗始终完整落在视口内
  useEffect(() => {
    if (!open) return;
    setSize((prev) => clampDimensions(prev, minWidth, minHeight));
    const onWindowResize = () => {
      setSize((prev) => clampDimensions(prev, minWidth, minHeight));
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, [open, minWidth, minHeight]);

  const resetSize = useCallback(() => {
    const next = clampDimensions(
      { width: defaultWidth, height: defaultHeight },
      minWidth,
      minHeight,
    );
    setIsMaximized(false);
    setSize(next);
    writeStoredSize(storageKey, next);
  }, [defaultWidth, defaultHeight, minWidth, minHeight, storageKey]);

  const toggleMaximize = useCallback(() => {
    setIsMaximized((prev) => !prev);
  }, []);

  const startResize = useCallback(
    (edge: ResizeEdge, event: React.PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const { maxWidth, maxHeight } = viewportBounds(minWidth, minHeight);
      const startSize = isMaximized
        ? { width: maxWidth, height: maxHeight }
        : size;
      if (isMaximized) {
        setIsMaximized(false);
      }

      const startX = event.clientX;
      const startY = event.clientY;
      let latest = startSize;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";

      const onMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        let nextWidth = startSize.width;
        let nextHeight = startSize.height;

        // 弹窗水平/垂直居中，单侧拖动变化量乘 2 保证边缘严格贴合鼠标指针
        if (edge === "e" || edge === "se") {
          nextWidth = startSize.width + dx * 2;
        } else if (edge === "w" || edge === "sw") {
          nextWidth = startSize.width - dx * 2;
        }
        if (edge === "s" || edge === "se" || edge === "sw") {
          nextHeight = startSize.height + dy * 2;
        }

        latest = clampDimensions(
          { width: nextWidth, height: nextHeight },
          minWidth,
          minHeight,
        );
        setSize(latest);
      };

      const finish = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        document.body.style.userSelect = prevUserSelect;
        writeStoredSize(storageKey, latest);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [isMaximized, minWidth, minHeight, size, storageKey],
  );

  const sheetStyle: CSSProperties = isMaximized
    ? {
        width: "calc(100vw - 2rem)",
        height: "calc(100vh - 2rem)",
        maxWidth: "calc(100vw - 2rem)",
        maxHeight: "calc(100vh - 2rem)",
      }
    : {
        width: `${size.width}px`,
        height: `${size.height}px`,
        maxWidth: "calc(100vw - 2rem)",
        maxHeight: "calc(100vh - 2rem)",
      };

  return {
    size,
    isMaximized,
    sheetStyle,
    startResize,
    toggleMaximize,
    resetSize,
  };
}

/** 弹窗顶栏一键最大化/还原尺寸按钮 */
export function SheetMaximizeButton({
  isMaximized,
  onToggle,
  disabled = false,
}: {
  isMaximized: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={disabled}
      onClick={onToggle}
      aria-label={isMaximized ? "还原弹窗尺寸" : "最大化弹窗"}
      title={isMaximized ? "还原弹窗尺寸" : "最大化弹窗"}
      className="text-muted-foreground hover:text-foreground"
    >
      {isMaximized ? (
        <Minimize2Icon className="size-3.5" strokeWidth={1.75} />
      ) : (
        <Maximize2Icon className="size-3.5" strokeWidth={1.75} />
      )}
    </Button>
  );
}

/** 弹窗左/右/下边缘与左下/右下角指针缩放热区（含右下角视觉抓手，双击复原默认尺寸） */
export function SheetResizeHandles({
  onStartResize,
  onResetSize,
}: {
  onStartResize: (edge: ResizeEdge, event: React.PointerEvent) => void;
  onResetSize: () => void;
}) {
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="向右拖拽调整弹窗宽度"
        onPointerDown={(e) => onStartResize("e", e)}
        onDoubleClick={onResetSize}
        className="absolute top-3 right-0 bottom-4 z-20 w-2 cursor-ew-resize"
      />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="向左拖拽调整弹窗宽度"
        onPointerDown={(e) => onStartResize("w", e)}
        onDoubleClick={onResetSize}
        className="absolute top-3 bottom-4 left-0 z-20 w-2 cursor-ew-resize"
      />
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="向下拖拽调整弹窗高度"
        onPointerDown={(e) => onStartResize("s", e)}
        onDoubleClick={onResetSize}
        className="absolute right-4 bottom-0 left-4 z-20 h-2 cursor-ns-resize"
      />
      <div
        aria-label="拖拽左下角调整弹窗尺寸"
        onPointerDown={(e) => onStartResize("sw", e)}
        onDoubleClick={onResetSize}
        className="absolute bottom-0 left-0 z-30 size-4 cursor-nesw-resize"
      />
      <div
        aria-label="拖拽右下角调整弹窗尺寸"
        title="拖拽调整弹窗大小，双击恢复默认尺寸"
        onPointerDown={(e) => onStartResize("se", e)}
        onDoubleClick={onResetSize}
        className={cn(
          "group absolute right-0 bottom-0 z-30 flex size-5 cursor-nwse-resize items-end justify-end p-1 text-muted-foreground/55 transition-colors hover:text-foreground",
        )}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
          className="pointer-events-none"
        >
          <path
            d="M9 3.5L3.5 9M9 7L7 9"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </>
  );
}
