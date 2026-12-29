// ER 图保守命名推断虚拟关联（严禁伪造物理 ConstraintMeta 外键）
//
// 适用于未建物理外键的业务库：仅基于已加载的 ErNode 列名与目标表名按保守规则推断
// 逻辑引用边（<target>_id -> target.id 或复数表名 -> 单数词干），并打上 inferred: true
// 标记，渲染层与清单层与物理外键严格区分。

import type { ErEdge, ErNode } from "@/lib/schema-er";

/** ER 可视化连线：兼容物理外键边并扩展可选的命名推断标记 */
export type ErVisualEdge = ErEdge & {
  /** 为 true 时表示仅根据列名保守推断的逻辑关联，非数据库物理 FOREIGN KEY */
  inferred?: boolean;
};

/** 不可作为普通表外键推断的通用噪声音节（避免自引用或泛化列误连） */
const IGNORED_STEMS = new Set(["parent", "root", "self", "ref", "object", "target", "source"]);

/** 保守将英文复数表名还原为可能的单数候选词干（仅处理明确规则，宁缺毋滥） */
function singularCandidates(tableName: string): string[] {
  const lower = tableName.toLowerCase();
  const candidates = new Set<string>([lower]);

  // categories -> category / companies -> company
  if (lower.length > 4 && lower.endsWith("ies")) {
    candidates.add(`${lower.slice(0, -3)}y`);
  }

  // boxes / batches / statuses / addresses / classes -> 去 es
  if (
    lower.length > 4 &&
    /(?:ses|xes|zes|ches|shes)$/.test(lower)
  ) {
    candidates.add(lower.slice(0, -2));
  }

  // users -> user（跳过以 ss / us / is 结尾的非复数词如 status / address / basis）
  if (
    lower.length > 2 &&
    lower.endsWith("s") &&
    !lower.endsWith("ss") &&
    !lower.endsWith("us") &&
    !lower.endsWith("is")
  ) {
    candidates.add(lower.slice(0, -1));
  }

  return [...candidates];
}

/** 查找表内名为 id（不区分大小写）的主键/标识列 */
function findIdColumn(node: ErNode): string | null {
  const exact = node.columns.find((col) => col.name.toLowerCase() === "id");
  return exact ? exact.name : null;
}

/**
 * 基于已加载实体节点与物理外键边，按保守命名规则推断虚拟逻辑关联：
 * 1. 仅匹配以 `_id` 结尾、词干长度 ≥ 2 且不在噪音黑名单中的列；
 * 2. 目标表必须实际存在 `id` 列，按精确表名优先、唯一单数化匹配次之解析（歧义跳过）；
 * 3. 自动跳过自引用（from === to）及已被物理外键覆盖的同源同列边；
 * 4. 绝不修改传入的 `nodes` 或 `physicalEdges`，绝不伪造 `ConstraintMeta`。
 */
export function inferVirtualErEdges(
  nodes: readonly ErNode[],
  physicalEdges: readonly ErEdge[],
): ErVisualEdge[] {
  if (nodes.length < 2) return [];

  // 构建存在 id 列的目标表索引：精确表名映射 + 单数化词干候选映射
  const exactTargets = new Map<string, { node: ErNode; idCol: string }>();
  const singularTargets = new Map<string, Array<{ node: ErNode; idCol: string }>>();

  for (const node of nodes) {
    const idCol = findIdColumn(node);
    if (!idCol) continue;
    const entry = { node, idCol };
    const lowerName = node.name.toLowerCase();
    exactTargets.set(lowerName, entry);

    for (const stem of singularCandidates(node.name)) {
      const list = singularTargets.get(stem) ?? [];
      list.push(entry);
      singularTargets.set(stem, list);
    }
  }

  if (exactTargets.size === 0) return [];

  // 记录已被物理外键覆盖的源表列（from.toLowerCase() + \0 + col.toLowerCase()）
  const coveredColumns = new Set<string>();
  for (const edge of physicalEdges) {
    const fromKey = edge.from.toLowerCase();
    for (const col of edge.fromColumns) {
      coveredColumns.add(`${fromKey}\0${col.toLowerCase()}`);
    }
  }

  const inferred: ErVisualEdge[] = [];
  const seenEdgeKeys = new Set<string>();

  for (const source of nodes) {
    const sourceKey = source.id.toLowerCase();
    for (const col of source.columns) {
      const colLower = col.name.toLowerCase();
      if (!colLower.endsWith("_id") || colLower.length <= 4) continue;

      const stem = colLower.slice(0, -3);
      if (stem.length < 2 || IGNORED_STEMS.has(stem)) continue;

      // 已有物理外键覆盖该列时跳过，避免重复连线
      if (coveredColumns.has(`${sourceKey}\0${colLower}`)) continue;

      // 优先精确表名匹配；其次仅在单数化候选唯一时匹配，避免歧义误报
      let target = exactTargets.get(stem);
      if (!target) {
        const candidates = singularTargets.get(stem) ?? [];
        if (candidates.length === 1) {
          target = candidates[0];
        }
      }
      if (!target) continue;

      // 跳过自引用噪音
      if (target.node.id === source.id) continue;

      const dedupKey = `${source.id}\0${colLower}\0${target.node.id}\0${target.idCol.toLowerCase()}`;
      if (seenEdgeKeys.has(dedupKey)) continue;
      seenEdgeKeys.add(dedupKey);

      inferred.push({
        id: `inferred:${source.id}.${col.name}->${target.node.id}.${target.idCol}`,
        from: source.id,
        to: target.node.id,
        label: `推断 ${col.name} → ${target.node.name}.${target.idCol}`,
        fromColumns: [col.name],
        toColumns: [target.idCol],
        inferred: true,
      });
    }
  }

  return inferred;
}
