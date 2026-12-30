import { describe, expect, it } from "vitest";

import { getColumnEnumSpec, parseMysqlEnumValues } from "@/lib/column-enum";
import type { ColumnMeta } from "@/lib/tauri-api";

describe("column-enum 枚举列候选值解析", () => {
  it("解析 MySQL enum(...) 含常见取值、转义引号、空串与字符集后缀", () => {
    expect(
      parseMysqlEnumValues(
        "enum('good','qualified','needs_improvement','unqualified')",
      ),
    ).toEqual(["good", "qualified", "needs_improvement", "unqualified"]);

    expect(
      parseMysqlEnumValues(
        "ENUM('it''s', 'a, b', 'c\\'d', '') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      ),
    ).toEqual(["it's", "a, b", "c'd", ""]);
  });

  it("忽略 SET、普通类型与畸形定义", () => {
    expect(parseMysqlEnumValues("set('read','write')")).toBeNull();
    expect(parseMysqlEnumValues("varchar(64)")).toBeNull();
    expect(parseMysqlEnumValues("enum()")).toBeNull();
    expect(parseMysqlEnumValues("enum('a',)")).toBeNull();
    expect(parseMysqlEnumValues("enum('a'); DROP TABLE t")).toBeNull();
  });

  it("getColumnEnumSpec 优先读取 PostgreSQL enumValues，其次回退 MySQL dataType", () => {
    const pgCol: ColumnMeta = {
      name: "score_level",
      dataType: "score_level",
      nullable: true,
      columnKey: "",
      defaultValue: null,
      comment: null,
      enumValues: ["good", "qualified", "unqualified"],
    };
    expect(getColumnEnumSpec(pgCol)).toEqual({
      options: ["good", "qualified", "unqualified"],
      nullable: true,
    });

    const mysqlCol: ColumnMeta = {
      name: "status",
      dataType: "enum('open','closed')",
      nullable: false,
      columnKey: "",
      defaultValue: "open",
      comment: null,
    };
    expect(getColumnEnumSpec(mysqlCol)).toEqual({
      options: ["open", "closed"],
      nullable: false,
    });
  });
});
