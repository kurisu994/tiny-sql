// 查询工作台草稿（按连接加密持久化）IPC 封装，由 tauri-api.ts 统一 re-export。
//
// 所有查询草稿统一加密存储在后端 workbench_drafts.enc，禁止写入 localStorage / sessionStorage。

import { invoke } from "@tauri-apps/api/core";

/** 单个查询 Tab 的持久化草稿 */
export interface WorkbenchTabDraft {
  id: string;
  title: string;
  sqlText: string;
  filePath: string | null;
}

/** 单条连接的查询工作台草稿集合 */
export interface ConnectionWorkbenchDrafts {
  connectionId: string;
  activeTabId: string | null;
  tabs: WorkbenchTabDraft[];
  updatedAt: string;
}

/** 保存连接查询工作台草稿的输入参数 */
export interface SaveWorkbenchDraftsInput {
  connectionId: string;
  activeTabId: string | null;
  tabs: WorkbenchTabDraft[];
}

/** 查询工作台草稿持久化 Tauri command 封装 */
export const workbenchDraftsApi = {
  /** 加载指定连接的已保存查询草稿；锁定态会由后端拒绝 */
  load: (connectionId: string) =>
    invoke<ConnectionWorkbenchDrafts | null>("workbench_drafts_load", {
      connectionId,
    }),
  /** 保存指定连接的未关闭查询 Tab 草稿列表与当前激活 Tab */
  save: (input: SaveWorkbenchDraftsInput) =>
    invoke<void>("workbench_drafts_save", {
      input: {
        connectionId: input.connectionId,
        activeTabId: input.activeTabId,
        tabs: input.tabs.map((tab) => ({
          id: tab.id,
          title: tab.title,
          sqlText: tab.sqlText,
          filePath: tab.filePath ?? null,
        })),
      },
    }),
  /** 清理指定连接的已保存草稿 */
  clear: (connectionId: string) =>
    invoke<void>("workbench_drafts_clear", { connectionId }),
};
