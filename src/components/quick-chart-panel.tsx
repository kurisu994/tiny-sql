"use client";

import { useEffect, useMemo, useState } from "react";
import { CopyIcon, DownloadIcon } from "lucide-react";

import {
  analyzeChartColumns,
  buildChartSeries,
  QUICK_CHART_MAX_POINTS,
  serializeQuickChartSvg,
  type QuickChartType,
} from "@/lib/quick-chart";
import type { RowSet } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";

const CHART_WIDTH = 760;
const CHART_HEIGHT = 340;

const CHART_TYPE_LABELS: { value: QuickChartType; label: string }[] = [
  { value: "line", label: "折线图" },
  { value: "bar", label: "柱状图" },
  { value: "pie", label: "饼图" },
];

/**
 * 将独立 SVG 字符串光栅化为 PNG Blob（2x 清晰度）。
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

/**
 * 查询结果快速图表视图（FR-264）：
 * 仅用于 SQL 查询结果集即时切图，不做持久化 Dashboard。
 */
export function QuickChartPanel({ rowSet }: { rowSet: RowSet }) {
  const theme = useSettingsStore((s) => s.theme);
  const analysis = useMemo(() => analyzeChartColumns(rowSet), [rowSet]);
  const [chartType, setChartType] = useState<QuickChartType>("line");
  const [dimensionColumn, setDimensionColumn] = useState<string>(
    analysis.defaultDimensionKey ?? "",
  );
  const [valueColumns, setValueColumns] = useState<string[]>(
    analysis.defaultValueKeys,
  );
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setDimensionColumn(analysis.defaultDimensionKey ?? "");
    setValueColumns(analysis.defaultValueKeys);
    setStatusMsg(null);
  }, [analysis]);

  const isDark = useMemo(() => {
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return (
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark")
    );
  }, [theme]);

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

  if (!analysis.chartable) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-neutral-500">
        {analysis.reason ?? "当前结果集暂无可用于绘图的数值列"}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 图表控制栏 */}
      <div className="flex flex-wrap items-center gap-3 border-b border-neutral-100 px-3 py-2 text-xs dark:border-neutral-800">
        <div className="flex overflow-hidden rounded border border-neutral-300 dark:border-neutral-700">
          {CHART_TYPE_LABELS.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => {
                setChartType(item.value);
                setStatusMsg(null);
              }}
              className={cn(
                "px-2.5 py-1 text-xs",
                chartType === item.value
                  ? "bg-blue-600 font-medium text-white"
                  : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-1.5 text-neutral-600 dark:text-neutral-300">
          <span>维度列</span>
          <select
            aria-label="图表维度列"
            value={dimensionColumn}
            onChange={(e) => {
              setDimensionColumn(e.target.value);
              setStatusMsg(null);
            }}
            className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
          >
            {analysis.dimensionColumnCandidates.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-neutral-600 dark:text-neutral-300">
            {chartType === "pie" ? "数值列（单选）" : "数值列"}
          </span>
          {analysis.numericColumnInfos.map((col) => {
            const checked =
              chartType === "pie"
                ? valueColumns[0] === col.key
                : valueColumns.includes(col.key);
            return (
              <label
                key={col.key}
                className="flex cursor-pointer items-center gap-1 text-neutral-700 dark:text-neutral-200"
              >
                <input
                  type={chartType === "pie" ? "radio" : "checkbox"}
                  name="quick-chart-value-col"
                  checked={checked}
                  onChange={() => toggleValueColumn(col.key)}
                  className="accent-blue-600"
                />
                <span>{col.label}</span>
              </label>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {seriesResult?.truncated && (
            <span className="text-amber-600 dark:text-amber-400">
              仅绘制前 {seriesResult.maxPoints} / {seriesResult.totalRows} 行
            </span>
          )}
          {statusMsg && (
            <span className="text-neutral-500 dark:text-neutral-400">
              {statusMsg}
            </span>
          )}
          <button
            type="button"
            onClick={handleCopyPng}
            disabled={!seriesResult || !!seriesResult.error}
            className="flex items-center gap-1 rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
          >
            <CopyIcon className="size-3.5" />
            复制 PNG
          </button>
          <button
            type="button"
            onClick={handleDownloadPng}
            disabled={!seriesResult || !!seriesResult.error}
            aria-label="下载 PNG"
            title="下载 PNG"
            className="flex items-center gap-1 rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
          >
            <DownloadIcon className="size-3.5" />
          </button>
        </div>
      </div>

      {/* 图表主渲染区 */}
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {seriesResult?.error ? (
          <div className="flex h-full items-center justify-center text-sm text-amber-600 dark:text-amber-400">
            {seriesResult.error}
          </div>
        ) : (
          <div
            className="flex min-h-full items-center justify-center"
            // eslint-disable-next-line react/no-danger -- svgString 由 serializeQuickChartSvg 转义并构造
            dangerouslySetInnerHTML={{ __html: svgString }}
          />
        )}
      </div>
    </div>
  );
}
