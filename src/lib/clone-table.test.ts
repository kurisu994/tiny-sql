import { describe, expect, it } from "vitest";

import { buildCloneTableSql, isSafeTableName } from "@/lib/clone-table";

describe("clone-table", () => {
  it("MySQL 用 LIKE，拒绝同名与注入", () => {
    expect(
      buildCloneTableSql({
        driver: "mysql",
        database: "shop",
        sourceTable: "orders",
        destTable: "orders_copy",
      }),
    ).toBe("CREATE TABLE `orders_copy` LIKE `orders`;");
    expect(
      buildCloneTableSql({
        driver: "mysql",
        database: "shop",
        sourceTable: "orders",
        destTable: "orders",
      }),
    ).toBeNull();
    expect(isSafeTableName("a;drop")).toBe(false);
  });

  it("PG 重建 DDL 重命名全部显式约束与非约束索引，跳过约束底层索引", () => {
    const sql = buildCloneTableSql({
      driver: "postgresql",
      database: "app",
      schema: "public",
      sourceTable: "users",
      destTable: "users_2",
      columns: [
        {
          name: "id",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "PRI",
        },
        {
          name: "email",
          dataType: "text",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "UNI",
        },
        {
          name: "org_id",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "MUL",
        },
      ],
      constraints: [
        { name: "users_pkey", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
        { name: "users_email_key", constraintType: "UNIQUE", columns: ["email"], reference: null },
        { name: "users_id_check", constraintType: "CHECK", columns: [], reference: "CHECK ((id > 0))" },
        {
          name: "users_org_id_fkey",
          constraintType: "FOREIGN KEY",
          columns: ["org_id"],
          reference: "FOREIGN KEY (org_id) REFERENCES orgs(id)",
        },
      ],
      indexes: [
        { name: "users_pkey", indexType: "PRIMARY", columns: ["id"], unique: true },
        { name: "users_email_key", indexType: "UNIQUE", columns: ["email"], unique: true },
        { name: "idx_users_org", indexType: "INDEX", columns: ["org_id"], unique: false },
      ],
    });
    expect(sql).not.toBeNull();
    expect(sql).toContain('CREATE TABLE "public"."users_2"');
    expect(sql).toContain('CONSTRAINT "users_2_users_pkey" PRIMARY KEY ("id")');
    expect(sql).toContain('CONSTRAINT "users_2_users_email_key" UNIQUE ("email")');
    expect(sql).toContain('CONSTRAINT "users_2_users_id_check" CHECK ((id > 0))');
    expect(sql).toContain(
      'CONSTRAINT "users_2_users_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id)',
    );
    expect(sql).toContain('CREATE INDEX "users_2_idx_users_org" ON "public"."users_2" ("org_id");');
    // 跳过约束底层同名索引，不生成重复 CREATE UNIQUE INDEX
    expect(sql).not.toContain('CREATE UNIQUE INDEX "users_2_users_email_key"');
    expect(sql).not.toContain('CREATE UNIQUE INDEX "users_email_key"');
  });

  it("PG 同库复制名称超 63 字节时安全截断并去重", () => {
    const destTable = "very_long_destination_table_name_for_clone_testing";
    const sql = buildCloneTableSql({
      driver: "postgresql",
      database: "app",
      schema: "public",
      sourceTable: "src",
      destTable,
      columns: [
        {
          name: "a",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "",
        },
        {
          name: "b",
          dataType: "integer",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "",
        },
      ],
      constraints: [
        { name: "same_long_prefix_constraint_one", constraintType: "CHECK", columns: [], reference: "CHECK ((a > 0))" },
        { name: "same_long_prefix_constraint_two", constraintType: "CHECK", columns: [], reference: "CHECK ((b > 0))" },
      ],
      indexes: [
        { name: "same_long_prefix_index_three", indexType: "INDEX", columns: ["a"], unique: false },
        { name: "same_long_prefix_index_four", indexType: "INDEX", columns: ["b"], unique: false },
      ],
    });
    expect(sql).not.toBeNull();
    const names = [
      ...Array.from(sql!.matchAll(/CONSTRAINT "([^"]+)"/g), (m) => m[1]),
      ...Array.from(sql!.matchAll(/CREATE (?:UNIQUE )?INDEX "([^"]+)"/g), (m) => m[1]),
    ];
    expect(names).toHaveLength(4);
    expect(new Set(names).size).toBe(4);
    const encoder = new TextEncoder();
    for (const name of names) {
      expect(encoder.encode(name).length).toBeLessThanOrEqual(63);
    }
    expect(names[1]).toMatch(/_2$/);
  });

  it("SQLite 用重建 DDL，不带库限定也不带索引", () => {
    const sql = buildCloneTableSql({
      driver: "sqlite",
      database: "main",
      sourceTable: "users",
      destTable: "users_2",
      columns: [
        {
          name: "id",
          dataType: "INTEGER",
          nullable: false,
          defaultValue: null,
          comment: null,
          columnKey: "PRI",
        },
      ],
      constraints: [
        { name: "PRIMARY", constraintType: "PRIMARY KEY", columns: ["id"], reference: null },
      ],
      indexes: [],
    });
    expect(sql).toContain('CREATE TABLE "users_2"');
    expect(sql).toContain('"id" INTEGER NOT NULL');
    expect(sql).toContain('PRIMARY KEY ("id")');
    expect(sql).not.toContain("CREATE INDEX");
    // 缺少列元数据时不猜结构
    expect(
      buildCloneTableSql({
        driver: "sqlite",
        database: "main",
        sourceTable: "users",
        destTable: "users_2",
      }),
    ).toBeNull();
  });
});
