// 查询结果一键快速看图（Quick Chart，FR-264）
//
// 纯前端列类型识别、序列构建与独立 SVG 序列化：
// - 不做持久化 Dashboard，仅服务 SQL 查询结果工具栏即时切图
// - 导出 PNG 前生成的 SVG 字符串仅使用显式 Hex/RGB 颜色、系统字体与实心背景，
//   不依赖 Tailwind class 或 CSS 变量 var(--...)，保证 WKWebView 离屏光栅化一致。

import type { RowSet } from "@/lib/tauri-api";

export type QuickChartType = "line" | "bar" | "pie";

/** 仅含单列数值时使用的虚拟行号维度标识（展示为 #1..#N） */
export const ROW_INDEX_DIMENSION = "__tiny_sql_row_index__";

const COLUMN_KEY_PREFIX = "__tiny_sql_col__:";

/** 数值列识别最多采样的非空行数 */
export const QUICK_CHART_SAMPLE_LIMIT = 500;

/** 默认最多绘制的数据点数 */
export const QUICK_CHART_MAX_POINTS = 200;

/** 显式配色表（纯 Hex，禁止 var(--...)） */
export const QUICK_CHART_PALETTE = [
  "#2563eb", // blue-600
  "#16a34a", // green-600
  "#ea580c", // orange-600
  "#9333ea", // purple-600
  "#0891b2", // cyan-600
  "#dc2626", // red-600
  "#ca8a04", // yellow-600
  "#db2777", // pink-600
] as const;

/** 基于列索引的唯一列信息（防止 JOIN 同名列冲突） */
export interface ChartColumnInfo {
  /** 唯一列标识，含列索引 */
  key: string;
  /** 0 起列索引 */
  index: number;
  /** 原始列名 */
  name: string;
  /** 展示名：同名列附带列序号（如 id (#2)） */
  label: string;
  isNumeric: boolean;
  isDateTime: boolean;
}

export interface ChartDimensionCandidate {
  key: string;
  label: string;
}

export interface ChartColumnAnalysis {
  /** 按列索引排列的全部列描述 */
  columns: ChartColumnInfo[];
  /** 全部可绘图的数值列描述（唯一 key） */
  numericColumnInfos: ChartColumnInfo[];
  /** 全部可绘图的数值列名 */
  numericColumns: string[];
  /** 所有非数值列名（时间/日期列优先排在前面） */
  nonNumericColumns: string[];
  /** 自动选出的默认维度列 key；单数值列时为 ROW_INDEX_DIMENSION */
  defaultDimensionKey: string | null;
  /** 自动选出的默认维度列名；单数值列时为 ROW_INDEX_DIMENSION */
  defaultDimensionColumn: string | null;
  /** 唯一 key 的可选维度列表（供 UI 渲染与去重） */
  dimensionColumnCandidates: ChartDimensionCandidate[];
  /** 可选维度列名（含 ROW_INDEX_DIMENSION 供单数值列回退） */
  dimensionCandidates: string[];
  /** 自动选出的默认数值列 key */
  defaultValueKeys: string[];
  /** 自动选出的默认数值列名 */
  defaultValueColumns: string[];
  /** 是否使用行号 #1..#N 作为默认维度 */
  usesRowIndexDimension: boolean;
  /** 是否可用于绘图 */
  chartable: boolean;
  /** 不可绘图时的说明 */
  reason: string | null;
}

export interface BuildChartSeriesConfig {
  type: QuickChartType;
  /** 维度列标识：支持唯一 key（encodeChartColumnKey）、原始列名或 ROW_INDEX_DIMENSION */
  dimensionColumn: string;
  /** 数值列标识列表：支持唯一 key（encodeChartColumnKey）或原始列名 */
  valueColumns: string[];
  maxPoints?: number;
}

export interface ChartSeriesItem {
  name: string;
  values: (number | null)[];
}

export interface ChartSeriesResult {
  type: QuickChartType;
  labels: string[];
  series: ChartSeriesItem[];
  truncated: boolean;
  totalRows: number;
  maxPoints: number;
  error: string | null;
}

export interface QuickChartSvgOptions {
  width?: number;
  height?: number;
  dark?: boolean;
}

/** 编码带列索引的唯一列标识 */
export function encodeChartColumnKey(index: number, name: string): string {
  return `${COLUMN_KEY_PREFIX}${index}:${name}`;
}

/** 解析带列索引的唯一列标识；非编码标识返回 null */
export function decodeChartColumnKey(
  value: string,
): { index: number; name: string } | null {
  if (!value.startsWith(COLUMN_KEY_PREFIX)) return null;
  const rest = value.slice(COLUMN_KEY_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  const index = Number(rest.slice(0, sep));
  if (!Number.isInteger(index) || index < 0) return null;
  return { index, name: rest.slice(sep + 1) };
}

const DATE_NAME_HINT =
  /(?:^|_)(date|time|day|month|year|week|dt|ts|created|updated|timestamp)(?:$|_)|_at$/i;

const DATE_VALUE_PATTERNS = [
  // ISO 日期 / 日期时间：2026-01-02 或 2026-01-02T12:34:56Z
  /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/,
  // 斜杠日期：2026/01/02
  /^\d{4}\/\d{2}\/\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/,
  // 纯时间：12:34 或 12:34:56
  /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/,
  // 年月：2026-01
  /^\d{4}-\d{2}$/,
];

function collectColumnSamples(
  rows: (string | null)[][],
  colIndex: number,
  limit: number,
): string[] {
  const samples: string[] = [];
  for (let i = 0; i < rows.length && samples.length < limit; i += 1) {
    const raw = rows[i]?.[colIndex];
    if (raw === null || raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    samples.push(trimmed);
  }
  return samples;
}

function isNumericSampleList(samples: string[]): boolean {
  if (samples.length === 0) return false;
  return samples.every((value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed);
  });
}

function isLikelyDateTimeColumn(name: string, samples: string[]): boolean {
  if (samples.length === 0) return false;
  const allDateValues = samples.every((value) =>
    DATE_VALUE_PATTERNS.some((pattern) => pattern.test(value)),
  );
  if (allDateValues) return true;
  if (DATE_NAME_HINT.test(name)) {
    return samples.some((value) =>
      DATE_VALUE_PATTERNS.some((pattern) => pattern.test(value)),
    );
  }
  return false;
}

function countColumnNames(columns: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of columns) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/**
 * 自动识别结果集中的数值列与维度列（FR-264）。
 *
 * 规则：
 * - 采样最多 500 条非空行，所有非空样本均满足 `Number.isFinite(Number(trimmed))` 视为数值列
 * - 按列索引生成唯一 `key`，避免 JOIN 返回同名列（如 `["id", "id"]`）时错位或 React key 重复
 * - 优先选择第一个非数值列作为维度列（日期/时间列优先，其次文本列）
 * - 若全为数值列且列数 >= 2，取第 1 列为维度列、其余作数值列
 * - 若只有 1 列数值列，使用行号 `#1..#N` 作为维度
 */
export function analyzeChartColumns(rowSet: RowSet): ChartColumnAnalysis {
  const columns = rowSet.columns;
  if (columns.length === 0 || rowSet.rows.length === 0) {
    return {
      columns: [],
      numericColumnInfos: [],
      numericColumns: [],
      nonNumericColumns: [],
      defaultDimensionKey: null,
      defaultDimensionColumn: null,
      dimensionColumnCandidates: [],
      dimensionCandidates: [],
      defaultValueKeys: [],
      defaultValueColumns: [],
      usesRowIndexDimension: false,
      chartable: false,
      reason: "当前结果集暂无可用于绘图的数值列",
    };
  }

  const nameCounts = countColumnNames(columns);
  const allInfos: ChartColumnInfo[] = [];
  const numericInfos: ChartColumnInfo[] = [];
  const dateTimeInfos: ChartColumnInfo[] = [];
  const textInfos: ChartColumnInfo[] = [];

  for (let colIndex = 0; colIndex < columns.length; colIndex += 1) {
    const name = columns[colIndex] ?? `col_${colIndex + 1}`;
    const hasDuplicate = (nameCounts.get(name) ?? 0) > 1;
    const label = hasDuplicate ? `${name} (#${colIndex + 1})` : name;
    const key = encodeChartColumnKey(colIndex, name);
    const samples = collectColumnSamples(
      rowSet.rows,
      colIndex,
      QUICK_CHART_SAMPLE_LIMIT,
    );
    const isNumeric = isNumericSampleList(samples);
    const isDateTime = !isNumeric && isLikelyDateTimeColumn(name, samples);
    const info: ChartColumnInfo = {
      key,
      index: colIndex,
      name,
      label,
      isNumeric,
      isDateTime,
    };
    allInfos.push(info);
    if (isNumeric) {
      numericInfos.push(info);
    } else if (isDateTime) {
      dateTimeInfos.push(info);
    } else {
      textInfos.push(info);
    }
  }

  const orderedNonNumericInfos = [...dateTimeInfos, ...textInfos];

  if (numericInfos.length === 0) {
    return {
      columns: allInfos,
      numericColumnInfos: [],
      numericColumns: [],
      nonNumericColumns: orderedNonNumericInfos.map((c) => c.name),
      defaultDimensionKey: null,
      defaultDimensionColumn: null,
      dimensionColumnCandidates: orderedNonNumericInfos.map((c) => ({
        key: c.key,
        label: c.label,
      })),
      dimensionCandidates: orderedNonNumericInfos.map((c) => c.name),
      defaultValueKeys: [],
      defaultValueColumns: [],
      usesRowIndexDimension: false,
      chartable: false,
      reason: "当前结果集暂无可用于绘图的数值列",
    };
  }

  if (orderedNonNumericInfos.length > 0) {
    const defaultDim = orderedNonNumericInfos[0];
    const dimCandidates = [
      ...orderedNonNumericInfos,
      ...numericInfos,
    ];
    return {
      columns: allInfos,
      numericColumnInfos: numericInfos,
      numericColumns: numericInfos.map((c) => c.name),
      nonNumericColumns: orderedNonNumericInfos.map((c) => c.name),
      defaultDimensionKey: defaultDim?.key ?? null,
      defaultDimensionColumn: defaultDim?.name ?? null,
      dimensionColumnCandidates: [
        ...dimCandidates.map((c) => ({ key: c.key, label: c.label })),
        { key: ROW_INDEX_DIMENSION, label: dimensionLabel(ROW_INDEX_DIMENSION) },
      ],
      dimensionCandidates: [
        ...dimCandidates.map((c) => c.name),
        ROW_INDEX_DIMENSION,
      ],
      defaultValueKeys: numericInfos.map((c) => c.key),
      defaultValueColumns: numericInfos.map((c) => c.name),
      usesRowIndexDimension: false,
      chartable: true,
      reason: null,
    };
  }

  if (allInfos.length >= 2 && numericInfos.length >= 2) {
    const firstInfo = allInfos[0];
    const restNumeric = numericInfos.filter((c) => c.index !== firstInfo.index);
    const defaultVals = restNumeric.length > 0 ? restNumeric : [numericInfos[0]];
    return {
      columns: allInfos,
      numericColumnInfos: numericInfos,
      numericColumns: numericInfos.map((c) => c.name),
      nonNumericColumns: [],
      defaultDimensionKey: firstInfo.key,
      defaultDimensionColumn: firstInfo.name,
      dimensionColumnCandidates: [
        ...allInfos.map((c) => ({ key: c.key, label: c.label })),
        { key: ROW_INDEX_DIMENSION, label: dimensionLabel(ROW_INDEX_DIMENSION) },
      ],
      dimensionCandidates: [
        ...allInfos.map((c) => c.name),
        ROW_INDEX_DIMENSION,
      ],
      defaultValueKeys: defaultVals.map((c) => c.key),
      defaultValueColumns: defaultVals.map((c) => c.name),
      usesRowIndexDimension: false,
      chartable: true,
      reason: null,
    };
  }

  // 单列数值：使用虚拟行号 #1..#N 作维度
  return {
    columns: allInfos,
    numericColumnInfos: numericInfos,
    numericColumns: numericInfos.map((c) => c.name),
    nonNumericColumns: [],
    defaultDimensionKey: ROW_INDEX_DIMENSION,
    defaultDimensionColumn: ROW_INDEX_DIMENSION,
    dimensionColumnCandidates: [
      { key: ROW_INDEX_DIMENSION, label: dimensionLabel(ROW_INDEX_DIMENSION) },
    ],
    dimensionCandidates: [ROW_INDEX_DIMENSION],
    defaultValueKeys: [numericInfos[0].key],
    defaultValueColumns: [numericInfos[0].name],
    usesRowIndexDimension: true,
    chartable: true,
    reason: null,
  };
}

/** 维度列显示名称 */
export function dimensionLabel(column: string): string {
  if (column === ROW_INDEX_DIMENSION) return "行号 (#1..#N)";
  const decoded = decodeChartColumnKey(column);
  return decoded ? decoded.name : column;
}

function resolveColumnIndex(
  columns: string[],
  ref: string,
  usedIndices?: Set<number>,
): number {
  const decoded = decodeChartColumnKey(ref);
  if (decoded) {
    if (
      decoded.index >= 0 &&
      decoded.index < columns.length &&
      columns[decoded.index] === decoded.name
    ) {
      return decoded.index;
    }
    return -1;
  }
  for (let i = 0; i < columns.length; i += 1) {
    if (columns[i] === ref && (!usedIndices || !usedIndices.has(i))) {
      return i;
    }
  }
  return columns.indexOf(ref);
}

/**
 * 构建图表序列数据（默认最多 200 个点，超限标记 truncated）。
 * 支持按唯一列 key 或原始列名解析；饼图取单个数值列且要求非负。
 */
export function buildChartSeries(
  rowSet: RowSet,
  config: BuildChartSeriesConfig,
): ChartSeriesResult {
  const maxPoints = Math.max(1, config.maxPoints ?? QUICK_CHART_MAX_POINTS);
  const totalRows = rowSet.rows.length;
  const truncated = totalRows > maxPoints;
  const slicedRows = truncated ? rowSet.rows.slice(0, maxPoints) : rowSet.rows;

  const nameCounts = countColumnNames(rowSet.columns);
  const usedIndices = new Set<number>();
  const resolvedValueIndices: { colIndex: number; label: string }[] = [];

  for (const ref of config.valueColumns) {
    const colIndex = resolveColumnIndex(rowSet.columns, ref, usedIndices);
    if (colIndex < 0) continue;
    usedIndices.add(colIndex);
    const name = rowSet.columns[colIndex] ?? `col_${colIndex + 1}`;
    const hasDuplicate = (nameCounts.get(name) ?? 0) > 1;
    resolvedValueIndices.push({
      colIndex,
      label: hasDuplicate ? `${name} (#${colIndex + 1})` : name,
    });
  }

  if (resolvedValueIndices.length === 0) {
    return {
      type: config.type,
      labels: [],
      series: [],
      truncated,
      totalRows,
      maxPoints,
      error: "请至少选择一个数值列",
    };
  }

  const useRowIndex =
    config.dimensionColumn === ROW_INDEX_DIMENSION ||
    (config.dimensionColumn === "#" && !rowSet.columns.includes("#"));
  const dimIndex = useRowIndex
    ? -1
    : resolveColumnIndex(rowSet.columns, config.dimensionColumn);
  if (!useRowIndex && dimIndex < 0) {
    return {
      type: config.type,
      labels: [],
      series: [],
      truncated,
      totalRows,
      maxPoints,
      error: "所选维度列不存在",
    };
  }

  const labels = slicedRows.map((row, rowIndex) => {
    if (useRowIndex) return `#${rowIndex + 1}`;
    const cell = row[dimIndex];
    return cell === null || cell === undefined ? "NULL" : cell;
  });

  const targetColumns =
    config.type === "pie"
      ? [resolvedValueIndices[0]]
      : resolvedValueIndices;

  const series: ChartSeriesItem[] = targetColumns.map(({ colIndex, label }) => {
    const values = slicedRows.map((row) => {
      const raw = row[colIndex];
      if (raw === null || raw === undefined) return null;
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : null;
    });
    return { name: label, values };
  });

  if (config.type === "pie") {
    const pieValues = series[0]?.values ?? [];
    const hasNegative = pieValues.some((v) => v !== null && v < 0);
    if (hasNegative) {
      return {
        type: config.type,
        labels,
        series: [],
        truncated,
        totalRows,
        maxPoints,
        error: "饼图仅支持非负数值，当前列包含负数",
      };
    }
    const positiveSum = pieValues.reduce<number>(
      (acc, v) => acc + (v !== null && v > 0 ? v : 0),
      0,
    );
    if (positiveSum <= 0) {
      return {
        type: config.type,
        labels,
        series: [],
        truncated,
        totalRows,
        maxPoints,
        error: "当前列没有大于 0 的数值，无法绘制饼图",
      };
    }
  }

  return {
    type: config.type,
    labels,
    series,
    truncated,
    totalRows,
    maxPoints,
    error: null,
  };
}

/** XML 1.0 非法控制字符（不含 \t \n \r），需在转义前剥离以防 DOMParser / SVG 解码失败 */
const INVALID_XML_CONTROL_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML_CONTROL_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatAxisNumber(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(value) >= 10_000) {
    return `${(value / 1_000).toFixed(1)}k`;
  }
  if (Number.isInteger(value)) return String(value);
  return Number(value.toFixed(2)).toString();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

/**
 * 构造完全独立的 SVG 字符串（FR-264）：
 * - 显式内联 RGB/Hex 颜色
 * - 显式系统字体族
 * - 实心背景 `<rect>`
 * - 严禁使用 Tailwind class 或 `var(--...)` CSS 变量
 */
export function serializeQuickChartSvg(
  result: ChartSeriesResult,
  options: QuickChartSvgOptions = {},
): string {
  const width = options.width ?? 760;
  const height = options.height ?? 360;
  const dark = options.dark ?? false;

  const bg = dark ? "#0f172a" : "#ffffff";
  const fg = dark ? "#e2e8f0" : "#1e293b";
  const muted = dark ? "#94a3b8" : "#64748b";
  const gridColor = dark ? "#1e293b" : "#e2e8f0";
  const axisColor = dark ? "#475569" : "#94a3b8";
  const fontFamily =
    "-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif";

  const elements: string[] = [];
  elements.push(
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`,
  );

  if (result.error || result.labels.length === 0 || result.series.length === 0) {
    const msg = result.error ?? "暂无数据";
    elements.push(
      `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" font-family="${fontFamily}" font-size="13" fill="${muted}">${escapeXml(msg)}</text>`,
    );
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${elements.join("")}</svg>`;
  }

  if (result.type === "pie") {
    renderPieSvg(elements, result, {
      width,
      height,
      fg,
      muted,
      bg,
      fontFamily,
    });
  } else {
    renderCartesianSvg(elements, result, {
      width,
      height,
      fg,
      muted,
      gridColor,
      axisColor,
      fontFamily,
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${elements.join("")}</svg>`;
}

function renderCartesianSvg(
  elements: string[],
  result: ChartSeriesResult,
  theme: {
    width: number;
    height: number;
    fg: string;
    muted: string;
    gridColor: string;
    axisColor: string;
    fontFamily: string;
  },
) {
  const { width, height, fg, muted, gridColor, axisColor, fontFamily } = theme;
  const padLeft = 64;
  const padRight = 24;
  const padTop = 36;
  const padBottom = 54;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);

  // 图例（顶部一行）
  let legendX = padLeft;
  for (let sIdx = 0; sIdx < result.series.length; sIdx += 1) {
    const item = result.series[sIdx];
    const color = QUICK_CHART_PALETTE[sIdx % QUICK_CHART_PALETTE.length];
    const label = truncateText(item.name, 18);
    elements.push(
      `<rect x="${legendX}" y="11" width="10" height="10" rx="2" fill="${color}" />`,
    );
    elements.push(
      `<text x="${legendX + 15}" y="20" font-family="${fontFamily}" font-size="11" fill="${fg}">${escapeXml(label)}</text>`,
    );
    legendX += 28 + label.length * 7;
    if (legendX > width - 80) break;
  }

  const allNumbers = result.series.flatMap((s) =>
    s.values.filter((v): v is number => v !== null),
  );
  let minVal = allNumbers.length > 0 ? Math.min(...allNumbers) : 0;
  let maxVal = allNumbers.length > 0 ? Math.max(...allNumbers) : 1;

  if (result.type === "bar") {
    minVal = Math.min(0, minVal);
    maxVal = Math.max(0, maxVal);
  }
  if (minVal === maxVal) {
    if (minVal === 0) {
      maxVal = 1;
    } else {
      const delta = Math.abs(minVal) * 0.1 || 1;
      minVal -= delta;
      maxVal += delta;
    }
  }

  const yOf = (val: number) =>
    padTop + plotH - ((val - minVal) / (maxVal - minVal)) * plotH;

  // 水平网格线 + Y 轴刻度
  const tickCount = 4;
  for (let t = 0; t <= tickCount; t += 1) {
    const ratio = t / tickCount;
    const val = minVal + (maxVal - minVal) * ratio;
    const y = yOf(val);
    elements.push(
      `<line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${padLeft + plotW}" y2="${y.toFixed(1)}" stroke="${gridColor}" stroke-width="1" />`,
    );
    elements.push(
      `<text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="${fontFamily}" font-size="10" fill="${muted}">${escapeXml(formatAxisNumber(val))}</text>`,
    );
  }

  // 坐标轴线
  const baselineY = yOf(Math.min(Math.max(0, minVal), maxVal));
  elements.push(
    `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="${axisColor}" stroke-width="1" />`,
  );
  elements.push(
    `<line x1="${padLeft}" y1="${baselineY.toFixed(1)}" x2="${padLeft + plotW}" y2="${baselineY.toFixed(1)}" stroke="${axisColor}" stroke-width="1" />`,
  );

  const count = result.labels.length;
  const stepX = plotW / Math.max(1, count);

  if (result.type === "bar") {
    const seriesCount = result.series.length;
    const groupWidth = Math.max(4, stepX * 0.72);
    const barWidth = Math.max(2, groupWidth / Math.max(1, seriesCount));
    for (let i = 0; i < count; i += 1) {
      const groupLeft = padLeft + i * stepX + (stepX - groupWidth) / 2;
      for (let sIdx = 0; sIdx < seriesCount; sIdx += 1) {
        const val = result.series[sIdx]?.values[i];
        if (val === null || val === undefined) continue;
        const color = QUICK_CHART_PALETTE[sIdx % QUICK_CHART_PALETTE.length];
        const valY = yOf(val);
        const top = Math.min(valY, baselineY);
        const barH = Math.max(1, Math.abs(baselineY - valY));
        const x = groupLeft + sIdx * barWidth;
        elements.push(
          `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${Math.max(1.5, barWidth - 1).toFixed(1)}" height="${barH.toFixed(1)}" rx="1" fill="${color}" />`,
        );
      }
    }
  } else {
    // 折线图
    const xOf = (i: number) =>
      count === 1
        ? padLeft + plotW / 2
        : padLeft + (i / (count - 1)) * plotW;

    for (let sIdx = 0; sIdx < result.series.length; sIdx += 1) {
      const item = result.series[sIdx];
      const color = QUICK_CHART_PALETTE[sIdx % QUICK_CHART_PALETTE.length];
      let segment: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const val = item.values[i];
        if (val === null || val === undefined) {
          if (segment.length >= 2) {
            elements.push(
              `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${segment.join(" ")}" />`,
            );
          }
          segment = [];
          continue;
        }
        const x = xOf(i);
        const y = yOf(val);
        segment.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      if (segment.length >= 2) {
        elements.push(
          `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${segment.join(" ")}" />`,
        );
      }
      // 点较少时标出圆点
      if (count <= 40) {
        for (let i = 0; i < count; i += 1) {
          const val = item.values[i];
          if (val === null || val === undefined) continue;
          elements.push(
            `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(val).toFixed(1)}" r="3" fill="${color}" />`,
          );
        }
      }
    }
  }

  // X 轴标签：最多均匀显示 10 个，避免重叠
  const maxXLabels = Math.min(count, 10);
  const labelStep = Math.max(1, Math.ceil(count / Math.max(1, maxXLabels)));
  for (let i = 0; i < count; i += labelStep) {
    const x =
      result.type === "bar"
        ? padLeft + i * stepX + stepX / 2
        : count === 1
          ? padLeft + plotW / 2
          : padLeft + (i / (count - 1)) * plotW;
    const text = truncateText(result.labels[i] ?? "", 12);
    elements.push(
      `<text x="${x.toFixed(1)}" y="${padTop + plotH + 18}" text-anchor="middle" font-family="${fontFamily}" font-size="10" fill="${muted}">${escapeXml(text)}</text>`,
    );
  }
}

function renderPieSvg(
  elements: string[],
  result: ChartSeriesResult,
  theme: {
    width: number;
    height: number;
    fg: string;
    muted: string;
    bg: string;
    fontFamily: string;
  },
) {
  const { width, height, fg, muted, bg, fontFamily } = theme;
  const series = result.series[0];
  if (!series) return;

  const entries = result.labels
    .map((label, idx) => ({
      label,
      value: series.values[idx] ?? 0,
    }))
    .filter((entry) => entry.value > 0);

  const total = entries.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) return;

  // 扇区过多时保留前 11 项，其余合并为「其他」
  const maxSlices = 11;
  const sorted = [...entries].sort((a, b) => b.value - a.value);
  const slices =
    sorted.length > maxSlices
      ? [
          ...sorted.slice(0, maxSlices),
          {
            label: "其他",
            value: sorted
              .slice(maxSlices)
              .reduce((sum, item) => sum + item.value, 0),
          },
        ]
      : sorted;

  const cx = Math.min(width * 0.34, 230);
  const cy = height / 2 + 6;
  const r = Math.min(cx - 28, height / 2 - 28);

  elements.push(
    `<text x="${cx}" y="22" text-anchor="middle" font-family="${fontFamily}" font-size="12" font-weight="600" fill="${fg}">${escapeXml(series.name)}</text>`,
  );

  let currentAngle = -Math.PI / 2;
  for (let i = 0; i < slices.length; i += 1) {
    const slice = slices[i];
    const color = QUICK_CHART_PALETTE[i % QUICK_CHART_PALETTE.length];
    const angle = (slice.value / total) * Math.PI * 2;
    if (slices.length === 1 || angle >= Math.PI * 2 - 0.0001) {
      elements.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="${bg}" stroke-width="1.5" />`,
      );
    } else {
      const endAngle = currentAngle + angle;
      const x1 = cx + r * Math.cos(currentAngle);
      const y1 = cy + r * Math.sin(currentAngle);
      const x2 = cx + r * Math.cos(endAngle);
      const y2 = cy + r * Math.sin(endAngle);
      const largeArc = angle > Math.PI ? 1 : 0;
      const d = `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      elements.push(
        `<path d="${d}" fill="${color}" stroke="${bg}" stroke-width="1.5" />`,
      );
    }
    currentAngle += angle;
  }

  // 右侧图例
  const legendX = cx + r + 36;
  let legendY = 44;
  for (let i = 0; i < slices.length && legendY < height - 16; i += 1) {
    const slice = slices[i];
    const color = QUICK_CHART_PALETTE[i % QUICK_CHART_PALETTE.length];
    const pct = ((slice.value / total) * 100).toFixed(1);
    const label = `${truncateText(slice.label, 18)} (${pct}%)`;
    elements.push(
      `<rect x="${legendX}" y="${legendY - 9}" width="10" height="10" rx="2" fill="${color}" />`,
    );
    elements.push(
      `<text x="${legendX + 16}" y="${legendY}" font-family="${fontFamily}" font-size="11" fill="${fg}">${escapeXml(label)}</text>`,
    );
    elements.push(
      `<text x="${width - 20}" y="${legendY}" text-anchor="end" font-family="${fontFamily}" font-size="10" fill="${muted}">${escapeXml(formatAxisNumber(slice.value))}</text>`,
    );
    legendY += 22;
  }
}
