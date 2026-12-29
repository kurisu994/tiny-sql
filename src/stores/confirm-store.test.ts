import { beforeEach, describe, expect, it } from "vitest";

import {
  APP_SHORTCUTS,
  formatShortcut,
  matchesShortcut,
} from "@/components/shared/shortcut-manager";
import {
  confirmDiscardSessionChanges,
  confirmDiscardTabChanges,
  confirmDiscardTabsChanges,
  confirmUnsavedChanges,
  summarizeUnsavedTabs,
} from "@/components/shared/unsaved-changes";
import { useConfirmStore } from "@/stores/confirm-store";
import type { QueryTab } from "@/stores/session-store";

beforeEach(() => {
  useConfirmStore.getState().cancelAll();
});

describe("confirm-store（P0-03 FIFO 队列）", () => {
  it("并发 confirm() 按 FIFO 顺序入队，不覆盖前序 Promise", async () => {
    const p1 = useConfirmStore.getState().confirm({
      title: "第一项",
      message: "删除表 A？",
      danger: true,
    });
    const p2 = useConfirmStore.getState().confirm({
      title: "第二项",
      message: "删除表 B？",
    });
    const p3 = useConfirmStore.getState().confirm({
      title: "第三项",
      message: "删除表 C？",
    });

    const state1 = useConfirmStore.getState();
    expect(state1.current?.title).toBe("第一项");
    expect(state1.pending.map((item) => item.title)).toEqual(["第二项", "第三项"]);
    // 唯一 ID 互不相同
    const ids = new Set([
      state1.current?.id,
      state1.pending[0]?.id,
      state1.pending[1]?.id,
    ]);
    expect(ids.size).toBe(3);

    const id1 = state1.current!.id;
    useConfirmStore.getState().respond(true, id1);
    expect(await p1).toBe(true);

    // 过期 ID 二次响应不得误伤已晋升的第二项
    useConfirmStore.getState().respond(false, id1);
    expect(useConfirmStore.getState().current?.title).toBe("第二项");

    const id2 = useConfirmStore.getState().current!.id;
    useConfirmStore.getState().respond(false, id2);
    expect(await p2).toBe(false);

    expect(useConfirmStore.getState().current?.title).toBe("第三项");
    useConfirmStore.getState().respond(true);
    expect(await p3).toBe(true);

    expect(useConfirmStore.getState().current).toBeNull();
    expect(useConfirmStore.getState().pending).toHaveLength(0);
  });

  it("cancelById 可精准取消排队中的请求且不影响其他项", async () => {
    const p1 = useConfirmStore.getState().confirm({ message: "一" });
    const p2 = useConfirmStore.getState().confirm({ message: "二" });
    const p3 = useConfirmStore.getState().confirm({ message: "三" });

    const queuedId = useConfirmStore.getState().pending[0]!.id;
    useConfirmStore.getState().cancelById(queuedId);

    expect(await p2).toBe(false);
    expect(useConfirmStore.getState().current?.message).toBe("一");
    expect(useConfirmStore.getState().pending.map((item) => item.message)).toEqual([
      "三",
    ]);

    useConfirmStore.getState().respond(true);
    useConfirmStore.getState().respond(true);
    expect(await p1).toBe(true);
    expect(await p3).toBe(true);
  });

  it("cancelAll 会将当前与排队请求全部结算为 false 并清空队列", async () => {
    const p1 = useConfirmStore.getState().confirm({ message: "A" });
    const p2 = useConfirmStore.getState().confirm({ message: "B" });

    useConfirmStore.getState().cancelAll();

    expect(await p1).toBe(false);
    expect(await p2).toBe(false);
    expect(useConfirmStore.getState().current).toBeNull();
    expect(useConfirmStore.getState().pending).toHaveLength(0);
  });
});

describe("unsaved-changes 共享脏状态守卫（P0-06）", () => {
  function sampleBrowseTab(
    editMode: boolean,
    pendingCount: number,
    submitting = false,
  ): QueryTab {
    return {
      id: "t-browse",
      title: "users",
      sqlText: "",
      initialSql: "",
      rowSet: null,
      loadingData: false,
      queryRunning: false,
      currentQueryId: null,
      queryErrorMsg: null,
      selectedTable: "users",
      transaction: null,
      browse: {
        connectionId: "c1",
        database: "app",
        schema: null,
        table: "users",
        filters: [],
        order: null,
        page: 0,
        pageSize: 100,
        total: 1,
        hasNextPage: false,
        editable: true,
        pkColumns: ["id"],
        editMode,
        pendingEdits: Array.from({ length: pendingCount }, (_, idx) => ({
          rowKey: `"${idx + 1}"`,
          kind: "update" as const,
          original: { id: String(idx + 1), name: "old" },
          values: { name: "new" },
        })),
        submitting,
      },
      multiResults: null,
      activeResultIndex: 0,
      lastErrorKey: null,
      filePath: null,
    };
  }

  it("退出编辑态后仍保留 pendingEdits 时依然触发离开确认", async () => {
    const tab = sampleBrowseTab(false, 2);
    const summary = summarizeUnsavedTabs([tab]);
    expect(summary.hasChanges).toBe(true);
    expect(summary.hasBlockingOperations).toBe(false);
    expect(summary.pendingEditCount).toBe(2);

    const decision = confirmDiscardTabChanges(tab, { actionLabel: "关闭标签页" });
    expect(useConfirmStore.getState().current?.danger).toBe(true);
    expect(useConfirmStore.getState().current?.message).toContain("2 条未提交的表格编辑");

    useConfirmStore.getState().respond(false);
    expect(await decision).toBe(false);
  });

  it("表格编辑 submitting 提交在途时阻断关闭与离开，绝不返回 true 丢弃标签页", async () => {
    const tab = sampleBrowseTab(true, 1, true);
    const summary = summarizeUnsavedTabs([tab]);
    expect(summary.hasChanges).toBe(true);
    expect(summary.hasBlockingOperations).toBe(true);
    expect(summary.submittingEditTabs).toBe(1);
    expect(summary.pendingEditTabs).toBe(0);

    const tabDecision = confirmDiscardTabChanges(tab, { actionLabel: "关闭标签页" });
    expect(useConfirmStore.getState().current?.hideCancel).toBe(true);
    expect(useConfirmStore.getState().current?.message).toContain("正在向数据库提交修改");
    // 即使用户点了「知道了」，阻断守卫也必须返回 false
    useConfirmStore.getState().respond(true);
    expect(await tabDecision).toBe(false);

    const sessionDecision = confirmDiscardSessionChanges([tab], {
      actionLabel: "断开连接",
    });
    expect(useConfirmStore.getState().current?.hideCancel).toBe(true);
    useConfirmStore.getState().respond(true);
    expect(await sessionDecision).toBe(false);
  });

  it("无未保存改动时直接放行，不弹确认框", async () => {
    expect(await confirmUnsavedChanges(false)).toBe(true);
    expect(useConfirmStore.getState().current).toBeNull();
  });

  function sampleSqlTab(overrides: Partial<QueryTab> = {}): QueryTab {
    return {
      id: "t-sql",
      title: "查询 1",
      sqlText: "SELECT * FROM orders",
      initialSql: "SELECT 1",
      rowSet: null,
      loadingData: false,
      queryRunning: false,
      currentQueryId: null,
      queryErrorMsg: null,
      selectedTable: null,
      transaction: null,
      browse: null,
      multiResults: null,
      activeResultIndex: 0,
      lastErrorKey: null,
      filePath: null,
      lastExecutionMs: null,
      ...overrides,
    };
  }

  it("草稿自动落盘协同：会话切换忽略自由查询标签，但严格守护外部 SQL 文件、事务与运行中查询", async () => {
    const scratchTab = sampleSqlTab({ id: "t-scratch", filePath: null });
    const fileTab = sampleSqlTab({
      id: "t-file",
      title: "report.sql",
      filePath: "/tmp/report.sql",
    });

    // 默认 includeScratchSqlTabs = true 计入自由查询标签
    const defaultSummary = summarizeUnsavedTabs([scratchTab]);
    expect(defaultSummary.hasChanges).toBe(true);
    expect(defaultSummary.dirtySqlTabs).toBe(1);
    expect(defaultSummary.reasons[0]).toContain("未保存的 SQL 标签页");

    // includeScratchSqlTabs = false 忽略自由查询，仅计入外部 SQL 文件并区分文案
    const sessionSummaryOnlyScratch = summarizeUnsavedTabs([scratchTab], {
      includeScratchSqlTabs: false,
    });
    expect(sessionSummaryOnlyScratch.hasChanges).toBe(false);
    expect(sessionSummaryOnlyScratch.dirtySqlTabs).toBe(0);

    const sessionSummaryWithFile = summarizeUnsavedTabs([scratchTab, fileTab], {
      includeScratchSqlTabs: false,
    });
    expect(sessionSummaryWithFile.hasChanges).toBe(true);
    expect(sessionSummaryWithFile.dirtySqlTabs).toBe(1);
    expect(sessionSummaryWithFile.reasons[0]).toContain("未保存的 SQL 文件标签页");

    // confirmDiscardSessionChanges 对纯自由查询草稿直接放行，不弹红色丢弃警告
    expect(
      await confirmDiscardSessionChanges([scratchTab], {
        actionLabel: "切换连接",
      }),
    ).toBe(true);
    expect(useConfirmStore.getState().current).toBeNull();

    // 对外部 SQL 文件未保存修改必须弹窗拦截
    const fileDecision = confirmDiscardSessionChanges([scratchTab, fileTab], {
      actionLabel: "断开连接",
    });
    expect(useConfirmStore.getState().current?.message).toContain(
      "1 个未保存的 SQL 文件标签页",
    );
    useConfirmStore.getState().respond(false);
    expect(await fileDecision).toBe(false);

    // 对活跃事务与运行中查询依然严格拦截
    const txTab = sampleSqlTab({
      id: "t-tx",
      sqlText: "SELECT 1",
      initialSql: "SELECT 1",
      transaction: { sessionId: "tx-1", inTransaction: true },
    });
    const txDecision = confirmDiscardSessionChanges([txTab], {
      actionLabel: "断开连接",
    });
    expect(useConfirmStore.getState().current?.message).toContain("未提交的数据库事务");
    useConfirmStore.getState().respond(false);
    expect(await txDecision).toBe(false);

    const runningTab = sampleSqlTab({
      id: "t-run",
      sqlText: "SELECT 1",
      initialSql: "SELECT 1",
      queryRunning: true,
    });
    const runDecision = confirmDiscardSessionChanges([runningTab], {
      actionLabel: "断开连接",
    });
    expect(useConfirmStore.getState().current?.message).toContain("正在执行的查询");
    useConfirmStore.getState().respond(false);
    expect(await runDecision).toBe(false);

    // 关闭单标签与批量关闭标签仍对自由查询草稿弹确认框（关闭后会移出草稿）
    const closeSingle = confirmDiscardTabChanges(scratchTab, {
      actionLabel: "关闭标签页",
    });
    expect(useConfirmStore.getState().current?.message).toContain("1 个未保存的 SQL 标签页");
    useConfirmStore.getState().respond(false);
    expect(await closeSingle).toBe(false);

    const closeBatch = confirmDiscardTabsChanges([scratchTab], {
      actionLabel: "关闭其他标签页",
    });
    expect(useConfirmStore.getState().current?.message).toContain("1 个未保存的 SQL 标签页");
    useConfirmStore.getState().respond(true);
    expect(await closeBatch).toBe(true);
  });
});

describe("shortcut-manager 精确修饰键与平台展示", () => {
  it("Cmd+S 严格拒绝 Option+Cmd+S 与 Ctrl+Cmd+S 串扰", () => {
    const cmdS = {
      key: "s",
      code: "KeyS",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    const optCmdS = {
      key: "ß",
      code: "KeyS",
      metaKey: true,
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
    };
    const ctrlCmdS = {
      key: "s",
      code: "KeyS",
      metaKey: true,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
    };

    expect(matchesShortcut(cmdS, APP_SHORTCUTS.saveSql, { isMac: true })).toBe(true);
    expect(matchesShortcut(optCmdS, APP_SHORTCUTS.saveSql, { isMac: true })).toBe(false);
    expect(matchesShortcut(ctrlCmdS, APP_SHORTCUTS.saveSql, { isMac: true })).toBe(false);
    expect(
      matchesShortcut(optCmdS, APP_SHORTCUTS.toggleConnectionSidebar, { isMac: true }),
    ).toBe(true);
  });

  it("IME 输入合成态不触发快捷键，且跨平台展示标签规范", () => {
    expect(
      matchesShortcut(
        {
          key: "Enter",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          isComposing: true,
        },
        APP_SHORTCUTS.executeQuery,
        { isMac: true },
      ),
    ).toBe(false);

    expect(formatShortcut(APP_SHORTCUTS.saveSql, { isMac: true })).toBe("⌘S");
    expect(formatShortcut(APP_SHORTCUTS.toggleConnectionSidebar, { isMac: true })).toBe(
      "⌥⌘S",
    );
    expect(formatShortcut(APP_SHORTCUTS.executeQuery, { isMac: true })).toBe("⌘↩");
    expect(formatShortcut(APP_SHORTCUTS.toggleConnectionSidebar, { isMac: false })).toBe(
      "Ctrl+Alt+S",
    );
  });
});
