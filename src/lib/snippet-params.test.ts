import { describe, expect, it } from "vitest";

import {
  applySnippetParams,
  extractSnippetParams,
} from "@/lib/snippet-params";

describe("snippet-params", () => {
  it("提取命名参数并保持首次出现顺序且去重", () => {
    const sql =
      "SELECT * FROM orders WHERE user_id = :user_id AND status = :status OR owner_id = :user_id AND tag = :_tag2";
    expect(extractSnippetParams(sql)).toEqual(["user_id", "status", "_tag2"]);
  });

  it("跳过单引号、双引号、反引号与注释中的伪占位符", () => {
    const sql = `
      -- 忽略行注释中的 :comment_param
      # 忽略 MySQL 井号注释 :hash_param
      /* 忽略块注释
         :block_param */
      SELECT '12:30:00 :in_single''s', "col:in_double", \`col:in_backtick\`
      FROM t
      WHERE id = :real_id AND note = 'escaped \\':still_single'
    `;
    expect(extractSnippetParams(sql)).toEqual(["real_id"]);
  });

  it("跳过 PostgreSQL dollar-quote 与 ::type 强转", () => {
    const sql = `
      SELECT id::text, created_at::timestamptz, payload::jsonb, $$:inside_empty_dollar$$,
             $fn$SELECT :inside_tagged_dollar$fn$
      FROM events
      WHERE tenant_id = :tenant_id AND id > :min_id
    `;
    expect(extractSnippetParams(sql)).toEqual(["tenant_id", "min_id"]);
  });

  it("仅在合法词法位置代入参数值，不改动字面量、注释或强转", () => {
    const sql =
      "SELECT id::int, ':keep_lit' AS x /* :keep_comment */ FROM orders WHERE id = :order_id AND org = :org_id OR parent = :order_id";
    const applied = applySnippetParams(sql, {
      order_id: "42",
      org_id: "'acme'",
      keep_lit: "bad",
      keep_comment: "bad",
    });
    expect(applied).toBe(
      "SELECT id::int, ':keep_lit' AS x /* :keep_comment */ FROM orders WHERE id = 42 AND org = 'acme' OR parent = 42",
    );
  });

  it("缺少对应键时保留原占位符", () => {
    expect(applySnippetParams("SELECT :a, :b", { a: "1" })).toBe(
      "SELECT 1, :b",
    );
  });

  it("支持单趟替换、特殊 $ 字符、紧邻参数与参数后 ::int 强转", () => {
    // 单趟替换：:a 替换后的 ":b" 不被二次展开
    expect(applySnippetParams("SELECT :a, :b", { a: ":b", b: "2" })).toBe(
      "SELECT :b, 2",
    );
    // 特殊 $ 字符字面量（$$100$&）不被 String.replace 模式误解析
    expect(applySnippetParams("SELECT :price", { price: "$$100$&" })).toBe(
      "SELECT $$100$&",
    );
    // 紧邻参数
    expect(extractSnippetParams("VALUES (:a,:b)")).toEqual(["a", "b"]);
    expect(applySnippetParams("VALUES (:a,:b)", { a: "1", b: "2" })).toBe(
      "VALUES (1,2)",
    );
    // 参数后紧跟 ::int 强转
    expect(extractSnippetParams("SELECT :val::int")).toEqual(["val"]);
    expect(applySnippetParams("SELECT :val::int", { val: "'123'" })).toBe(
      "SELECT '123'::int",
    );
  });

  it("不把 PostgreSQL JSON 操作符 #> / #>> 误判为 # 注释而吞掉后续参数", () => {
    const sql =
      "SELECT payload #>> '{a}' AS a, payload #> '{b}' AS b FROM events WHERE id = :id";
    expect(extractSnippetParams(sql)).toEqual(["id"]);
    expect(applySnippetParams(sql, { id: "99" })).toBe(
      "SELECT payload #>> '{a}' AS a, payload #> '{b}' AS b FROM events WHERE id = 99",
    );
  });
});
