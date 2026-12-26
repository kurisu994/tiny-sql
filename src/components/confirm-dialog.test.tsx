import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONFIRM_PROMOTION_GUARD_MS,
  ConfirmDialog,
} from "@/components/confirm-dialog";
import { useConfirmStore } from "@/stores/confirm-store";

beforeEach(() => {
  useConfirmStore.getState().cancelAll();
});

afterEach(() => {
  useConfirmStore.getState().cancelAll();
  cleanup();
});

describe("ConfirmDialog（P0-03 & Apple HIG）", () => {
  it("渲染 z-[70]、AlertDialogMedia 图标、多行换行、目标身份与 SQL 滚动预览，且危险操作默认聚焦取消按钮", async () => {
    render(<ConfirmDialog />);

    let resultPromise!: Promise<boolean>;
    act(() => {
      resultPromise = useConfirmStore.getState().confirm({
        title: "删除数据表",
        message: "第一行说明\n第二行不可撤销提示",
        confirmText: "永久删除",
        cancelText: "取消",
        danger: true,
        sql: "DROP TABLE `orders`;",
        target: {
          connectionName: "payment-prod",
          driver: "mysql",
          env: "prod",
          database: "finance",
          table: "orders",
          readonly: false,
        },
      });
    });

    const content = await screen.findByRole("alertdialog");
    expect(content.className).toContain("z-[70]");
    expect(document.querySelector('[data-slot="alert-dialog-overlay"]')?.className).toContain(
      "z-[70]",
    );
    expect(document.querySelector('[data-slot="alert-dialog-media"]')).toBeInTheDocument();

    // 多行消息与等宽 SQL 预览区
    const desc = document.querySelector('[data-slot="alert-dialog-description"]');
    expect(desc?.className).toContain("whitespace-pre-line");
    expect(desc?.textContent).toContain("第一行说明\n第二行不可撤销提示");

    const sqlPreview = document.querySelector('[data-slot="confirm-sql-preview"]');
    expect(sqlPreview?.textContent).toBe("DROP TABLE `orders`;");
    expect(sqlPreview?.className).toContain("font-mono");

    // 生产环境身份徽章保留完整文字
    expect(screen.getByText("生产")).toBeInTheDocument();
    expect(screen.getByText("payment-prod")).toBeInTheDocument();
    expect(screen.getByText("finance.orders")).toBeInTheDocument();

    // 危险确认默认聚焦取消按钮，防止裸按 Enter 误触发
    const cancelBtn = screen.getByRole("button", { name: "取消" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });

    fireEvent.click(cancelBtn);
    expect(await resultPromise).toBe(false);
  });

  it("FIFO 队列连续点击确认不会误取消队列中的下一条请求", async () => {
    render(<ConfirmDialog />);

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    act(() => {
      firstPromise = useConfirmStore.getState().confirm({
        title: "确认一",
        message: "执行第一项",
        confirmText: "继续一",
      });
      secondPromise = useConfirmStore.getState().confirm({
        title: "确认二",
        message: "执行第二项",
        confirmText: "继续二",
        danger: true,
      });
    });

    expect(await screen.findByText("确认一")).toBeInTheDocument();
    expect(screen.getByText("另有 1 项待确认")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "继续一" }));
    expect(await firstPromise).toBe(true);

    // 第二项必须保持打开，并且危险确认重新聚焦到取消按钮
    expect(await screen.findByText("确认二")).toBeInTheDocument();
    const cancelBtn = screen.getByRole("button", { name: "取消" });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancelBtn);
    });

    fireEvent.click(cancelBtn);
    expect(await secondPromise).toBe(false);
  });

  it("双击或快速连击确认按钮不会误批准队列中刚晋升的下一条危险确认", async () => {
    vi.useFakeTimers();
    try {
      render(<ConfirmDialog />);

      let firstResolved: boolean | null = null;
      let secondResolved: boolean | null = null;
      act(() => {
        void useConfirmStore
          .getState()
          .confirm({
            title: "第一步",
            message: "执行普通确认",
            confirmText: "确认执行",
          })
          .then((ok) => {
            firstResolved = ok;
          });
        void useConfirmStore
          .getState()
          .confirm({
            title: "第二步（高危）",
            message: "确定清空整张表？",
            confirmText: "确认清空",
            danger: true,
          })
          .then((ok) => {
            secondResolved = ok;
          });
      });

      const firstBtn = screen.getByRole("button", { name: "确认执行" });
      // 模拟双击：第一击批准第一步，紧接着的第二击（detail=2 与同步连点）不得批准第二步
      fireEvent.click(firstBtn, { detail: 1 });
      await act(async () => {
        await Promise.resolve();
      });
      expect(firstResolved).toBe(true);
      expect(screen.getByText("第二步（高危）")).toBeInTheDocument();

      const secondBtn = screen.getByRole("button", { name: "确认清空" });
      expect(secondBtn).toBeDisabled();
      fireEvent.click(secondBtn, { detail: 2 });
      fireEvent.click(secondBtn, { detail: 1 });
      await act(async () => {
        await Promise.resolve();
      });
      expect(secondResolved).toBeNull();
      expect(useConfirmStore.getState().current?.title).toBe("第二步（高危）");

      // 冷却期结束后允许用户显式确认
      act(() => {
        vi.advanceTimersByTime(CONFIRM_PROMOTION_GUARD_MS + 10);
      });
      expect(screen.getByRole("button", { name: "确认清空" })).not.toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "确认清空" }), { detail: 1 });
      await act(async () => {
        await Promise.resolve();
      });
      expect(secondResolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
