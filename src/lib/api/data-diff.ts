// Data Diff（FR-261c）前后端 IPC 封装。
// 使用现有 @/lib/tauri-api 的类型与翻译函数，不修改 tauri-api.ts。

import { invoke } from "@tauri-apps/api/core";

import {
  translateError,
  type ApplyEditsResult,
  type CopyEndpoint,
  type TableEdit,
} from "@/lib/tauri-api";

export type DataDiffEndpoint = CopyEndpoint;

export interface DataDiffCompareInput {
  source: DataDiffEndpoint;
  dest: DataDiffEndpoint;
}

export interface DataDiffApplyInput {
  dest: DataDiffEndpoint;
  pkColumns: string[];
  edits: TableEdit[];
}

export type DataDiffKind = "added" | "modified" | "deleted";

export interface DataDiffRow {
  key: string;
  kind: DataDiffKind;
  pkValues: (string | null)[];
  sourceValues: (string | null)[] | null;
  destValues: (string | null)[] | null;
  changedColumns: number[];
}

export interface DataDiffResult {
  pkColumns: string[];
  sharedColumns: string[];
  sourceTotal: number;
  destTotal: number;
  unchangedCount: number;
  rows: DataDiffRow[];
}

export const DATA_DIFF_ERROR_ZH: Record<string, string> = {
  "error.diff.cross_driver": "不能跨数据库类型对比表数据",
  "error.diff.table_too_large": "数据对比仅支持 1 万行以内的表，当前表超出上限",
  "error.diff.pk_mismatch": "源表与目标表的主键定义不一致，无法按主键对比",
  "error.diff.no_shared_columns": "源表与目标表没有可对比的同名列",
  "error.diff.unsupported_column_type": "暂不支持对比或同步二进制/不可解码列",
};

/** 翻译 Data Diff 错误（优先匹配 diff 专属 key，再回落全局 translateError）。 */
export function translateDataDiffError(error: unknown): string {
  const key =
    typeof error === "string"
      ? error
      : typeof error === "object" &&
          error !== null &&
          "key" in error &&
          typeof Reflect.get(error, "key") === "string"
        ? (Reflect.get(error, "key") as string)
        : null;
  if (key && key in DATA_DIFF_ERROR_ZH) {
    return DATA_DIFF_ERROR_ZH[key];
  }
  return translateError(error);
}

export const dataDiffApi = {
  compare: (input: DataDiffCompareInput) =>
    invoke<DataDiffResult>("db_data_diff_compare", { input }),
  apply: (input: DataDiffApplyInput) =>
    invoke<ApplyEditsResult>("db_data_diff_apply", { input }),
};
