// 加密 SQL 收藏夹全局状态（zustand）

import { create } from "zustand";

import {
  snippetApi,
  type SnippetInput,
  type SqlSnippet,
} from "@/lib/api/snippets";
import { isTauriRuntime, translateError } from "@/lib/tauri-api";

interface SnippetState {
  snippets: SqlSnippet[];
  loading: boolean;
  initialized: boolean;
  error: string | null;
  /** 拉取全部收藏片段 */
  load: () => Promise<void>;
  /** 新增或更新片段并刷新列表 */
  upsert: (input: SnippetInput) => Promise<SqlSnippet | null>;
  /** 删除指定片段 */
  remove: (id: string) => Promise<void>;
  /** 主密码锁定或重置时清空内存中的明文片段 */
  reset: () => void;
}

export const useSnippetStore = create<SnippetState>((set, get) => ({
  snippets: [],
  loading: false,
  initialized: false,
  error: null,

  load: async () => {
    set({ loading: true });
    if (!isTauriRuntime()) {
      set({ snippets: [], loading: false, initialized: true, error: null });
      return;
    }
    try {
      const snippets = await snippetApi.list();
      set({ snippets, error: null });
    } catch (e) {
      set({ error: translateError(e) });
    } finally {
      set({ loading: false, initialized: true });
    }
  },

  upsert: async (input) => {
    try {
      const saved = await snippetApi.upsert(input);
      const rest = get().snippets.filter((item) => item.id !== saved.id);
      const next = [saved, ...rest].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
      set({ snippets: next, error: null });
      return saved;
    } catch (e) {
      set({ error: translateError(e) });
      return null;
    }
  },

  remove: async (id) => {
    try {
      await snippetApi.remove(id);
      set({
        snippets: get().snippets.filter((item) => item.id !== id),
        error: null,
      });
    } catch (e) {
      set({ error: translateError(e) });
    }
  },

  reset: () => set({ snippets: [], loading: false, initialized: false, error: null }),
}));
