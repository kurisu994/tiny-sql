// 单层连接分组展示、折叠持久化与组内重排拼接（R3.2）

import type { StoredConnection } from "@/lib/tauri-api";

/** localStorage 存储各分组折叠状态的键 */
export const COLLAPSED_GROUPS_STORAGE_KEY = "tiny-sql:collapsed-groups";

/** 未分组连接在内部使用的稳定 key */
export const UNGROUPED_GROUP_KEY = "__ungrouped__";
/** 具名分组在内部使用的 key 前缀，避免与未分组 key 碰撞 */
export const NAMED_GROUP_KEY_PREFIX = "group:";

/** 单个单层连接分组桶 */
export interface ConnectionGroupBucket {
  /** 分组 key（具名分组为其名称，未分组为 UNGROUPED_GROUP_KEY） */
  key: string;
  /** 界面展示名称；未分组在存在其他分组时显示「未分组」 */
  label: string;
  /** 是否为未分组桶 */
  ungrouped: boolean;
  /** 属于该组的连接列表（保留原始相对顺序） */
  connections: StoredConnection[];
}

/** 分组规划结果 */
export interface ConnectionGroupPlan {
  /** 是否存在至少一个具名分组；false 时侧栏直接平铺，不渲染分组头 */
  hasGroups: boolean;
  buckets: ConnectionGroupBucket[];
}

/** 归一化连接分组名；空白视为 null（未分组） */
export function normalizeGroupName(group?: string | null): string | null {
  if (typeof group !== "string") return null;
  const trimmed = group.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 提取一条连接所属的内部 groupKey */
export function groupKeyOf(connection: Pick<StoredConnection, "group">): string {
  const name = normalizeGroupName(connection.group);
  return name ? `${NAMED_GROUP_KEY_PREFIX}${name}` : UNGROUPED_GROUP_KEY;
}

/**
 * 按连接列表首次出现顺序构建单层分组桶；
 * 全部非空分组按首条记录出现顺序排列，未分组统一放在末尾。
 * 若不存在任何非空分组，`hasGroups` 为 `false`。
 */
export function buildConnectionGroups(
  connections: StoredConnection[],
): ConnectionGroupPlan {
  const namedOrder: string[] = [];
  const namedMap = new Map<string, StoredConnection[]>();
  const ungrouped: StoredConnection[] = [];

  for (const conn of connections) {
    const name = normalizeGroupName(conn.group);
    if (!name) {
      ungrouped.push(conn);
      continue;
    }
    let bucket = namedMap.get(name);
    if (!bucket) {
      bucket = [];
      namedMap.set(name, bucket);
      namedOrder.push(name);
    }
    bucket.push(conn);
  }

  if (namedOrder.length === 0) {
    return {
      hasGroups: false,
      buckets:
        ungrouped.length > 0
          ? [
              {
                key: UNGROUPED_GROUP_KEY,
                label: "未分组",
                ungrouped: true,
                connections: ungrouped,
              },
            ]
          : [],
    };
  }

  const buckets: ConnectionGroupBucket[] = namedOrder.map((name) => ({
    key: `${NAMED_GROUP_KEY_PREFIX}${name}`,
    label: name,
    ungrouped: false,
    connections: namedMap.get(name) ?? [],
  }));
  if (ungrouped.length > 0) {
    buckets.push({
      key: UNGROUPED_GROUP_KEY,
      label: "未分组",
      ungrouped: true,
      connections: ungrouped,
    });
  }

  return { hasGroups: true, buckets };
}

/** 收集已有连接中的不重复分组名，用于表单 `<datalist>` 提示 */
export function collectGroupNames(connections: StoredConnection[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const conn of connections) {
    const name = normalizeGroupName(conn.group);
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/**
 * 在组内拖拽排序后，按当前分组展示顺序重构全局 `ids` 排列，
 * 供 `connectionApi.reorder(ids)` 兼容现有 `sortOrder` 持久化。
 */
export function reorderWithinGroup(
  connections: StoredConnection[],
  groupKey: string,
  nextGroupIds: string[],
): string[] {
  const plan = buildConnectionGroups(connections);
  const result: string[] = [];

  for (const bucket of plan.buckets) {
    if (bucket.key !== groupKey) {
      for (const conn of bucket.connections) {
        result.push(conn.id);
      }
      continue;
    }

    const byId = new Map(bucket.connections.map((c) => [c.id, c]));
    const added = new Set<string>();
    for (const id of nextGroupIds) {
      if (byId.has(id) && !added.has(id)) {
        result.push(id);
        added.add(id);
      }
    }
    for (const conn of bucket.connections) {
      if (!added.has(conn.id)) {
        result.push(conn.id);
      }
    }
  }

  return result;
}

/** 从 localStorage 读取分组折叠状态 */
export function loadCollapsedGroups(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "boolean") {
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** 将分组折叠状态保存到 localStorage */
export function saveCollapsedGroups(collapsed: Record<string, boolean>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      COLLAPSED_GROUPS_STORAGE_KEY,
      JSON.stringify(collapsed),
    );
  } catch {
    // 忽略持久化失败（如隐私模式/配额限制）
  }
}
