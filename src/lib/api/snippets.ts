// 加密 SQL 收藏夹（snippets.enc）IPC 封装

import { invoke } from "@tauri-apps/api/core";

/** 单条已保存的 SQL 收藏片段 */
export interface SqlSnippet {
  id: string;
  title: string;
  sql: string;
  /** null 表示全局通用；非空表示绑定特定连接 id */
  connectionId: string | null;
  description: string;
  updatedAt: string;
}

/** 新增或更新 SQL 收藏片段的入参 */
export interface SnippetInput {
  id?: string | null;
  title: string;
  sql: string;
  connectionId?: string | null;
  description?: string;
}

/** SQL 收藏夹相关 Tauri command */
export const snippetApi = {
  /** 列出全部 SQL 收藏片段（按最近更新时间倒序） */
  list: () => invoke<SqlSnippet[]>("snippet_list"),
  /** 新增或更新一条 SQL 收藏片段 */
  upsert: (input: SnippetInput) =>
    invoke<SqlSnippet>("snippet_upsert", {
      input: {
        id: input.id ?? null,
        title: input.title,
        sql: input.sql,
        connectionId: input.connectionId ?? null,
        description: input.description ?? "",
      },
    }),
  /** 删除指定 id 的 SQL 收藏片段 */
  remove: (id: string) => invoke<void>("snippet_delete", { id }),
};
