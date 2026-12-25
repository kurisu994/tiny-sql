import { beforeEach, describe, expect, it } from "vitest";

import {
  buildConnectionGroups,
  COLLAPSED_GROUPS_STORAGE_KEY,
  collectGroupNames,
  groupKeyOf,
  loadCollapsedGroups,
  NAMED_GROUP_KEY_PREFIX,
  reorderWithinGroup,
  saveCollapsedGroups,
  UNGROUPED_GROUP_KEY,
} from "@/lib/connection-groups";
import type { StoredConnection } from "@/lib/tauri-api";

function makeConn(id: string, group?: string | null): StoredConnection {
  return {
    id,
    name: id,
    driver: "mysql",
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "",
    database: "",
    ssh: { enabled: false, hops: [] },
    ssl: {
      mode: "disabled",
      caPath: "",
      clientCertPath: "",
      clientKeyPath: "",
    },
    advanced: {
      keepAliveEnabled: true,
      keepAliveIntervalSeconds: 60,
      keepAliveFailureThreshold: 3,
      connectTimeoutEnabled: true,
      connectTimeoutSeconds: 30,
      readTimeoutEnabled: false,
      readTimeoutSeconds: 30,
      writeTimeoutEnabled: true,
      writeTimeoutSeconds: 30,
      compressionEnabled: false,
      autoConnect: false,
    },
    group: group ?? null,
  };
}

describe("connection-groups", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("全无分组时 hasGroups 为 false 并保留平铺顺序", () => {
    const plan = buildConnectionGroups([makeConn("c1"), makeConn("c2", "   ")]);
    expect(plan.hasGroups).toBe(false);
    expect(plan.buckets).toHaveLength(1);
    expect(plan.buckets[0].ungrouped).toBe(true);
    expect(plan.buckets[0].connections.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("按首次出现顺序排列具名分组并将未分组置于末尾", () => {
    const list = [
      makeConn("u1", null),
      makeConn("a1", "核心库"),
      makeConn("b1", "分析库"),
      makeConn("a2", " 核心库 "),
      makeConn("u2", ""),
    ];
    const plan = buildConnectionGroups(list);
    expect(plan.hasGroups).toBe(true);
    expect(plan.buckets.map((b) => b.key)).toEqual([
      `${NAMED_GROUP_KEY_PREFIX}核心库`,
      `${NAMED_GROUP_KEY_PREFIX}分析库`,
      UNGROUPED_GROUP_KEY,
    ]);
    expect(plan.buckets.map((b) => b.label)).toEqual([
      "核心库",
      "分析库",
      "未分组",
    ]);
    expect(plan.buckets[0].connections.map((c) => c.id)).toEqual(["a1", "a2"]);
    expect(plan.buckets[1].connections.map((c) => c.id)).toEqual(["b1"]);
    expect(plan.buckets[2].connections.map((c) => c.id)).toEqual(["u1", "u2"]);
  });

  it("名为 __ungrouped__ 的具名分组不与未分组连接合并或撞键", () => {
    const list = [
      makeConn("named1", "__ungrouped__"),
      makeConn("named2", "__ungrouped__"),
      makeConn("raw1", null),
      makeConn("raw2", "   "),
    ];
    const plan = buildConnectionGroups(list);
    expect(plan.hasGroups).toBe(true);
    expect(plan.buckets).toHaveLength(2);
    expect(plan.buckets[0]).toMatchObject({
      key: `${NAMED_GROUP_KEY_PREFIX}__ungrouped__`,
      label: "__ungrouped__",
      ungrouped: false,
    });
    expect(plan.buckets[0].connections.map((c) => c.id)).toEqual([
      "named1",
      "named2",
    ]);
    expect(plan.buckets[1]).toMatchObject({
      key: UNGROUPED_GROUP_KEY,
      label: "未分组",
      ungrouped: true,
    });
    expect(plan.buckets[1].connections.map((c) => c.id)).toEqual([
      "raw1",
      "raw2",
    ]);
    expect(groupKeyOf(list[0])).not.toBe(groupKeyOf(list[2]));

    // 组内重排互不干扰
    expect(
      reorderWithinGroup(list, groupKeyOf(list[0]), ["named2", "named1"]),
    ).toEqual(["named2", "named1", "raw1", "raw2"]);
    expect(
      reorderWithinGroup(list, UNGROUPED_GROUP_KEY, ["raw2", "raw1"]),
    ).toEqual(["named1", "named2", "raw2", "raw1"]);
  });

  it("collectGroupNames 去重且保留首次出现顺序", () => {
    expect(
      collectGroupNames([
        makeConn("1", null),
        makeConn("2", "核心"),
        makeConn("3", "核心 "),
        makeConn("4", "报表"),
      ]),
    ).toEqual(["核心", "报表"]);
  });

  it("reorderWithinGroup 仅重排指定组并输出全量全局 ids", () => {
    const list = [
      makeConn("u1", null),
      makeConn("a1", "核心"),
      makeConn("b1", "报表"),
      makeConn("a2", "核心"),
      makeConn("a3", "核心"),
    ];
    expect(
      reorderWithinGroup(list, `${NAMED_GROUP_KEY_PREFIX}核心`, [
        "a3",
        "a1",
        "a2",
      ]),
    ).toEqual(["a3", "a1", "a2", "b1", "u1"]);
    expect(reorderWithinGroup(list, UNGROUPED_GROUP_KEY, ["u1"])).toEqual([
      "a1",
      "a2",
      "a3",
      "b1",
      "u1",
    ]);
  });

  it("折叠状态持久化到 tiny-sql:collapsed-groups", () => {
    expect(loadCollapsedGroups()).toEqual({});
    saveCollapsedGroups({
      [`${NAMED_GROUP_KEY_PREFIX}核心`]: true,
      [UNGROUPED_GROUP_KEY]: false,
    });
    expect(
      window.localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY),
    ).toContain("核心");
    expect(loadCollapsedGroups()).toEqual({
      [`${NAMED_GROUP_KEY_PREFIX}核心`]: true,
      [UNGROUPED_GROUP_KEY]: false,
    });
  });
});
