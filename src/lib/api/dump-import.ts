// SQL Dump 流式导入与进度事件薄封装。
//
// 复用 `tauri-api.ts` 导出的事件常量、载荷类型与 `dbApi.importDump`，
// 与后端流式进度及 `db_query_cancel` 取消契约保持单一事实源。

import { listen } from "@tauri-apps/api/event";

import {
  dbApi,
  DUMP_IMPORT_PROGRESS_EVENT,
  isTauriRuntime,
  type DumpImportProgressPayload,
  type ImportDumpResult,
} from "@/lib/tauri-api";

export { DUMP_IMPORT_PROGRESS_EVENT, type DumpImportProgressPayload };

/** 带实时进度与可取消能力的 SQL dump 导入入参 */
export interface ImportDumpWithProgressInput {
  database: string;
  schema: string | null;
  path: string;
  queryId: string;
}

/**
 * 调用后端流式导入 SQL dump，并在导入期间订阅实时进度事件。
 *
 * `finally` 中始终释放事件监听，避免取消或报错后泄漏 listener。
 */
export async function importDumpWithProgress(
  id: string,
  input: ImportDumpWithProgressInput,
  onProgress?: (payload: DumpImportProgressPayload) => void,
): Promise<ImportDumpResult> {
  let unlisten: (() => void) | null = null;
  if (onProgress && isTauriRuntime()) {
    try {
      unlisten = await listen<DumpImportProgressPayload>(
        DUMP_IMPORT_PROGRESS_EVENT,
        (event) => {
          const payload = event.payload;
          if (!payload || payload.queryId !== input.queryId) return;
          onProgress(payload);
        },
      );
    } catch {
      // 非完整事件环境下优雅降级，不阻断导入执行
      unlisten = null;
    }
  }

  try {
    return await dbApi.importDump(
      id,
      input.database,
      input.schema,
      input.path,
      input.queryId,
    );
  } finally {
    if (unlisten) {
      unlisten();
    }
  }
}
