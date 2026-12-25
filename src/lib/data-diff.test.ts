import { describe, expect, it } from "vitest";

import type { DataDiffResult } from "@/lib/api/data-diff";
import {
  buildDmlPreview,
  buildTableEditsFromDiff,
  filterDiffRows,
  summarizeDiffCounts,
} from "@/lib/data-diff";

const sampleDiff: DataDiffResult = {
  pkColumns: ["tenant_id", "id"],
  sharedColumns: ["tenant_id", "id", "code", "note"],
  sourceTotal: 3,
  destTotal: 3,
  unchangedCount: 1,
  rows: [
    {
      key: '["1","10"]',
      kind: "modified",
      pkValues: ["1", "10"],
      sourceValues: ["1", "10", "007", ""],
      destValues: ["1", "10", "007", null],
      changedColumns: [3],
    },
    {
      key: '["1","20"]',
      kind: "added",
      pkValues: ["1", "20"],
      sourceValues: ["1", "20", "009", null],
      destValues: null,
      changedColumns: [],
    },
    {
      key: '["2","30"]',
      kind: "deleted",
      pkValues: ["2", "30"],
      sourceValues: null,
      destValues: ["2", "30", "999", "old"],
      changedColumns: [],
    },
  ],
};

describe("data-diff pure helpers", () => {
  it("summarizes added, modified, deleted, and unchanged counts", () => {
    expect(summarizeDiffCounts(sampleDiff)).toEqual({
      added: 1,
      modified: 1,
      deleted: 1,
      unchanged: 1,
      totalDiffs: 3,
    });
  });

  it("filters rows by kind and case-insensitive keyword", () => {
    expect(filterDiffRows(sampleDiff.rows, { kind: "added" })).toHaveLength(1);
    expect(filterDiffRows(sampleDiff.rows, { search: "009" })).toEqual([
      sampleDiff.rows[1],
    ]);
    expect(filterDiffRows(sampleDiff.rows, { kind: "deleted", search: "OLD" })).toEqual([
      sampleDiff.rows[2],
    ]);
  });

  it("builds TableEdit batch strictly for selected keys", () => {
    const selected = new Set(['["1","10"]', '["2","30"]']);
    const edits = buildTableEditsFromDiff(sampleDiff, selected);
    expect(edits).toEqual([
      {
        kind: "update",
        pk: [
          { column: "tenant_id", value: "1" },
          { column: "id", value: "10" },
        ],
        changes: [{ column: "note", value: "" }],
      },
      {
        kind: "delete",
        pk: [
          { column: "tenant_id", value: "2" },
          { column: "id", value: "30" },
        ],
      },
    ]);
  });

  it("builds dialect-aware parameterized DML preview preserving leading zeros and NULL", () => {
    const selected = new Set(['["1","10"]', '["1","20"]', '["2","30"]']);
    const pgPreview = buildDmlPreview(sampleDiff, selected, {
      driver: "postgresql",
      database: "app",
      schema: "audit",
      table: "items",
    });

    expect(pgPreview).toContain("BEGIN;");
    expect(pgPreview).toContain("COMMIT;");
    expect(pgPreview).toContain(
      'UPDATE "audit"."items" SET "note" = $1 WHERE "tenant_id" = $2 AND "id" = $3; -- params: ["","1","10"]',
    );
    expect(pgPreview).toContain(
      'INSERT INTO "audit"."items" ("tenant_id", "id", "code", "note") VALUES ($1, $2, $3, NULL); -- params: ["1","20","009"]',
    );
    expect(pgPreview).toContain(
      'DELETE FROM "audit"."items" WHERE "tenant_id" = $1 AND "id" = $2; -- params: ["2","30"]',
    );

    const mysqlPreview = buildDmlPreview(sampleDiff, new Set(['["1","20"]']), {
      driver: "mysql",
      database: "app",
      table: "items",
    });
    expect(mysqlPreview).toContain(
      'INSERT INTO `app`.`items` (`tenant_id`, `id`, `code`, `note`) VALUES (?, ?, ?, NULL); -- params: ["1","20","009"]',
    );
  });

  it("returns placeholder comment when nothing is selected", () => {
    const preview = buildDmlPreview(sampleDiff, new Set(), {
      driver: "sqlite",
      database: "main",
      table: "items",
    });
    expect(preview).toBe("-- 未勾选任何差异行");
  });
});
