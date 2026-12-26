import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => ReactNode;
  }) =>
    createElement(
      "div",
      null,
      data.map((item, i) => itemContent(i, item)),
    ),
}));

import { QuickChartPanel } from "@/components/quick-chart-panel";
import { ResultTable } from "@/components/result-table";
import {
  analyzeChartColumns,
  buildChartSeries,
  encodeChartColumnKey,
  ROW_INDEX_DIMENSION,
  serializeQuickChartSvg,
} from "@/lib/quick-chart";
import type { RowSet } from "@/lib/tauri-api";

describe("analyzeChartColumns", () => {
  it("空结果集或无数值列时返回不可绘图状态", () => {
    const empty: RowSet = { columns: ["id", "name"], rows: [], truncated: false };
    expect(analyzeChartColumns(empty)).toMatchObject({
      chartable: false,
      numericColumns: [],
    });

    const textOnly: RowSet = {
      columns: ["name", "city"],
      rows: [
        ["Alice", "Shanghai"],
        ["Bob", "Beijing"],
      ],
      truncated: false,
    };
    expect(analyzeChartColumns(textOnly)).toMatchObject({
      chartable: false,
      numericColumns: [],
      nonNumericColumns: ["name", "city"],
    });

    const allNull: RowSet = {
      columns: ["amount"],
      rows: [[null], ["  "]],
      truncated: false,
    };
    expect(analyzeChartColumns(allNull).chartable).toBe(false);
  });

  it("优先选择日期/时间非数值列作为维度列", () => {
    const rowSet: RowSet = {
      columns: ["category", "created_at", "orders", "revenue"],
      rows: [
        ["A", "2026-01-01", "10", "199.5"],
        ["B", "2026-01-02", null, "250"],
        ["C", "2026-01-03", "15", ""],
      ],
      truncated: false,
    };
    const analysis = analyzeChartColumns(rowSet);
    expect(analysis.chartable).toBe(true);
    expect(analysis.defaultDimensionColumn).toBe("created_at");
    expect(analysis.numericColumns).toEqual(["orders", "revenue"]);
    expect(analysis.defaultValueColumns).toEqual(["orders", "revenue"]);
    expect(analysis.usesRowIndexDimension).toBe(false);
  });

  it("无日期列时选择首个文本列为维度列", () => {
    const rowSet: RowSet = {
      columns: ["region", "users"],
      rows: [
        ["华东", "120"],
        ["华南", "80"],
      ],
      truncated: false,
    };
    const analysis = analyzeChartColumns(rowSet);
    expect(analysis.defaultDimensionColumn).toBe("region");
    expect(analysis.numericColumns).toEqual(["users"]);
  });

  it("全为数值列且至少两列时以第 1 列为维度", () => {
    const rowSet: RowSet = {
      columns: ["year", "revenue", "cost"],
      rows: [
        ["2024", "100", "60"],
        ["2025", "140", "70"],
      ],
      truncated: false,
    };
    const analysis = analyzeChartColumns(rowSet);
    expect(analysis.defaultDimensionColumn).toBe("year");
    expect(analysis.defaultValueColumns).toEqual(["revenue", "cost"]);
    expect(analysis.usesRowIndexDimension).toBe(false);
  });

  it("仅有一列数值时回退行号 #1..#N 作维度", () => {
    const rowSet: RowSet = {
      columns: ["latency_ms"],
      rows: [["12.5"], ["18.0"], ["9.2"]],
      truncated: false,
    };
    const analysis = analyzeChartColumns(rowSet);
    expect(analysis.chartable).toBe(true);
    expect(analysis.defaultDimensionColumn).toBe(ROW_INDEX_DIMENSION);
    expect(analysis.usesRowIndexDimension).toBe(true);
    expect(analysis.defaultValueColumns).toEqual(["latency_ms"]);
  });

  it("数值列最多采样前 500 条非空值", () => {
    const rows: (string | null)[][] = [];
    for (let i = 0; i < 500; i += 1) {
      rows.push([`item_${i}`, String(i + 1)]);
    }
    // 第 501 条非空样本为非数值，超出 500 采样窗口
    rows.push(["item_500", "not_a_number"]);

    const analysis = analyzeChartColumns({
      columns: ["label", "score"],
      rows,
      truncated: false,
    });
    expect(analysis.numericColumns).toEqual(["score"]);
  });

  it("将 Infinity / -Infinity / NaN 视为非数值列，不误判为可绘图数值", () => {
    const rowSet: RowSet = {
      columns: ["a", "b", "c"],
      rows: [
        ["1", "2", "3"],
        ["Infinity", "-Infinity", "NaN"],
      ],
      truncated: false,
    };
    const analysis = analyzeChartColumns(rowSet);
    expect(analysis.chartable).toBe(false);
    expect(analysis.numericColumns).toEqual([]);
  });

  it("JOIN 返回同名列 [id, id] 时按列索引区分，数据不串列且 UI 无重复 key", () => {
    const dupSet: RowSet = {
      columns: ["id", "id"],
      rows: [
        ["1", "100"],
        ["2", "250"],
      ],
      truncated: false,
    };
    const analysis = analyzeChartColumns(dupSet);
    expect(analysis.chartable).toBe(true);
    expect(analysis.defaultDimensionKey).toBe(encodeChartColumnKey(0, "id"));
    expect(analysis.defaultValueKeys).toEqual([encodeChartColumnKey(1, "id")]);

    const series = buildChartSeries(dupSet, {
      type: "bar",
      dimensionColumn: analysis.defaultDimensionKey!,
      valueColumns: analysis.defaultValueKeys,
    });
    expect(series.labels).toEqual(["1", "2"]);
    expect(series.series[0]?.name).toBe("id (#2)");
    expect(series.series[0]?.values).toEqual([100, 250]);

    // 额外验证多值同名列 ["label", "id", "id"] 分别取第 1 列和第 2 列
    const joinSet: RowSet = {
      columns: ["label", "id", "id"],
      rows: [
        ["A", "10", "900"],
        ["B", "20", "800"],
      ],
      truncated: false,
    };
    const joinAnalysis = analyzeChartColumns(joinSet);
    const joinSeries = buildChartSeries(joinSet, {
      type: "line",
      dimensionColumn: joinAnalysis.defaultDimensionKey!,
      valueColumns: joinAnalysis.defaultValueKeys,
    });
    expect(joinSeries.series.map((s) => s.name)).toEqual(["id (#2)", "id (#3)"]);
    expect(joinSeries.series[0]?.values).toEqual([10, 20]);
    expect(joinSeries.series[1]?.values).toEqual([900, 800]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(createElement(QuickChartPanel, { rowSet: joinSet }));
      const col2Checkbox = screen.getByRole("checkbox", { name: "id (#2)" });
      const col3Checkbox = screen.getByRole("checkbox", { name: "id (#3)" });
      expect(col2Checkbox).toBeChecked();
      expect(col3Checkbox).toBeChecked();

      // 取消勾选第 2 列（id #2）后，第 3 列（id #3）仍独立保持勾选
      fireEvent.click(col2Checkbox);
      expect(col2Checkbox).not.toBeChecked();
      expect(col3Checkbox).toBeChecked();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("buildChartSeries", () => {
  it("默认最多截断到 200 个点并标记 truncated", () => {
    const rows = Array.from({ length: 240 }, (_, i) => [
      `d${i + 1}`,
      String(i * 2),
    ]);
    const series = buildChartSeries(
      { columns: ["day", "count"], rows, truncated: false },
      {
        type: "line",
        dimensionColumn: "day",
        valueColumns: ["count"],
      },
    );
    expect(series.error).toBeNull();
    expect(series.truncated).toBe(true);
    expect(series.totalRows).toBe(240);
    expect(series.labels).toHaveLength(200);
    expect(series.series[0]?.values).toHaveLength(200);
  });

  it("单列数值使用行号生成 #1..#N 标签", () => {
    const series = buildChartSeries(
      { columns: ["val"], rows: [["10"], ["20"], ["30"]], truncated: false },
      {
        type: "bar",
        dimensionColumn: ROW_INDEX_DIMENSION,
        valueColumns: ["val"],
      },
    );
    expect(series.labels).toEqual(["#1", "#2", "#3"]);
    expect(series.series[0]?.values).toEqual([10, 20, 30]);
  });

  it("饼图仅使用首个数值列并拒绝负数", () => {
    const bad = buildChartSeries(
      {
        columns: ["cat", "a", "b"],
        rows: [
          ["x", "10", "1"],
          ["y", "-5", "2"],
        ],
        truncated: false,
      },
      {
        type: "pie",
        dimensionColumn: "cat",
        valueColumns: ["a", "b"],
      },
    );
    expect(bad.error).toContain("非负");

    const ok = buildChartSeries(
      {
        columns: ["cat", "a", "b"],
        rows: [
          ["x", "10", "1"],
          ["y", "30", "2"],
        ],
        truncated: false,
      },
      {
        type: "pie",
        dimensionColumn: "cat",
        valueColumns: ["a", "b"],
      },
    );
    expect(ok.error).toBeNull();
    expect(ok.series).toHaveLength(1);
    expect(ok.series[0]?.name).toBe("a");
  });
});

describe("serializeQuickChartSvg", () => {
  it("生成独立 SVG：含实心背景、显式配色与系统字体，不含 CSS 变量或 class", () => {
    for (const type of ["line", "bar", "pie"] as const) {
      const series = buildChartSeries(
        {
          columns: ["day", "uv", "pv"],
          rows: [
            ["2026-01-01", "10", "30"],
            ["2026-01-02", "25", "70"],
            ["2026-01-03", "18", "50"],
          ],
          truncated: false,
        },
        {
          type,
          dimensionColumn: "day",
          valueColumns: ["uv", "pv"],
        },
      );
      const svg = serializeQuickChartSvg(series, { width: 720, height: 320 });
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).toContain('<rect x="0" y="0" width="720" height="320" fill="#ffffff"');
      expect(svg).toContain("font-family=");
      expect(svg).not.toContain("var(--");
      expect(svg).not.toContain("class=");
    }
  });

  it("转义 & < > \" ' 并剥离 XML 1.0 非法控制字符（如 \\u0007），确保 DOMParser 往返合法", () => {
    const series = buildChartSeries(
      {
        columns: ["tag", "val&<\"'>\u0007"],
        rows: [
          ["A&B<1>\"x'\u0007\u0000", "15"],
          ["C&D", "30"],
        ],
        truncated: false,
      },
      {
        type: "bar",
        dimensionColumn: "tag",
        valueColumns: ["val&<\"'>\u0007"],
      },
    );

    const svg = serializeQuickChartSvg(series, { width: 640, height: 300 });
    expect(svg).not.toContain("\u0007");
    expect(svg).not.toContain("\u0000");
    expect(svg).toContain("A&amp;B&lt;1&gt;&quot;x&apos;");

    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    expect(parsed.querySelector("parsererror")).toBeNull();
    expect(parsed.documentElement.tagName.toLowerCase()).toBe("svg");
  });

  it("暗色模式使用 Apple #1c1c1e 背景且不含 CSS 变量，饼图采用环形合计标注", () => {
    const series = buildChartSeries(
      {
        columns: ["cat", "amount"],
        rows: [
          ["A", "40"],
          ["B", "60"],
        ],
        truncated: false,
      },
      {
        type: "pie",
        dimensionColumn: "cat",
        valueColumns: ["amount"],
      },
    );

    const darkSvg = serializeQuickChartSvg(series, {
      width: 720,
      height: 320,
      dark: true,
    });
    expect(darkSvg).toContain(
      '<rect x="0" y="0" width="720" height="320" fill="#1c1c1e"',
    );
    expect(darkSvg).toContain("当前展示合计");
    expect(darkSvg).not.toContain("#0f172a");
    expect(darkSvg).not.toContain("var(--");
    expect(darkSvg).not.toContain("class=");
  });

  it("极小非零合计（如 0.001 + 0.002）保留有效数字，不舍入为 0", () => {
    const series = buildChartSeries(
      {
        columns: ["cat", "ratio"],
        rows: [
          ["A", "0.001"],
          ["B", "0.002"],
        ],
        truncated: false,
      },
      {
        type: "pie",
        dimensionColumn: "cat",
        valueColumns: ["ratio"],
      },
    );

    const svg = serializeQuickChartSvg(series, { width: 720, height: 320 });
    expect(svg).toContain(">0.003<");
    expect(svg).not.toContain(">0<");
  });
});

describe("ResultTable Quick Chart toggle", () => {
  const rowSet: RowSet = {
    columns: ["day", "count"],
    rows: [
      ["2026-01-01", "10"],
      ["2026-01-02", "20"],
    ],
    truncated: false,
  };

  it("仅在 showChartToggle=true 时显示图表切换开关，BrowseView 默认不显示", () => {
    const { rerender } = render(
      createElement(ResultTable, {
        rowSet,
        connectionId: "c1",
      }),
    );
    expect(screen.queryByRole("button", { name: "图表视图" })).toBeNull();

    rerender(
      createElement(ResultTable, {
        rowSet,
        connectionId: "c1",
        showChartToggle: true,
      }),
    );
    const chartBtn = screen.getByRole("button", { name: "图表视图" });
    expect(chartBtn).toBeInTheDocument();
    fireEvent.click(chartBtn);
    expect(screen.getByRole("button", { name: "复制 PNG" })).toBeInTheDocument();
  });

  it("方向键移动 activeCell 后按 Enter 打开新游标单元格检查器，而非旧焦点单元格", () => {
    render(
      createElement(ResultTable, {
        rowSet,
        connectionId: "c1",
      }),
    );

    const firstCell = screen.getByTitle("2026-01-01");
    firstCell.focus();
    fireEvent.click(firstCell);
    // 右移到 count 列 "10"，再下移到第 2 行 "20"
    fireEvent.keyDown(firstCell, { key: "ArrowRight" });
    const cell01 = screen.getByTitle("10");
    expect(document.activeElement).toBe(cell01);
    fireEvent.keyDown(cell01, { key: "ArrowDown" });
    const cell11 = screen.getByTitle("20");
    expect(document.activeElement).toBe(cell11);
    fireEvent.keyDown(cell11, { key: "Enter" });

    const inspector = screen.getByRole("complementary", {
      name: "单元格检查器：count",
    });
    expect(inspector).toHaveTextContent("20");
  });
});
