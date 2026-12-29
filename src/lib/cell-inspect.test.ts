import { describe, expect, it } from "vitest";

import {
  beautifyJsonDraft,
  formatCellDisplay,
  inspectJsonDraft,
} from "@/lib/cell-inspect";

describe("formatCellDisplay", () => {
  it("区分 NULL、空串和 JSON", () => {
    expect(formatCellDisplay(null).kind).toBe("null");
    expect(formatCellDisplay("").kind).toBe("empty");
    expect(formatCellDisplay('{"a":1}').kind).toBe("json");
    expect(formatCellDisplay('{"a":').kind).toBe("text");
  });
});

describe("inspectJsonDraft / beautifyJsonDraft", () => {
  it("普通文本不标记为 looksLikeJson", () => {
    expect(inspectJsonDraft("hello world")).toEqual({
      looksLikeJson: false,
      valid: false,
      error: null,
    });
  });

  it("识别合法与非法 JSON 对象/数组", () => {
    expect(inspectJsonDraft('  {"a": [1, true]}  ')).toEqual({
      looksLikeJson: true,
      valid: true,
      error: null,
    });

    const invalid = inspectJsonDraft('{"a": ');
    expect(invalid.looksLikeJson).toBe(true);
    expect(invalid.valid).toBe(false);
    expect(invalid.error).toBeTruthy();
  });

  it("beautifyJsonDraft 格式化合法 JSON 并拒绝非法 JSON", () => {
    expect(beautifyJsonDraft('{"b":2,"a":[1,2]}')).toEqual({
      ok: true,
      formatted: '{\n  "b": 2,\n  "a": [\n    1,\n    2\n  ]\n}',
    });
    const bad = beautifyJsonDraft("[1, 2");
    expect(bad.ok).toBe(false);
  });
});
