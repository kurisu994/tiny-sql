// ER 关系图自包含 SVG / 2x PNG 导出工具
//
// 生成纯内联 Hex/RGBA 颜色与显式字体的独立 SVG 字符串，不依赖宿主 CSS 变量或 Tailwind，
// 确保独立打开 SVG 或在离屏 Canvas 光栅化为 2x 高清 PNG 时在浅色与 .dark 暗色主题下表现一致。

import type { ErVisualEdge } from "@/lib/er-virtual-relations";
import {
  computeErPortY,
  ER_HEADER_HEIGHT,
  ER_NODE_PADDING,
  ER_ROW_HEIGHT,
  type ErColumn,
  type ErNode,
} from "@/lib/schema-er";

/** ER 导出图数据快照 */
export interface ErExportGraph {
  nodes: readonly ErNode[];
  edges: readonly ErVisualEdge[];
  width: number;
  height: number;
}

/** ER 导出 SVG 渲染配置 */
export interface ErExportOptions {
  /** 是否处于仅表头折叠态 */
  collapsed?: boolean;
  /** 是否使用暗色主题调色板（与 .dark 语义色保持一致） */
  dark?: boolean;
}

interface ExportPalette {
  canvasBg: string;
  dotColor: string;
  cardBg: string;
  cardBorder: string;
  headerBg: string;
  headerDivider: string;
  pkRowBg: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  edgePhysical: string;
  edgeInferred: string;
  pkColor: string;
  fkColor: string;
  uniqueColor: string;
  indexColor: string;
  notNullColor: string;
}

const LIGHT_PALETTE: ExportPalette = {
  canvasBg: "#F8F8FA",
  dotColor: "rgba(0, 0, 0, 0.12)",
  cardBg: "#FFFFFF",
  cardBorder: "rgba(0, 0, 0, 0.12)",
  headerBg: "#F2F2F7",
  headerDivider: "rgba(0, 0, 0, 0.08)",
  pkRowBg: "rgba(178, 80, 0, 0.08)",
  textPrimary: "#1D1D1F",
  textSecondary: "#48484A",
  textMuted: "#6E6E73",
  edgePhysical: "#6E6E73",
  edgeInferred: "#0071A4",
  pkColor: "#B25000",
  fkColor: "#007AFF",
  uniqueColor: "#AF52DE",
  indexColor: "#6E6E73",
  notNullColor: "#8F4000",
};

const DARK_PALETTE: ExportPalette = {
  canvasBg: "#161618",
  dotColor: "rgba(255, 255, 255, 0.12)",
  cardBg: "#232326",
  cardBorder: "rgba(255, 255, 255, 0.14)",
  headerBg: "#1E1E20",
  headerDivider: "rgba(255, 255, 255, 0.09)",
  pkRowBg: "rgba(255, 159, 10, 0.14)",
  textPrimary: "#F5F5F7",
  textSecondary: "#D1D1D6",
  textMuted: "#98989F",
  edgePhysical: "#98989F",
  edgeInferred: "#64D2FF",
  pkColor: "#FF9F0A",
  fkColor: "#0A84FF",
  uniqueColor: "#BF5AF2",
  indexColor: "#98989F",
  notNullColor: "#FFB94D",
};

const FONT_SANS =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_MONO =
  '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';

/** Canvas 单边安全像素上限（避免超大库 2x 导出触发浏览器 canvas OOM） */
const MAX_CANVAS_EDGE = 12000;

/** XML 文本实体转义 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 按近似宽度截断文本，防止导出 SVG 中文字溢出卡片边界 */
function truncateText(text: string, maxPx: number, charPx: number): string {
  if (maxPx <= 0 || text.length === 0) return "";
  let used = 0;
  let out = "";
  for (const ch of text) {
    const w = ch.charCodeAt(0) > 0x2e7f ? charPx * 1.85 : charPx;
    if (used + w > maxPx) {
      return out.length > 0 ? `${out.slice(0, Math.max(1, out.length - 1))}…` : "…";
    }
    used += w;
    out += ch;
  }
  return out;
}

/** 构造单条连线的 SVG 片段（与 ErEdgeLine 几何路由算法完全对齐） */
function renderEdgeSvg(
  edge: ErVisualEdge,
  from: ErNode | undefined,
  to: ErNode | undefined,
  collapsed: boolean,
  palette: ExportPalette,
): string {
  if (!from || !to) return "";

  const stroke = edge.inferred ? palette.edgeInferred : palette.edgePhysical;
  const strokeWidth = 1.3;
  const dashAttr = edge.inferred ? ' stroke-dasharray="5 4"' : "";
  const opacity = edge.inferred ? "0.82" : "0.72";

  if (from.id === to.id) {
    const y1 = computeErPortY(from, edge.fromColumns[0], collapsed);
    const y2 = computeErPortY(to, edge.toColumns[0], collapsed);
    const x = from.x + from.width;
    const d = `M ${x} ${y1} C ${x + 62} ${y1 + 12}, ${x + 62} ${y2 - 12}, ${x} ${y2}`;
    return [
      `<g opacity="${opacity}">`,
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr} />`,
      renderCrowFootSvg(x, y1, 1, stroke, strokeWidth),
      "</g>",
    ].join("");
  }

  const centerFrom = from.x + from.width / 2;
  const centerTo = to.x + to.width / 2;
  const sameSide = to.x < from.x + from.width && from.x < to.x + to.width;
  const dir = sameSide
    ? centerTo > centerFrom
      ? 1
      : -1
    : centerTo >= centerFrom
      ? 1
      : -1;
  const y1 = computeErPortY(from, edge.fromColumns[0], collapsed);
  const y2 = computeErPortY(to, edge.toColumns[0], collapsed);
  const x1 = dir > 0 ? from.x + from.width : from.x;
  const x2 = sameSide
    ? dir > 0
      ? to.x + to.width
      : to.x
    : dir > 0
      ? to.x
      : to.x + to.width;

  let d: string;
  if (sameSide) {
    const outer =
      dir > 0
        ? Math.max(from.x + from.width, to.x + to.width) + 32
        : Math.min(from.x, to.x) - 32;
    d = `M ${x1} ${y1} C ${outer} ${y1}, ${outer} ${y2}, ${x2} ${y2}`;
  } else {
    const bend = Math.max(42, Math.abs(x2 - x1) * 0.42);
    d = `M ${x1} ${y1} C ${x1 + dir * bend} ${y1}, ${x2 - dir * bend} ${y2}, ${x2} ${y2}`;
  }

  const oneTickX = x2 + (sameSide ? dir : -dir) * 8;
  return [
    `<g opacity="${opacity}">`,
    `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr} />`,
    renderCrowFootSvg(x1, y1, dir, stroke, strokeWidth),
    `<line x1="${oneTickX}" y1="${y2 - 5}" x2="${oneTickX}" y2="${y2 + 5}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" />`,
    "</g>",
  ].join("");
}

function renderCrowFootSvg(
  x: number,
  y: number,
  dir: number,
  stroke: string,
  strokeWidth: number,
): string {
  const tip = x + dir * 9;
  return `<g stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" fill="none"><line x1="${x}" y1="${y}" x2="${tip}" y2="${y - 5}" /><line x1="${x}" y1="${y}" x2="${tip}" y2="${y}" /><line x1="${x}" y1="${y}" x2="${tip}" y2="${y + 5}" /></g>`;
}

/** 列键位短标签与配色（零 Emoji，纯矢量文本标记） */
function columnKeyBadge(
  column: ErColumn,
  palette: ExportPalette,
): { text: string; color: string } | null {
  if (column.primary) return { text: "PK", color: palette.pkColor };
  if (column.foreign) return { text: "FK", color: palette.fkColor };
  if (column.unique) return { text: "UQ", color: palette.uniqueColor };
  if (column.indexed) return { text: "IX", color: palette.indexColor };
  return null;
}

/** 构造单个实体卡片的 SVG 片段 */
function renderNodeSvg(
  node: ErNode,
  nodeIndex: number,
  collapsed: boolean,
  palette: ExportPalette,
): string {
  const showColumns = !collapsed && node.columns.length > 0;
  const height = showColumns
    ? ER_HEADER_HEIGHT + node.columns.length * ER_ROW_HEIGHT + ER_NODE_PADDING
    : ER_HEADER_HEIGHT;
  const clipId = `er-clip-${nodeIndex}`;
  const headerName = truncateText(node.name, node.width - 54, 7.2);
  const parts: string[] = [];

  parts.push(`<g transform="translate(${node.x}, ${node.y})">`);
  parts.push(
    `<clipPath id="${clipId}"><rect x="0" y="0" width="${node.width}" height="${height}" rx="10" ry="10" /></clipPath>`,
  );
  parts.push(
    `<rect x="0" y="0" width="${node.width}" height="${height}" rx="10" ry="10" fill="${palette.cardBg}" stroke="${palette.cardBorder}" stroke-width="1" />`,
  );
  parts.push(`<g clip-path="url(#${clipId})">`);
  parts.push(
    `<rect x="0" y="0" width="${node.width}" height="${ER_HEADER_HEIGHT}" fill="${palette.headerBg}" />`,
  );
  if (showColumns) {
    parts.push(
      `<line x1="0" y1="${ER_HEADER_HEIGHT}" x2="${node.width}" y2="${ER_HEADER_HEIGHT}" stroke="${palette.headerDivider}" stroke-width="1" />`,
    );
  }
  parts.push(
    `<text x="10" y="${ER_HEADER_HEIGHT / 2 + 4}" font-family='${FONT_SANS}' font-size="12" font-weight="600" fill="${palette.textPrimary}">${escapeXml(headerName)}</text>`,
  );
  parts.push(
    `<text x="${node.width - 10}" y="${ER_HEADER_HEIGHT / 2 + 3.5}" text-anchor="end" font-family='${FONT_MONO}' font-size="10" fill="${palette.textMuted}">${node.columns.length}</text>`,
  );

  if (showColumns) {
    node.columns.forEach((col, index) => {
      const rowY = ER_HEADER_HEIGHT + index * ER_ROW_HEIGHT;
      const textY = rowY + ER_ROW_HEIGHT / 2 + 3.5;
      if (col.primary) {
        parts.push(
          `<rect x="0" y="${rowY}" width="${node.width}" height="${ER_ROW_HEIGHT}" fill="${palette.pkRowBg}" />`,
        );
      }

      const keyTag = columnKeyBadge(col, palette);
      if (keyTag) {
        parts.push(
          `<text x="10" y="${textY}" font-family='${FONT_MONO}' font-size="9" font-weight="700" fill="${keyTag.color}">${keyTag.text}</text>`,
        );
      }

      const typeLabel = truncateText(col.dataType, Math.max(48, node.width * 0.36), 5.8);
      const nameMaxPx = Math.max(54, node.width - 30 - typeLabel.length * 6 - 24);
      const colName = truncateText(col.name, nameMaxPx, 6.4);
      const colWeight = col.primary ? "600" : col.foreign ? "500" : "400";
      const colFill = col.primary || col.foreign ? palette.textPrimary : palette.textSecondary;

      parts.push(
        `<text x="28" y="${textY}" font-family='${FONT_SANS}' font-size="11" font-weight="${colWeight}" fill="${colFill}">${escapeXml(colName)}</text>`,
      );

      const typeRightX = col.nullable ? node.width - 10 : node.width - 17;
      parts.push(
        `<text x="${typeRightX}" y="${textY}" text-anchor="end" font-family='${FONT_MONO}' font-size="10" fill="${palette.textMuted}">${escapeXml(typeLabel)}</text>`,
      );

      if (!col.nullable) {
        parts.push(
          `<text x="${node.width - 10}" y="${textY}" text-anchor="end" font-family='${FONT_SANS}' font-size="10" font-weight="600" fill="${palette.notNullColor}">*</text>`,
        );
      }
    });
  }

  parts.push("</g></g>");
  return parts.join("");
}

/**
 * 将当前可见 ER 图序列化为自包含内联样式 SVG 字符串（适配浅色 / 暗色主题）。
 */
export function buildErExportSvg(
  graph: ErExportGraph,
  options: ErExportOptions = {},
): string {
  const collapsed = options.collapsed ?? false;
  const dark = options.dark ?? false;
  const palette = dark ? DARK_PALETTE : LIGHT_PALETTE;
  const width = Math.max(320, Math.round(graph.width));
  const height = Math.max(200, Math.round(graph.height));
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));

  const edgesMarkup = graph.edges
    .map((edge) =>
      renderEdgeSvg(
        edge,
        nodeById.get(edge.from),
        nodeById.get(edge.to),
        collapsed,
        palette,
      ),
    )
    .join("");
  const nodesMarkup = graph.nodes
    .map((node, index) => renderNodeSvg(node, index, collapsed, palette))
    .join("");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `<pattern id="er-dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">`,
    `<circle cx="1" cy="1" r="0.9" fill="${palette.dotColor}" />`,
    `</pattern>`,
    `</defs>`,
    `<rect width="${width}" height="${height}" fill="${palette.canvasBg}" />`,
    `<rect width="${width}" height="${height}" fill="url(#er-dot-grid)" />`,
    `<g data-layer="edges">${edgesMarkup}</g>`,
    `<g data-layer="nodes">${nodesMarkup}</g>`,
    `</svg>`,
  ].join("");
}

/** 触发浏览器 Blob 文件下载 */
function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 下载 ER 图自包含 SVG 文件 */
export function downloadErSvg(svgString: string, filename = "er-diagram.svg"): void {
  const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  triggerBlobDownload(blob, filename);
}

/**
 * 通过离屏 Canvas 将自包含 ER SVG 光栅化为 2x 高清 PNG 并触发下载。
 * 画布超大时自动按安全像素上限收敛倍率，避免浏览器内存溢出。
 */
export async function exportErPng(
  svgString: string,
  width: number,
  height: number,
  filename = "er-diagram.png",
): Promise<void> {
  const safeW = Math.max(320, Math.round(width));
  const safeH = Math.max(200, Math.round(height));
  const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("ER SVG 图像解码失败"));
      img.src = url;
    });

    const maxScale = Math.min(2, MAX_CANVAS_EDGE / Math.max(safeW, safeH));
    const scale = Math.max(0.5, maxScale);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(safeW * scale);
    canvas.height = Math.round(safeH * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建 2D 画布上下文");
    ctx.scale(scale, scale);
    ctx.drawImage(image, 0, 0, safeW, safeH);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!pngBlob) throw new Error("ER PNG 编码失败");
    triggerBlobDownload(pngBlob, filename);
  } finally {
    URL.revokeObjectURL(url);
  }
}
