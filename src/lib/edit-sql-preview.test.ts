import { describe, expect, it } from "vitest";

import { buildPendingEditsSqlPreview } from "@/lib/edit-sql-preview";
import type { PendingEdit } from "@/stores/session-store";

describe("buildPendingEditsSqlPreview", () => {
  it("按 MySQL 方言生成 insert / update / delete 并正确转义反引号、单引号与反斜杠", () => {
    const edits: PendingEdit[] = [
      {
        rowKey: "__new_1",
        kind: "insert",
        original: null,
        values: { name: "O'Brien\\path", note: "", skipped: null },
      },
      {
        rowKey: '"10"',
        kind: "update",
        original: { id: "10", name: "old", note: "x" },
        values: { name: "new`name", note: null },
      },
      {
        rowKey: '"11"',
        kind: "delete",
        original: { id: "11", name: "bye" },
        values: {},
      },
    ];

    const sql = buildPendingEditsSqlPreview({
      driver: "mysql",
      database: "shop",
      schema: null,
      table: "user`orders",
      pkColumns: ["id"],
      pendingEdits: edits,
    });

    expect(sql).toBe(
      [
        "INSERT INTO `shop`.`user``orders` (`name`, `note`) VALUES ('O''Brien\\\\path', '');",
        "UPDATE `shop`.`user``orders` SET `name` = 'new`name', `note` = NULL WHERE `id` = '10';",
        "DELETE FROM `shop`.`user``orders` WHERE `id` = '11';",
      ].join("\n"),
    );
  });

  it("按 PostgreSQL 与 SQLite 方言使用双引号标识符并支持复合主键与空插入", () => {
    const pgEdits: PendingEdit[] = [
      {
        rowKey: "__new_1",
        kind: "insert",
        original: null,
        values: {},
      },
      {
        rowKey: '"t1"\u0001"42"',
        kind: "update",
        original: { tenant_id: "t1", seq: "42", title: "v1" },
        values: { title: "a'b" },
      },
    ];

    const pgSql = buildPendingEditsSqlPreview({
      driver: "postgresql",
      database: "app",
      schema: "public",
      table: 'order"items',
      pkColumns: ["tenant_id", "seq"],
      pendingEdits: pgEdits,
    });

    expect(pgSql).toBe(
      [
        'INSERT INTO "public"."order""items" DEFAULT VALUES;',
        'UPDATE "public"."order""items" SET "title" = \'a\'\'b\' WHERE "tenant_id" = \'t1\' AND "seq" = \'42\';',
      ].join("\n"),
    );

    const sqliteSql = buildPendingEditsSqlPreview({
      driver: "sqlite",
      database: "main",
      schema: null,
      table: "notes",
      pkColumns: ["id"],
      pendingEdits: [
        {
          rowKey: '"7"',
          kind: "delete",
          original: null,
          values: {},
        },
      ],
    });
    expect(sqliteSql).toBe('DELETE FROM "main"."notes" WHERE "id" = \'7\';');
  });

  it("超过 maxStatements 时截断并附加省略提示注释；空列表返回空串", () => {
    expect(
      buildPendingEditsSqlPreview({
        driver: "mysql",
        database: "app",
        table: "users",
        pkColumns: ["id"],
        pendingEdits: [],
      }),
    ).toBe("");

    const edits: PendingEdit[] = Array.from({ length: 5 }, (_, idx) => ({
      rowKey: `"${idx + 1}"`,
      kind: "delete" as const,
      original: { id: String(idx + 1) },
      values: {},
    }));

    const sql = buildPendingEditsSqlPreview({
      driver: "mysql",
      database: "app",
      table: "users",
      pkColumns: ["id"],
      pendingEdits: edits,
      maxStatements: 2,
    });

    expect(sql).toBe(
      [
        "DELETE FROM `app`.`users` WHERE `id` = '1';",
        "DELETE FROM `app`.`users` WHERE `id` = '2';",
        "-- 其余 3 条变更已省略",
      ].join("\n"),
    );
  });
});
