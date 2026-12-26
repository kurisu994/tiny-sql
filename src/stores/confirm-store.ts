// 全局确认弹窗状态（zustand，P0-03）
//
// 用法接近 window.confirm 但返回 Promise，由顶层挂载的 <ConfirmDialog /> 渲染：
//   if (!(await confirm({ message: "确定？", danger: true }))) return;
//
// 内部采用带唯一 ID 的 FIFO 队列：并发调用 confirm() 不会覆盖前序 Promise，
// 前一条结算后自动按入队顺序弹出下一条，且按请求 ID 防重复结算。

import { create } from "zustand";

import type { OperationTarget } from "@/components/shared/operation-target";

export interface ConfirmOptions {
  title?: string;
  message: string;
  /** 确认按钮文案，默认「确定」 */
  confirmText?: string;
  /** 取消按钮文案，默认「取消」 */
  cancelText?: string;
  /** 危险操作：确认按钮显示为红色，且默认聚焦取消按钮 */
  danger?: boolean;
  /** 仅展示单确认按钮的阻断提示（隐藏取消按钮，例如编辑提交中禁止关闭） */
  hideCancel?: boolean;
  /** 可选 SQL 预览（等宽可滚动代码块展示） */
  sql?: string;
  /** 可选详情文本（支持多行换行与可滚动展示） */
  detail?: string;
  /** 可选操作目标摘要（连接 / 环境 / 库 / Schema / 表 / 只读） */
  target?: OperationTarget | null;
}

/** 已入队的单条确认请求，附带唯一 ID 以防止重复响应或错位结算 */
export interface ConfirmRequest extends ConfirmOptions {
  id: string;
  resolve: (ok: boolean) => void;
}

let confirmSeq = 0;

function nextConfirmId(): string {
  confirmSeq += 1;
  return `confirm_${confirmSeq}`;
}

interface ConfirmState {
  /** 当前展示中的确认请求（队列头；null 表示无弹窗） */
  current: ConfirmRequest | null;
  /** 排队等待中的后续确认请求（FIFO 顺序） */
  pending: ConfirmRequest[];
  /** 唤起确认弹窗（已有弹窗时自动排入 FIFO 队列），返回用户是否确认 */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  /** 由弹窗按钮回填结果并切到队列下一条；传入 id 时仅当匹配当前请求才生效 */
  respond: (ok: boolean, id?: string) => void;
  /** 取消指定 ID 的确认请求（无论正在展示还是仍在排队）并结算为 false */
  cancelById: (id: string) => void;
  /** 取消当前及全部排队中的确认请求（会话销毁 / 锁屏清理用），全部结算为 false */
  cancelAll: () => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  current: null,
  pending: [],

  confirm: (options) =>
    new Promise<boolean>((resolve) => {
      const request: ConfirmRequest = {
        ...options,
        id: nextConfirmId(),
        resolve,
      };
      set((state) => {
        if (state.current === null) {
          return { current: request };
        }
        return { pending: [...state.pending, request] };
      });
    }),

  respond: (ok, id) => {
    const { current, pending } = get();
    if (!current) return;
    if (id !== undefined && current.id !== id) return;
    const [next, ...rest] = pending;
    // 先更新队列再 resolve，保证调用方在 .then() 内立刻再次 confirm() 时状态一致
    set({ current: next ?? null, pending: rest });
    current.resolve(ok);
  },

  cancelById: (id) => {
    const { current, pending } = get();
    if (current?.id === id) {
      get().respond(false, id);
      return;
    }
    const target = pending.find((item) => item.id === id);
    if (!target) return;
    set({ pending: pending.filter((item) => item.id !== id) });
    target.resolve(false);
  },

  cancelAll: () => {
    const { current, pending } = get();
    if (!current && pending.length === 0) return;
    const all = current ? [current, ...pending] : [...pending];
    set({ current: null, pending: [] });
    for (const item of all) {
      item.resolve(false);
    }
  },
}));
