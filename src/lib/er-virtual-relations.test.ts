import { describe, expect, it } from "vitest";

import { inferVirtualErEdges } from "@/lib/er-virtual-relations";
import type { ErEdge, ErNode } from "@/lib/schema-er";

function makeNode(name: string, columnNames: string[]): ErNode {
  return {
    id: name,
    name,
    comment: null,
    x: 0,
    y: 0,
    width: 220,
    height: 100,
    columns: columnNames.map((col, idx) => ({
      name: col,
      dataType: "bigint",
      nullable: idx > 0,
      comment: null,
      primary: col === "id",
      foreign: false,
      unique: false,
      indexed: false,
    })),
  };
}

describe("inferVirtualErEdges", () => {
  it("按精确表名与复数单数化规则推断虚拟关联并打上 inferred: true", () => {
    const nodes: ErNode[] = [
      makeNode("users", ["id", "email"]),
      makeNode("categories", ["id", "name"]),
      makeNode("order_item", ["id", "sku"]),
      makeNode("orders", ["id", "user_id", "category_id", "order_item_id"]),
    ];

    const edges = inferVirtualErEdges(nodes, []);
    expect(edges).toHaveLength(3);
    expect(edges.every((e) => e.inferred === true)).toBe(true);
    expect(
      edges.map((e) => `${e.from}.${e.fromColumns[0]}->${e.to}.${e.toColumns[0]}`),
    ).toEqual([
      "orders.user_id->users.id",
      "orders.category_id->categories.id",
      "orders.order_item_id->order_item.id",
    ]);
  });

  it("跳过已被物理外键覆盖的列、目标缺少 id 列的表与自引用噪音", () => {
    const nodes: ErNode[] = [
      makeNode("users", ["id", "user_id", "parent_id"]),
      makeNode("logs", ["uuid", "message"]),
      makeNode("orders", ["id", "user_id", "log_id", "category_id"]),
      makeNode("categories", ["id", "title"]),
    ];
    const physical: ErEdge[] = [
      {
        id: "orders->users:fk_orders_user",
        from: "orders",
        to: "users",
        label: "fk_orders_user",
        fromColumns: ["user_id"],
        toColumns: ["id"],
      },
    ];

    const edges = inferVirtualErEdges(nodes, physical);
    // orders.user_id 已有物理外键跳过；orders.log_id 目标 logs 无 id 列跳过；users.user_id 自引用跳过
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      from: "orders",
      to: "categories",
      fromColumns: ["category_id"],
      toColumns: ["id"],
      inferred: true,
    });
  });

  it("当复数单数化存在多个歧义目标且无精确命中时保守跳过", () => {
    const nodes: ErNode[] = [
      makeNode("boxs", ["id"]),
      makeNode("boxes", ["id"]),
      makeNode("shipments", ["id", "box_id"]),
    ];

    const edges = inferVirtualErEdges(nodes, []);
    expect(edges).toEqual([]);
  });
});
