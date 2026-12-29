import { describe, expect, it } from "vitest";

import {
  buildUniqueColumnKeys,
  extractTargetTableFromSql,
  formatRowsAsInsertSql,
  formatRowsAsJson,
  formatRowsAsMarkdown,
  quoteSqlIdentifier,
  quoteSqlLiteral,
} from "@/lib/grid-copy";

describe("grid-copy", () => {
  it("buildUniqueColumnKeys 仅对重复列名追加确定性后缀并避开碰撞", () => {
    expect(buildUniqueColumnKeys(["id", "name", "email"])).toEqual([
      "id",
      "name",
      "email",
    ]);
    expect(buildUniqueColumnKeys(["id", "name", "id", "id"])).toEqual([
      "id",
      "name",
      "id_2",
      "id_3",
    ]);
    expect(buildUniqueColumnKeys(["a", "a_2", "a"])).toEqual([
      "a",
      "a_2",
      "a_3",
    ]);
  });

  it("formatRowsAsJson 严格区分 null 与空字符串且对重复列去重", () => {
    const out = formatRowsAsJson(
      ["id", "name", "id"],
      [
        ["1", null, "10"],
        ["2", "", "20"],
      ],
    );
    expect(JSON.parse(out)).toEqual([
      { id: "1", name: null, id_2: "10" },
      { id: "2", name: "", id_2: "20" },
    ]);
  });

  it("formatRowsAsMarkdown 渲染 GFM 表格并转义竖线与换行，区分 NULL 与空串", () => {
    const out = formatRowsAsMarkdown(
      ["id", "note|raw"],
      [
        ["1", null],
        ["2", ""],
        ["3", "a|b\nc\r\nd"],
      ],
    );
    expect(out).toBe(
      [
        "| id | note\\|raw |",
        "| --- | --- |",
        "| 1 | NULL |",
        "| 2 |  |",
        "| 3 | a\\|b<br>c<br>d |",
      ].join("\n"),
    );
  });

  it("quoteSqlIdentifier 按三方言正确转义标识符", () => {
    expect(quoteSqlIdentifier("mysql", "user`s")).toBe("`user``s`");
    expect(quoteSqlIdentifier("postgresql", 'user"s')).toBe('"user""s"');
    expect(quoteSqlIdentifier("sqlite", 'user"s')).toBe('"user""s"');
  });

  it("quoteSqlLiteral 按三方言转义特殊字符并严格区分 NULL 与空串", () => {
    for (const driver of ["mysql", "postgresql", "sqlite"] as const) {
      expect(quoteSqlLiteral(driver, null)).toBe("NULL");
      expect(quoteSqlLiteral(driver, "")).toBe("''");
    }

    expect(
      quoteSqlLiteral("mysql", "a'b\\c\0d\ne\rf\x1ag"),
    ).toBe("'a''b\\\\c\\0d\\ne\\rf\\Zg'");

    expect(quoteSqlLiteral("sqlite", "a'b\\c\nd")).toBe("'a''b\\c\nd'");

    expect(quoteSqlLiteral("postgresql", "a'b\\c")).toBe("'a''b\\c'");
    expect(quoteSqlLiteral("postgresql", "a'\0b")).toBe("'a''' || chr(0) || 'b'");
    expect(quoteSqlLiteral("postgresql", "\0")).toBe("chr(0)");
  });

  it("formatRowsAsInsertSql 生成带方言目标表与字段的 INSERT 语句", () => {
    expect(
      formatRowsAsInsertSql({
        driver: "mysql",
        database: "app_db",
        table: "users",
        columns: ["id", "bio"],
        rows: [
          ["1", null],
          ["2", ""],
        ],
      }),
    ).toBe(
      [
        "INSERT INTO `app_db`.`users` (`id`, `bio`) VALUES ('1', NULL);",
        "INSERT INTO `app_db`.`users` (`id`, `bio`) VALUES ('2', '');",
      ].join("\n"),
    );

    expect(
      formatRowsAsInsertSql({
        driver: "postgresql",
        database: "app_db",
        schema: "public",
        table: "users",
        columns: ["id", "bio"],
        rows: [["1", "hi'ya"]],
      }),
    ).toBe(
      'INSERT INTO "public"."users" ("id", "bio") VALUES (\'1\', \'hi\'\'ya\');',
    );

    expect(
      formatRowsAsInsertSql({
        driver: "sqlite",
        table: null,
        columns: ["id"],
        rows: [["7"]],
      }),
    ).toBe('INSERT INTO "table_name" ("id") VALUES (\'7\');');
  });

  it("extractTargetTableFromSql 提取顶层 FROM 表名并跳过注释、字符串与子查询", () => {
    expect(extractTargetTableFromSql("SELECT * FROM users WHERE id = 1")).toBe(
      "users",
    );
    expect(
      extractTargetTableFromSql("SELECT * FROM `shop`.`orders` LIMIT 10"),
    ).toBe("orders");
    expect(
      extractTargetTableFromSql('SELECT * FROM "public"."audit_log"'),
    ).toBe("audit_log");
    expect(
      extractTargetTableFromSql(
        "-- from fake\nSELECT 'from ignored' FROM [dbo].[items]",
      ),
    ).toBe("items");
    expect(
      extractTargetTableFromSql(
        "WITH cte AS (SELECT * FROM inner_tbl) SELECT * FROM outer_tbl",
      ),
    ).toBe("outer_tbl");
    expect(extractTargetTableFromSql("SELECT * FROM (SELECT 1) sub")).toBeNull();
    expect(extractTargetTableFromSql("SHOW TABLES")).toBeNull();
  });
});
