"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  BarChart3Icon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  PieChartIcon,
  SlidersHorizontalIcon,
  TrendingUpIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { NativeSelect } from "@/components/ui/select";
import {
  analyzeChartColumns,
  buildChartSeries,
  QUICK_CHART_CARTESIAN_PADDING,
  QUICK_CHART_MAX_POINTS,
  QUICK_CHART_PALETTE,
  serializeQuickChartSvg,
  type QuickChartType,
} from "@/lib/quick-chart";
import type { RowSet } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";

const CHART_WIDTH = 760;
const CHART_HEIGHT = 340;

const CHART_TYPE_ITEMS: {
  value: QuickChartType;
  label: string;
  icon: typeof TrendingUpIcon;
}[] = [
  { value: "line", label: "折线图", icon: TrendingUpIcon },
  { value: "bar", label: "柱状图", icon: BarChart3Icon },
  { value: "pie", label: "饼图", icon: PieChartIcon },
];

/**
 * 将独立 SVG 字符串光栅化为 PNG Blob（2x 清晰度：1520×680）。
 * 传入 `serializeQuickChartSvg` 生成的纯内联颜色与实心背景 SVG，不依赖宿主 CSS。
 */
async function renderSvgToPngBlob(
  svgString: string,
  width: number,
  height: number,
): Promise<Blob> {
  const svgBlob = new Blob([svgString], {
    type: "image/svg+xml;charset=utf-8",
  });
  const url = URL.createObjectURL(svgBlob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("SVG 图像解码失败"));
      img.src = url;
    });

    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建 2D 画布上下文");
    ctx.scale(scale, scale);
    ctx.drawImage(image, 0, 0, width, height);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!pngBlob) throw new Error("PNG 编码失败");
    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 降级方案：直接触发浏览器 / WebView 下载 PNG 文件 */
function downloadPngBlob(blob: Blob, filename = "tiny-sql-chart.png") {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 监听 <html class="dark"> 动态变化（含 system 跟随系统外观） */
function useResolvedDark(theme: "system" | "light" | "dark"): boolean {
  const [domDark, setDomDark] = useState<boolean>(() =>
    typeof document !== "undefined"
      ? document.documentElement.classList.contains("dark")
      : false,
  );

  useEffect(() => {
    if (theme !== "system" || typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setDomDark(root.classList.contains("dark"));
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, [theme]);

  if (theme === "dark") return true;
  if (theme === "light") return false;
  return domDark;
}

/**
 * 查询结果快速图表视图（Apple Charts 风格，FR-264）：
 * - 仅用于 SQL 查询结果集即时切图，不做持久化 Dashboard；
 * - 保留纯内联自包含 SVG 导出契约（浅色 #ffffff / 深色 #1c1c1e，零 CSS 变量与 class）；
 * - 保留原生 checkbox/radio 语义与重复列标识（id (#2) / id (#3)），4 列以上自动收纳进 Popover；
 * - 交互层提供轻量 HTML Hover 数值提示（不写入导出 SVG）。
 */
export function QuickChartPanel({ rowSet }: { rowSet: RowSet }) {
  const theme = useSettingsStore((s) => s.theme);
  const isDark = useResolvedDark(theme);
  const analysis = useMemo(() => analyzeChartColumns(rowSet), [rowSet]);
  const [chartType, setChartType] = useState<QuickChartType>("line");
  const [dimensionColumn, setDimensionColumn] = useState<string>(
    analysis.defaultDimensionKey ?? "",
  );
  const [valueColumns, setValueColumns] = useState<string[]>(
    analysis.defaultValueKeys,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useEffect(() => {
    setDimensionColumn(analysis.defaultDimensionKey ?? "");
    setValueColumns(analysis.defaultValueKeys);
    setStatusMsg(null);
    setHoverIndex(null);
  }, [analysis]);

  const seriesResult = useMemo(() => {
    if (!analysis.chartable) return null;
    return buildChartSeries(rowSet, {
      type: chartType,
      dimensionColumn,
      valueColumns,
      maxPoints: QUICK_CHART_MAX_POINTS,
    });
  }, [analysis.chartable, rowSet, chartType, dimensionColumn, valueColumns]);

  const svgString = useMemo(() => {
    if (!seriesResult) return "";
    return serializeQuickChartSvg(seriesResult, {
      width: CHART_WIDTH,
      height: CHART_HEIGHT,
      dark: isDark,
    });
  }, [seriesResult, isDark]);

  function toggleValueColumn(column: string) {
    setStatusMsg(null);
    if (chartType === "pie") {
      setValueColumns([column]);
      return;
    }
    setValueColumns((prev) =>
      prev.includes(column)
        ? prev.filter((item) => item !== column)
        : [...prev, column],
    );
  }

  function handleCopyPng() {
    if (!svgString) return;
    setStatusMsg(null);
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === "function" &&
      typeof ClipboardItem !== "undefined"
    ) {
      // 同步将 Promise<Blob> 传入 ClipboardItem，保留 WKWebView 用户手势上下文
      const pngPromise = renderSvgToPngBlob(
        svgString,
        CHART_WIDTH,
        CHART_HEIGHT,
      );
      void navigator.clipboard
        .write([new ClipboardItem({ "image/png": pngPromise })])
        .then(() => {
          setStatusMsg("已复制 PNG 到剪贴板");
        })
        .catch(() => {
          void pngPromise
            .then((blob) => {
              downloadPngBlob(blob);
              setStatusMsg("剪贴板不可用，已自动下载 PNG");
            })
            .catch(() => {
              setStatusMsg("导出 PNG 失败");
            });
        });
      return;
    }

    void renderSvgToPngBlob(svgString, CHART_WIDTH, CHART_HEIGHT)
      .then((blob) => {
        downloadPngBlob(blob);
        setStatusMsg("当前环境不支持剪贴板写图，已下载 PNG");
      })
      .catch(() => {
        setStatusMsg("导出 PNG 失败");
      });
  }

  function handleDownloadPng() {
    if (!svgString) return;
    setStatusMsg(null);
    void renderSvgToPngBlob(svgString, CHART_WIDTH, CHART_HEIGHT)
      .then((blob) => {
        downloadPngBlob(blob);
        setStatusMsg("已下载 PNG");
      })
      .catch(() => {
        setStatusMsg("导出 PNG 失败");
      });
  }

  /** 根据鼠标相对 SVG 画布横向位置计算悬停数据点索引（仅用于交互层 HTML Tooltip） */
  function handleCanvasPointerMove(e: React.MouseEvent<HTMLDivElement>) {
    if (
      !seriesResult ||
      seriesResult.error ||
      seriesResult.type === "pie" ||
      seriesResult.labels.length === 0
    ) {
      setHoverIndex(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * CHART_WIDTH;
    const plotLeft = QUICK_CHART_CARTESIAN_PADDING.left;
    const plotW =
      CHART_WIDTH -
      QUICK_CHART_CARTESIAN_PADDING.left -
      QUICK_CHART_CARTESIAN_PADDING.right;
    if (svgX < plotLeft - 8 || svgX > plotLeft + plotW + 8) {
      setHoverIndex(null);
      return;
    }
    const count = seriesResult.labels.length;
    const clampedRatio = Math.max(0, Math.min(1, (svgX - plotLeft) / plotW));
    const idx =
      seriesResult.type === "bar"
        ? Math.min(count - 1, Math.floor(clampedRatio * count))
        : count === 1
          ? 0
          : Math.round(clampedRatio * (count - 1));
    setHoverIndex(idx);
  }

  if (!analysis.chartable) {
    return (
      <div className="flex h-full items-center justify-center bg-sidebar/30 p-6 text-xs text-muted-foreground">
        {analysis.reason ?? "当前结果集暂无可用于绘图的数值列"}
      </div>
    );
  }

  const usePopoverForValues = analysis.numericColumnInfos.length > 4;
  const activeValueCount =
    chartType === "pie"
      ? valueColumns[0]
        ? 1
        : 0
      : valueColumns.length;

  /** 渲染单个数值列勾选控件（保留原生 input checkbox/radio 语义以兼容无障碍与单测） */
  function renderValueOption(
    col: (typeof analysis.numericColumnInfos)[number],
    idx: number,
    inPopover: boolean,
  ) {
    const checked =
      chartType === "pie"
        ? valueColumns[0] === col.key
        : valueColumns.includes(col.key);
    const seriesIndex =
      chartType === "pie"
        ? 0
        : valueColumns.indexOf(col.key);
    const swatch =
      QUICK_CHART_PALETTE[
        (seriesIndex >= 0 ? seriesIndex : idx) % QUICK_CHART_PALETTE.length
      ];

    return (
      <label
        key={col.key}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 transition-colors select-none",
          inPopover
            ? "flex w-full rounded-lg px-2 py-1.5 text-xs hover:bg-accent"
            : cn(
                "h-6 rounded-full border px-2 text-[11px] font-medium",
                checked
                  ? "border-border bg-card text-foreground shadow-2xs"
                  : "border-transparent bg-muted/70 text-muted-foreground hover:bg-muted",
              ),
        )}
      >
        <input
          type={chartType === "pie" ? "radio" : "checkbox"}
          name="quick-chart-value-col"
          checked={checked}
          onChange={() => toggleValueColumn(col.key)}
          className="size-3.5 accent-primary"
        />
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: swatch, opacity: checked ? 1 : 0.35 }}
        />
        <span className="truncate font-mono">{col.label}</span>
      </label>
    );
  }

  const hoverLeftPercent =
    hoverIndex !== null &&
    seriesResult &&
    seriesResult.type !== "pie" &&
    seriesResult.labels.length > 0
      ? (() => {
          const plotLeft = QUICK_CHART_CARTESIAN_PADDING.left;
          const plotW =
            CHART_WIDTH -
            QUICK_CHART_CARTESIAN_PADDING.left -
            QUICK_CHART_CARTESIAN_PADDING.right;
          const count = seriesResult.labels.length;
          const x =
            seriesResult.type === "bar"
              ? plotLeft + (hoverIndex + 0.5) * (plotW / count)
              : count === 1
                ? plotLeft + plotW / 2
                : plotLeft + (hoverIndex / (count - 1)) * plotW;
          return (x / CHART_WIDTH) * 100;
        })()
      : null;

  return (
    <div
      data-slot="quick-chart-panel"
      className="flex h-full flex-col overflow-hidden bg-sidebar/30"
    >
      {/* 顶部控制栏：图表类型分段器 + 维度列 + 指标列 + 导出动作 */}
      <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-sidebar/65 px-3 py-2 text-xs">
        <div
          role="group"
          aria-label="图表类型"
          className="inline-flex items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
        >
          {CHART_TYPE_ITEMS.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              onClick={() => {
                setChartType(value);
                setStatusMsg(null);
                setHoverIndex(null);
              }}
              aria-pressed={chartType === value}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-all",
                chartType === value
                  ? "bg-background text-foreground shadow-xs dark:bg-card"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3" strokeWidth={1.75} />
              {label}
            </button>
          ))}
        </div>

        <label className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span>维度</span>
          <NativeSelect
            sizeVariant="sm"
            aria-label="图表维度列"
            value={dimensionColumn}
            onChange={(e) => {
              setDimensionColumn(e.target.value);
              setStatusMsg(null);
            }}
            className="h-6 font-mono text-xs"
          >
            {analysis.dimensionColumnCandidates.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        {/* 数值列选择：<=4 列直接展示彩色胶囊，>4 列收纳进 Popover */}
        {usePopoverForValues ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" size="xs" className="gap-1">
                <SlidersHorizontalIcon className="size-3" strokeWidth={1.75} />
                <span>
                  {chartType === "pie" ? "指标列" : "数值列"}（{activeValueCount}/
                  {analysis.numericColumnInfos.length}）
                </span>
                <ChevronDownIcon className="size-3 opacity-70" strokeWidth={1.75} />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-60 p-2">
              <p className="mb-1.5 px-2 text-[11px] font-medium text-muted-foreground">
                {chartType === "pie"
                  ? "选择 1 个数值列绘制环形占比"
                  : "勾选要对比绘制的数值列"}
              </p>
              <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
                {analysis.numericColumnInfos.map((col, idx) =>
                  renderValueOption(col, idx, true),
                )}
              </div>
            </PopoverContent>
          </Popover>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">
              {chartType === "pie" ? "数值" : "指标"}
            </span>
            {analysis.numericColumnInfos.map((col, idx) =>
              renderValueOption(col, idx, false),
            )}
          </div>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {seriesResult?.truncated && (
            <Badge variant="warning" size="xs" className="tabular-nums">
              <AlertTriangleIcon className="size-2.5" strokeWidth={2} />
              仅绘制前 {seriesResult.maxPoints} / {seriesResult.totalRows} 行
            </Badge>
          )}
          {statusMsg && (
            <span className="text-[11px] text-muted-foreground">
              {statusMsg}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={handleCopyPng}
            disabled={!seriesResult || !!seriesResult.error}
          >
            <CopyIcon className="size-3" strokeWidth={1.75} />
            复制 PNG
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={handleDownloadPng}
            disabled={!seriesResult || !!seriesResult.error}
            aria-label="下载 PNG"
            title="下载 2x 高清 PNG"
          >
            <DownloadIcon className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      {/* 图表主卡片表面（浅色 #FFFFFF / 暗色 #1c1c1e，严格经 .dark 控制） */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        {seriesResult?.error ? (
          <div className="flex max-w-md items-center gap-2 rounded-xl border border-warning/30 bg-warning-subtle/60 px-4 py-3 text-xs text-warning-foreground">
            <AlertTriangleIcon className="size-4 shrink-0" strokeWidth={1.75} />
            <span>{seriesResult.error}</span>
          </div>
        ) : (
          <div className="w-full max-w-[820px] rounded-2xl border border-border bg-[#FFFFFF] p-3 shadow-xs dark:bg-[#1c1c1e]">
            <div
              className="relative w-full select-none [&_svg]:block [&_svg]:h-auto [&_svg]:w-full"
              onMouseMove={handleCanvasPointerMove}
              onMouseLeave={() => setHoverIndex(null)}
            >
              <div
                // eslint-disable-next-line react/no-danger -- svgString 由 serializeQuickChartSvg 转义并构造
                dangerouslySetInnerHTML={{ __html: svgString }}
              />

              {/* 交互层轻量 Hover 数值参考线与悬浮卡（不写入导出 SVG） */}
              {hoverIndex !== null &&
                hoverLeftPercent !== null &&
                seriesResult &&
                !seriesResult.error && (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-[11%] bottom-[16%] w-px bg-primary-accent/45"
                      style={{ left: `${hoverLeftPercent}%` }}
                    />
                    <div
                      className={cn(
                        "surface-frosted pointer-events-none absolute top-3 z-20 min-w-32 rounded-xl border border-border px-2.5 py-1.5 text-[11px] shadow-lg",
                        hoverLeftPercent > 62
                          ? "-translate-x-[calc(100%+10px)]"
                          : "translate-x-2.5",
                      )}
                      style={{ left: `${hoverLeftPercent}%` }}
                    >
                      <p className="mb-1 truncate font-mono font-semibold text-foreground">
                        {seriesResult.labels[hoverIndex]}
                      </p>
                      <div className="flex flex-col gap-0.5">
                        {seriesResult.series.map((s, sIdx) => {
                          const v = s.values[hoverIndex];
                          const color =
                            QUICK_CHART_PALETTE[
                              sIdx % QUICK_CHART_PALETTE.length
                            ];
                          return (
                            <div
                              key={`${sIdx}-${s.name}`}
                              className="flex items-center justify-between gap-3"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
                                <span
                                  className="size-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: color }}
                                />
                                <span className="truncate">{s.name}</span>
                              </span>
                              <span className="font-mono font-medium text-foreground tabular-nums">
                                {v === null || v === undefined ? "NULL" : v}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
