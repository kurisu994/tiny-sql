// BYOK AI 隐私隔离上下文构造与预览（FR-265）
//
// 安全铁律：
// - 本模块仅接收已缓存的 schema 元数据（columns + constraints/foreign_keys）与 SQL/报错/计划文本
// - 严禁引用或读取 RowSet、TableBrowseResult 或任何业务表行数据

import type { AiAssistMode, AiTableSchema } from "@/lib/api/ai";
import type { ExplainNode } from "@/lib/explain";
import type {
  ColumnMeta,
  ConstraintMeta,
  DriverKind,
  TableMeta,
} from "@/lib/tauri-api";

const DEFAULT_MAX_TABLES = 20;

export interface BuildAiSchemasInput {
  tables: TableMeta[];
  columnsByTable: Record<string, ColumnMeta[]>;
  constraintsByTable: Record<string, ConstraintMeta[]>;
  selectedTable?: string | null;
  currentSql?: string;
  maxTables?: number;
}

function isPrimaryKeyColumn(
  column: ColumnMeta,
  constraints: ConstraintMeta[],
): boolean {
  if (column.columnKey.trim().toUpperCase() === "PRI") return true;
  const target = column.name.toLowerCase();
  return constraints.some(
    (c) =>
      c.constraintType === "PRIMARY KEY" &&
      c.columns.some((colName) => colName.toLowerCase() === target),
  );
}

function formatForeignKeys(constraints: ConstraintMeta[]): string[] {
  const result: string[] = [];
  for (const constraint of constraints) {
    if (constraint.constraintType !== "FOREIGN KEY") continue;
    const cols = constraint.columns.join(", ");
    if (constraint.reference && constraint.reference.trim()) {
      const ref = constraint.reference.trim();
      if (/^FOREIGN\s+KEY/i.test(ref)) {
        result.push(`${constraint.name}: ${ref}`);
      } else {
        result.push(`${constraint.name}: (${cols}) -> ${ref}`);
      }
    } else if (cols) {
      result.push(`${constraint.name}: (${cols})`);
    }
  }
  return result;
}

function sqlMentionsTable(sqlLower: string, tableName: string): boolean {
  if (!sqlLower || !tableName) return false;
  return sqlLower.includes(tableName.toLowerCase());
}

/**
 * 从本地已缓存的表/列/外键元数据构造 `AiTableSchema[]`。
 * 优先纳入当前选中表与 SQL 中出现的表，严禁读取任何业务行数据。
 */
export function buildAiTableSchemas(
  input: BuildAiSchemasInput,
): AiTableSchema[] {
  const maxTables = Math.max(1, input.maxTables ?? DEFAULT_MAX_TABLES);
  const sqlLower = (input.currentSql ?? "").toLowerCase();

  // 收集全部拥有缓存列定义的表名（保持确定性去重顺序）
  const knownNames: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (name: string | null | undefined) => {
    if (!name || seen.has(name)) return;
    const cols = input.columnsByTable[name];
    if (!cols || cols.length === 0) return;
    seen.add(name);
    knownNames.push(name);
  };

  addCandidate(input.selectedTable);
  for (const t of input.tables) {
    if (sqlMentionsTable(sqlLower, t.name)) {
      addCandidate(t.name);
    }
  }
  for (const name of Object.keys(input.columnsByTable)) {
    if (sqlMentionsTable(sqlLower, name)) {
      addCandidate(name);
    }
  }
  for (const t of input.tables) {
    addCandidate(t.name);
  }
  for (const name of Object.keys(input.columnsByTable)) {
    addCandidate(name);
  }

  return knownNames.slice(0, maxTables).map((tableName) => {
    const columns = input.columnsByTable[tableName] ?? [];
    const constraints = input.constraintsByTable[tableName] ?? [];
    return {
      tableName,
      columns: columns.map((col) => ({
        name: col.name,
        dataType: col.dataType,
        nullable: col.nullable,
        isPrimaryKey: isPrimaryKeyColumn(col, constraints),
      })),
      foreignKeys: formatForeignKeys(constraints),
    };
  });
}

/** 将已解析的 EXPLAIN 树转为紧凑纯文本摘要，供索引优化模式预览与发送 */
export function summarizeExplainNodes(nodes: ExplainNode[], depth = 0): string {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  for (const node of nodes) {
    const hint = node.hint ? ` [${node.hint}]` : "";
    lines.push(`${indent}- ${node.label}${hint}`);
    if (node.children.length > 0) {
      lines.push(summarizeExplainNodes(node.children, depth + 1));
    }
  }
  return lines.filter(Boolean).join("\n");
}

const MODE_LABELS: Record<AiAssistMode, string> = {
  generate: "生成 / 改写 SQL",
  diagnose: "报错诊断修复",
  optimize: "EXPLAIN 索引优化建议",
};

export interface FormatAiContextPreviewInput {
  mode: AiAssistMode;
  driver: DriverKind;
  prompt: string;
  currentSql: string;
  errorMessage?: string | null;
  explainSummary?: string | null;
  tables: AiTableSchema[];
}

/**
 * 生成「发送上下文预览」纯文本，发送给 AI 前必须向用户完整展示。
 */
export function formatAiContextPreview(
  input: FormatAiContextPreviewInput,
): string {
  const sections: string[] = [];
  sections.push(
    `[模式] ${MODE_LABELS[input.mode]}  |  [方言] ${input.driver}\n[隐私边界] 仅发送以下结构元数据（DDL 摘要）与 SQL，不包含任何业务表行数据。`,
  );

  const trimmedPrompt = input.prompt.trim();
  if (trimmedPrompt) {
    sections.push(`[用户需求]\n${trimmedPrompt}`);
  }

  const trimmedSql = input.currentSql.trim();
  sections.push(`[当前 SQL]\n${trimmedSql || "（空）"}`);

  if (input.mode === "diagnose" || input.errorMessage?.trim()) {
    sections.push(
      `[报错信息]\n${input.errorMessage?.trim() || "（无报错信息）"}`,
    );
  }

  if (input.mode === "optimize" || input.explainSummary?.trim()) {
    sections.push(
      `[EXPLAIN 执行计划]\n${input.explainSummary?.trim() || "（无执行计划摘要）"}`,
    );
  }

  if (input.tables.length === 0) {
    sections.push(
      "[表结构 DDL 摘要]\n（当前无已缓存表结构；可在左侧展开表以加载列与外键定义）",
    );
  } else {
    const ddlBlocks = input.tables.map((table) => {
      const colLines = table.columns.map((col) => {
        const parts = [
          `  ${col.name} ${col.dataType}`,
          col.nullable ? "NULL" : "NOT NULL",
          col.isPrimaryKey ? "PRIMARY KEY" : "",
        ].filter(Boolean);
        return parts.join(" ");
      });
      const fkLines = table.foreignKeys.map((fk) => `  CONSTRAINT ${fk}`);
      return `TABLE ${table.tableName} (\n${[...colLines, ...fkLines].join(",\n")}\n)`;
    });
    sections.push(
      `[表结构 DDL 摘要（共 ${input.tables.length} 张表）]\n${ddlBlocks.join("\n\n")}`,
    );
  }

  return sections.join("\n\n");
}
