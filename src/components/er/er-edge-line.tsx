"use client";

import { memo } from "react";

import type { ErVisualEdge } from "@/lib/er-virtual-relations";
import { computeErPortY, type ErNode } from "@/lib/schema-er";

export interface ErEdgeLineProps {
  edge: ErVisualEdge;
  from: ErNode | undefined;
  to: ErNode | undefined;
  collapsed: boolean;
  /** 当前被选中的连线 */
  active: boolean;
  /** 与当前选中实体相连（高亮但不必展示行内标签） */
  connected: boolean;
  dimmed: boolean;
  onSelect: (id: string) => void;
}

/**
 * 外键贝塞尔连线：子表侧绘制鸦爪（多），父表侧绘制短横（一）；
 * 使用语义 CSS 变量适配明暗主题，激活标签附带圆角卡片底衬避免压线模糊。
 */
export const ErEdgeLine = memo(function ErEdgeLine({
  edge,
  from,
  to,
  collapsed,
  active,
  connected,
  dimmed,
  onSelect,
}: ErEdgeLineProps) {
  if (!from || !to) return null;

  const isInferred = Boolean(edge.inferred);
  const stroke = active
    ? "var(--primary-accent)"
    : connected
      ? "var(--info)"
      : isInferred
        ? "var(--info)"
        : "var(--muted-foreground)";
  const strokeWidth = active ? 2.2 : connected ? 1.7 : 1.2;
  const strokeDasharray = isInferred ? "5 4" : undefined;
  const opacity = dimmed ? 0.16 : active || connected ? 1 : isInferred ? 0.72 : 0.62;

  if (from.id === to.id) {
    // 自引用外键：从卡片右侧绕回右侧
    const y1 = computeErPortY(from, edge.fromColumns[0], collapsed);
    const y2 = computeErPortY(to, edge.toColumns[0], collapsed);
    const x = from.x + from.width;
    const d = `M ${x} ${y1} C ${x + 62} ${y1 + 12}, ${x + 62} ${y2 - 12}, ${x} ${y2}`;
    const labelText = `${edge.fromColumns.join(",")} → ${edge.toColumns.join(",")}`;
    return (
      <g
        data-edge={edge.id}
        data-inferred={isInferred ? "true" : undefined}
        opacity={opacity}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(edge.id);
        }}
      >
        <path
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeDasharray={strokeDasharray}
        />
        <path
          d={d}
          fill="none"
          stroke="transparent"
          strokeWidth={12}
          className="cursor-pointer"
        />
        <CrowFoot x={x} y={y1} dir={1} stroke={stroke} strokeWidth={strokeWidth} />
        {active && (
          <EdgePillLabel x={x + 48} y={(y1 + y2) / 2} text={labelText} />
        )}
      </g>
    );
  }

  const centerFrom = from.x + from.width / 2;
  const centerTo = to.x + to.width / 2;
  // 两张卡片水平投影相交时（上下分层父子表），从同一侧绕行，避免连线横穿卡片正文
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
  let midX: number;
  const midY = (y1 + y2) / 2;

  if (sameSide) {
    const outer =
      dir > 0
        ? Math.max(from.x + from.width, to.x + to.width) + 32
        : Math.min(from.x, to.x) - 32;
    d = `M ${x1} ${y1} C ${outer} ${y1}, ${outer} ${y2}, ${x2} ${y2}`;
    midX = outer;
  } else {
    const bend = Math.max(42, Math.abs(x2 - x1) * 0.42);
    d = `M ${x1} ${y1} C ${x1 + dir * bend} ${y1}, ${x2 - dir * bend} ${y2}, ${x2} ${y2}`;
    midX = (x1 + x2) / 2;
  }

  const labelText = `${edge.fromColumns.join(",")} → ${edge.toColumns.join(",")}`;
  const oneTickX = x2 + (sameSide ? dir : -dir) * 8;

  return (
    <g
      data-edge={edge.id}
      data-inferred={isInferred ? "true" : undefined}
      opacity={opacity}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(edge.id);
      }}
    >
      <path
        d={d}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeDasharray={strokeDasharray}
      />
      <path
        d={d}
        fill="none"
        stroke="transparent"
        strokeWidth={12}
        className="cursor-pointer"
      />
      <CrowFoot x={x1} y={y1} dir={dir} stroke={stroke} strokeWidth={strokeWidth} />
      <line
        x1={oneTickX}
        y1={y2 - 5}
        x2={oneTickX}
        y2={y2 + 5}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      {active && <EdgePillLabel x={midX} y={midY} text={labelText} />}
    </g>
  );
});

/** 鸦爪：三条短线表示外键的「多」端 */
function CrowFoot({
  x,
  y,
  dir,
  stroke,
  strokeWidth,
}: {
  x: number;
  y: number;
  dir: number;
  stroke: string;
  strokeWidth: number;
}) {
  const tip = x + dir * 9;
  return (
    <g stroke={stroke} strokeWidth={strokeWidth} strokeLinecap="round" fill="none">
      <line x1={x} y1={y} x2={tip} y2={y - 5} />
      <line x1={x} y1={y} x2={tip} y2={y} />
      <line x1={x} y1={y} x2={tip} y2={y + 5} />
    </g>
  );
}

/** 激活连线的圆角底衬标签，避免文字直接压在网格或连线上导致可读性下降 */
function EdgePillLabel({ x, y, text }: { x: number; y: number; text: string }) {
  const width = Math.max(56, text.length * 6.5 + 16);
  const height = 20;
  return (
    <g pointerEvents="none">
      <rect
        x={x - width / 2}
        y={y - height / 2}
        width={width}
        height={height}
        rx={6}
        fill="var(--card)"
        stroke="var(--primary-accent)"
        strokeWidth={1}
      />
      <text
        x={x}
        y={y + 3.5}
        fontSize={10}
        fontFamily="var(--font-mono)"
        textAnchor="middle"
        fill="var(--primary-accent)"
      >
        {text}
      </text>
    </g>
  );
}
