// 统一脏状态离开确认辅助模块（P0-06）
//
// 覆盖未保存 SQL、未提交表格编辑（含退出编辑态后保留的草稿）、
// 正在提交中的表格编辑（阻断离开，防止关闭 tab 后远端事务仍落库）、
// 进行中事务与运行中查询，统一经 confirm-store FIFO 队列向用户确认或提示。

import type { OperationTarget } from "@/components/shared/operation-target";
import { useConfirmStore } from "@/stores/confirm-store";
import type { QueryTab } from "@/stores/session-store";

/** 一组标签页的未提交状态汇总 */
export interface UnsavedChangesSummary {
  hasChanges: boolean;
  /** 是否存在不可安全丢弃的在途提交操作（如表格编辑正在提交中） */
  hasBlockingOperations: boolean;
  /** 正在向数据库提交表格编辑的标签数（必须等待完成，禁止直接丢弃关闭） */
  submittingEditTabs: number;
  /** 有未保存 SQL 改动的标签数 */
  dirtySqlTabs: number;
  /** 有未提交表格编辑草稿的标签数（不含正在提交中的标签，无论 editMode 开关） */
  pendingEditTabs: number;
  /** 未提交表格编辑总条数（不含正在提交中的标签） */
  pendingEditCount: number;
  /** 仍处于未提交事务中的标签数 */
  activeTransactions: number;
  /** 正在执行查询的标签数 */
  runningQueries: number;
  /** 人类可读的风险说明列表 */
  reasons: string[];
}

/** 汇总未保存标签时的筛选选项 */
export interface SummarizeUnsavedTabsOptions {
  /** 是否将自动持久化的自由查询标签（无外部 filePath）计入未保存 SQL；默认 true */
  includeScratchSqlTabs?: boolean;
}

/** 脏状态确认参数 */
export interface ConfirmUnsavedOptions {
  /** 弹窗标题，默认「存在未保存的更改」 */
  title?: string;
  /** 触发离开的动作名称，例如「关闭标签页」「断开连接」「重启更新」 */
  actionLabel?: string;
  /** 自定义主体提示，省略时根据动作与原因自动拼接 */
  message?: string;
  /** 可选附加详情（等宽滚动区展示） */
  detail?: string;
  /** 确认按钮文案，默认「丢弃并继续」 */
  confirmText?: string;
  /** 取消按钮文案，默认「取消」 */
  cancelText?: string;
  /** 可选操作目标身份摘要 */
  target?: OperationTarget | null;
  /** 可选覆盖是否计入自由查询草稿标签 */
  includeScratchSqlTabs?: boolean;
}

/** 判断浏览标签是否存在未提交编辑草稿（不依赖 editMode 开关，堵住 P0-06 漏口）。 */
export function hasUnsavedBrowseEdits(tab: QueryTab | null | undefined): boolean {
  return Boolean(
    tab?.browse && (tab.browse.submitting || tab.browse.pendingEdits.length > 0),
  );
}

/** 汇总一组标签页中所有尚未保存、正在提交或正在进行的风险状态。 */
export function summarizeUnsavedTabs(
  tabs: readonly QueryTab[],
  options?: SummarizeUnsavedTabsOptions,
): UnsavedChangesSummary {
  const includeScratchSqlTabs = options?.includeScratchSqlTabs ?? true;
  let submittingEditTabs = 0;
  let dirtySqlTabs = 0;
  let pendingEditTabs = 0;
  let pendingEditCount = 0;
  let activeTransactions = 0;
  let runningQueries = 0;

  for (const tab of tabs) {
    if (tab.browse) {
      if (tab.browse.submitting) {
        submittingEditTabs += 1;
      } else if (tab.browse.pendingEdits.length > 0) {
        pendingEditTabs += 1;
        pendingEditCount += tab.browse.pendingEdits.length;
      }
    } else if (tab.sqlText !== tab.initialSql) {
      if (includeScratchSqlTabs || Boolean(tab.filePath)) {
        dirtySqlTabs += 1;
      }
    }
    if (tab.transaction?.inTransaction) {
      activeTransactions += 1;
    }
    if (tab.queryRunning) {
      runningQueries += 1;
    }
  }

  const reasons: string[] = [];
  if (submittingEditTabs > 0) {
    reasons.push(`${submittingEditTabs} 个标签页正在提交表格编辑，请等待提交完成`);
  }
  if (pendingEditCount > 0) {
    reasons.push(`${pendingEditCount} 条未提交的表格编辑（涉及 ${pendingEditTabs} 个标签页）`);
  }
  if (activeTransactions > 0) {
    reasons.push(`${activeTransactions} 个未提交的数据库事务（继续将自动回滚）`);
  }
  if (dirtySqlTabs > 0) {
    reasons.push(
      includeScratchSqlTabs
        ? `${dirtySqlTabs} 个未保存的 SQL 标签页`
        : `${dirtySqlTabs} 个未保存的 SQL 文件标签页`,
    );
  }
  if (runningQueries > 0) {
    reasons.push(`${runningQueries} 个正在执行的查询（继续将被取消）`);
  }

  return {
    hasChanges: reasons.length > 0,
    hasBlockingOperations: submittingEditTabs > 0,
    submittingEditTabs,
    dirtySqlTabs,
    pendingEditTabs,
    pendingEditCount,
    activeTransactions,
    runningQueries,
    reasons,
  };
}

/** 存在在途表格编辑提交时弹出阻断提示并始终返回 false，防止关闭标签后远端事务仍写入。 */
async function blockWhileSubmitting(
  submittingCount: number,
  actionLabel: string,
  target?: OperationTarget | null,
): Promise<false> {
  await useConfirmStore.getState().confirm({
    title: "正在提交表格编辑",
    message: `当前有 ${submittingCount} 个标签页正在向数据库提交修改，无法${actionLabel}。请等待提交完成后再试。`,
    confirmText: "知道了",
    hideCancel: true,
    danger: false,
    target: target ?? null,
  });
  return false;
}

/**
 * 通用脏状态确认：
 * 当 hasChanges 为 false 时直接返回 true；否则通过全局 confirm-store 弹出危险确认。
 */
export async function confirmUnsavedChanges(
  hasChanges: boolean,
  options: ConfirmUnsavedOptions = {},
): Promise<boolean> {
  if (!hasChanges) return true;
  const action = options.actionLabel?.trim() || "继续操作";
  return useConfirmStore.getState().confirm({
    title: options.title ?? "存在未保存的更改",
    message:
      options.message ??
      `当前存在尚未保存或未提交的修改，${action}将会丢失这些更改。确定继续吗？`,
    detail: options.detail,
    target: options.target ?? null,
    confirmText: options.confirmText ?? "丢弃并继续",
    cancelText: options.cancelText ?? "取消",
    danger: true,
  });
}

/** 关闭或重置单个标签页前的统一离开保护（关闭会移出草稿，保留对自由查询标签的确认）。 */
export async function confirmDiscardTabChanges(
  tab: QueryTab,
  options: ConfirmUnsavedOptions = {},
): Promise<boolean> {
  const summary = summarizeUnsavedTabs([tab], {
    includeScratchSqlTabs: options.includeScratchSqlTabs ?? true,
  });
  if (!summary.hasChanges) return true;
  const action = options.actionLabel?.trim() || "关闭标签页";
  if (summary.hasBlockingOperations) {
    return blockWhileSubmitting(summary.submittingEditTabs, action, options.target);
  }
  const reasonLines = summary.reasons.map((item) => `• ${item}`).join("\n");
  return confirmUnsavedChanges(true, {
    ...options,
    title: options.title ?? `确认${action}`,
    message:
      options.message ??
      `「${tab.title}」存在以下未完成状态，${action}将丢弃或中断它们：\n${reasonLines}`,
  });
}

/** 批量关闭多个标签页（如关闭其他 / 关闭右侧）前的统一离开保护。 */
export async function confirmDiscardTabsChanges(
  tabs: readonly QueryTab[],
  options: ConfirmUnsavedOptions = {},
): Promise<boolean> {
  if (tabs.length === 0) return true;
  const summary = summarizeUnsavedTabs(tabs, {
    includeScratchSqlTabs: options.includeScratchSqlTabs ?? true,
  });
  if (!summary.hasChanges) return true;
  const action = options.actionLabel?.trim() || "关闭标签页";
  if (summary.hasBlockingOperations) {
    return blockWhileSubmitting(summary.submittingEditTabs, action, options.target);
  }
  const reasonLines = summary.reasons.map((item) => `• ${item}`).join("\n");
  return confirmUnsavedChanges(true, {
    ...options,
    title: options.title ?? `确认${action}`,
    message:
      options.message ??
      `即将关闭的标签页存在以下未完成状态，${action}将丢弃或中断它们：\n${reasonLines}`,
  });
}

/**
 * 断开连接、删除连接、切换会话或更新重启前的全会话离开保护：
 * - 自由查询标签会自动加密落盘到 `workbench_drafts.enc`，默认不计入丢弃警告；
 * - 严格守护外部 `.sql` 文件未保存修改、表格编辑草稿/在途提交、进行中事务与运行中查询。
 */
export async function confirmDiscardSessionChanges(
  tabs: readonly QueryTab[],
  options: ConfirmUnsavedOptions = {},
): Promise<boolean> {
  const summary = summarizeUnsavedTabs(tabs, {
    includeScratchSqlTabs: options.includeScratchSqlTabs ?? false,
  });
  if (!summary.hasChanges) return true;
  const action = options.actionLabel?.trim() || "离开当前会话";
  if (summary.hasBlockingOperations) {
    return blockWhileSubmitting(summary.submittingEditTabs, action, options.target);
  }
  const reasonLines = summary.reasons.map((item) => `• ${item}`).join("\n");
  return confirmUnsavedChanges(true, {
    ...options,
    title: options.title ?? `确认${action}`,
    message:
      options.message ??
      `当前会话存在未完成工作，${action}将丢弃未保存内容并回滚未提交事务：\n${reasonLines}`,
  });
}
