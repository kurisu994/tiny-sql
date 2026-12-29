"use client";

import { useRef, useState } from "react";
import {
  BookmarkIcon,
  Code2Icon,
  CopyIcon,
  FileCode2Icon,
  FolderOpenIcon,
  HistoryIcon,
  PencilIcon,
  PlusIcon,
  SaveAllIcon,
  SaveIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";

import { HistoryPanel } from "@/components/history-panel";
import { formatOperationPath } from "@/components/shared/operation-target";
import {
  APP_SHORTCUTS,
  formatShortcut,
  hasActiveModalLayer,
} from "@/components/shared/shortcut-manager";
import {
  confirmDiscardTabsChanges,
  confirmUnsavedChanges,
  hasUnsavedBrowseEdits,
} from "@/components/shared/unsaved-changes";
import { SnippetPanel } from "@/components/snippet-panel";
import { Badge } from "@/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { SqlSnippet } from "@/lib/api/snippets";
import { computeTabCloseBatch } from "@/lib/session-ux-helpers";
import {
  sqlFileApi,
  type RecentFileEntry,
  type StoredConnection,
} from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { isTabDirty, useSessionStore, type QueryTab } from "@/stores/session-store";

export interface TabStripProps {
  connection: StoredConnection;
  connected: boolean;
  tabs: QueryTab[];
  activeTabId: string | null;
  activeTab: QueryTab | null;
  onSelectTab: (tabId: string) => void;
  onNewTab: () => void;
  onRenameTab?: (tabId: string, title: string) => void;
  /** 右键复制标签页（缺省直接委托 sessionStore.duplicateTab） */
  onDuplicateTab?: (tabId: string) => void;
  onCloseTab: (tab: QueryTab) => void;
  /** 右键关闭其他标签页（缺省内建脏状态确认后关闭） */
  onCloseOtherTabs?: (tab: QueryTab) => void;
  /** 右键关闭右侧标签页（缺省内建脏状态确认后关闭） */
  onCloseTabsToRight?: (tab: QueryTab) => void;
  onOpenFileDialog: () => void;
  onOpenRecentFile: (path: string) => void;
  onSaveTab: (tab: QueryTab, saveAs?: boolean) => void;
  onPickHistorySql: (sql: string) => void;
  onOpenHistoryInNewTab: (sql: string) => void;
  onRequestSnippetParams: (snippet: SqlSnippet, params: string[]) => void;
  onBlockedMessage: (msg: string) => void;
}

/**
 * Safari / Xcode 风格扁平胶囊标签条 + Radix 文件/收藏/历史浮层（Apple HIG §3.3.2）：
 * - 表浏览 Tab 悬浮显示完整 `OperationTarget`（`database.[schema.]table`），防同名表混淆；
 * - 文件菜单与收藏/历史面板均基于 Radix `DropdownMenu` / `Popover`，点击外部与 Esc 自动关闭。
 */
export function TabStrip({
  connection,
  connected,
  tabs,
  activeTabId,
  activeTab,
  onSelectTab,
  onNewTab,
  onRenameTab,
  onDuplicateTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onOpenFileDialog,
  onOpenRecentFile,
  onSaveTab,
  onPickHistorySql,
  onOpenHistoryInNewTab,
  onRequestSnippetParams,
  onBlockedMessage,
}: TabStripProps) {
  const storeRenameTab = useSessionStore((s) => s.renameTab);
  const storeDuplicateTab = useSessionStore((s) => s.duplicateTab);
  const effectiveRenameTab = onRenameTab ?? storeRenameTab;
  const effectiveDuplicateTab = onDuplicateTab ?? storeDuplicateTab;
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([]);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [snippetDraftDirty, setSnippetDraftDirty] = useState(false);
  const snippetClosePendingRef = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const cancelRenameRef = useRef(false);
  // 记录由右键菜单触发的待重命名标签：延迟到菜单 onCloseAutoFocus 时挂载输入框，
  // 避开 Radix FocusScope 回收焦点导致的瞬时 onBlur 提前提交。
  const pendingRenameTabRef = useRef<QueryTab | null>(null);

  async function defaultCloseBatch(mode: "others" | "right", anchor: QueryTab) {
    const state = useSessionStore.getState();
    const affected = computeTabCloseBatch(state.tabs, mode, anchor.id);
    if (affected.length === 0) return;
    const ok = await confirmDiscardTabsChanges(affected, {
      actionLabel: mode === "others" ? "关闭其他标签页" : "关闭右侧标签页",
    });
    if (!ok) return;
    if (mode === "others") {
      await useSessionStore.getState().closeOtherTabs(anchor.id);
    } else {
      await useSessionStore.getState().closeTabsToRight(anchor.id);
    }
  }

  function startRenameTab(tab: QueryTab) {
    if (tab.browse !== null) return;
    cancelRenameRef.current = false;
    setEditingTabId(tab.id);
    setEditingTitle(tab.title);
  }

  function commitRenameTab(tab: QueryTab) {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setEditingTabId(null);
      return;
    }
    const next = editingTitle.trim();
    setEditingTabId(null);
    if (next && next !== tab.title) {
      effectiveRenameTab(tab.id, next);
    }
  }

  /** 关闭收藏面板前统一拦截未保存草稿，防止 Esc / 点击外部静默丢弃用户输入 */
  async function requestCloseSnippets() {
    if (!snippetDraftDirty) {
      setSnippetsOpen(false);
      return;
    }
    if (snippetClosePendingRef.current) return;
    snippetClosePendingRef.current = true;
    try {
      const ok = await confirmUnsavedChanges(true, {
        title: "放弃未保存的收藏草稿",
        actionLabel: "关闭收藏夹",
        message: "当前 SQL 收藏表单存在未保存修改，关闭面板将会丢失这些改动。确定关闭吗？",
        confirmText: "放弃并关闭",
        cancelText: "取消",
      });
      if (ok) {
        setSnippetDraftDirty(false);
        setSnippetsOpen(false);
      }
    } finally {
      snippetClosePendingRef.current = false;
    }
  }

  const openShortcut = formatShortcut(APP_SHORTCUTS.openSql);
  const saveShortcut = formatShortcut(APP_SHORTCUTS.saveSql);
  const saveAsShortcut = formatShortcut(APP_SHORTCUTS.saveSqlAs);
  const newTabShortcut = formatShortcut(APP_SHORTCUTS.newTab);

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border bg-sidebar/65 px-2">
      {/* 可滚动标签列表 */}
      <div
        role="tablist"
        aria-label="查询与表浏览标签页"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
      >
        {tabs.map((tab, tabIndex) => {
          const active = tab.id === activeTabId;
          const dirty = isTabDirty(tab) || hasUnsavedBrowseEdits(tab);
          const inTx = Boolean(tab.transaction?.inTransaction);
          const hasOthers = tabs.length > 1;
          const hasRightTabs = tabIndex < tabs.length - 1;
          const tooltip = tab.browse
            ? formatOperationPath({
                database: tab.browse.database,
                schema: tab.browse.schema,
                table: tab.browse.table,
              }) || tab.title
            : tab.filePath ?? tab.title;

          return (
            <ContextMenu key={tab.id}>
              <ContextMenuTrigger asChild>
                <div
                  className={cn(
                    "group flex h-7 max-w-44 shrink-0 items-center gap-1 rounded-lg px-2 text-xs transition-all",
                    active
                      ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border/80 dark:bg-card"
                      : "text-muted-foreground hover:bg-accent/70 hover:text-foreground",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSelectTab(tab.id)}
                    title={tooltip}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {tab.browse ? (
                      <Table2Icon
                        className={cn(
                          "size-3 shrink-0",
                          active ? "text-primary-accent" : "opacity-70",
                        )}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : tab.filePath ? (
                      <FileCode2Icon
                        className={cn(
                          "size-3 shrink-0",
                          active ? "text-primary-accent" : "opacity-70",
                        )}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : (
                      <Code2Icon
                        className={cn(
                          "size-3 shrink-0",
                          active ? "text-primary-accent" : "opacity-70",
                        )}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    )}

                    {(dirty || tab.queryRunning) && (
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          tab.queryRunning
                            ? "animate-pulse bg-primary-accent"
                            : "bg-warning",
                        )}
                        aria-label={tab.queryRunning ? "执行中" : "未执行修改"}
                      />
                    )}

                    {editingTabId === tab.id ? (
                      <input
                        type="text"
                        autoFocus
                        value={editingTitle}
                        aria-label={`重命名 ${tab.title}`}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onBlur={() => commitRenameTab(tab)}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            commitRenameTab(tab);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRenameRef.current = true;
                            setEditingTabId(null);
                          }
                        }}
                        className="h-5 min-w-16 flex-1 rounded bg-background px-1 text-xs font-medium text-foreground ring-1 ring-primary/50 outline-none"
                      />
                    ) : (
                      <span
                        onDoubleClick={(e) => {
                          if (tab.browse !== null) return;
                          e.stopPropagation();
                          startRenameTab(tab);
                        }}
                        className="truncate"
                      >
                        {tab.title}
                      </span>
                    )}

                    {inTx && (
                      <Badge
                        variant="outline"
                        size="xs"
                        aria-label="事务进行中"
                        title="事务进行中"
                        className="border-violet-500/40 bg-violet-500/10 px-1 text-[9px] font-semibold text-violet-600 dark:text-violet-300"
                      >
                        TX
                      </Badge>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onCloseTab(tab)}
                    aria-label={`关闭 ${tab.title}`}
                    className={cn(
                      "inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground",
                      active
                        ? "opacity-75 hover:opacity-100"
                        : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
                    )}
                  >
                    <XIcon className="size-3" strokeWidth={1.75} />
                  </button>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent
                className="w-44"
                onCloseAutoFocus={(event) => {
                  const pendingTab = pendingRenameTabRef.current;
                  if (pendingTab) {
                    pendingRenameTabRef.current = null;
                    event.preventDefault();
                    startRenameTab(pendingTab);
                  }
                }}
              >
                {tab.browse === null && (
                  <ContextMenuItem
                    onSelect={() => {
                      pendingRenameTabRef.current = tab;
                    }}
                  >
                    <PencilIcon className="size-3.5" strokeWidth={1.75} />
                    <span>重命名</span>
                  </ContextMenuItem>
                )}
                <ContextMenuItem onSelect={() => effectiveDuplicateTab(tab.id)}>
                  <CopyIcon className="size-3.5" strokeWidth={1.75} />
                  <span>复制标签页</span>
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => onCloseTab(tab)}>
                  <XIcon className="size-3.5" strokeWidth={1.75} />
                  <span>关闭当前</span>
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={!hasOthers}
                  onSelect={() => {
                    if (onCloseOtherTabs) {
                      onCloseOtherTabs(tab);
                    } else {
                      void defaultCloseBatch("others", tab);
                    }
                  }}
                >
                  <span>关闭其他标签页</span>
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={!hasRightTabs}
                  onSelect={() => {
                    if (onCloseTabsToRight) {
                      onCloseTabsToRight(tab);
                    } else {
                      void defaultCloseBatch("right", tab);
                    }
                  }}
                >
                  <span>关闭右侧标签页</span>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}

        <button
          type="button"
          onClick={onNewTab}
          disabled={!connected}
          aria-label="新建查询"
          title={`新建查询标签页 (${newTabShortcut})`}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <PlusIcon className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* 右侧工具胶囊：文件 DropdownMenu + 收藏 Popover + 历史 Popover */}
      <div className="flex shrink-0 items-center gap-0.5 pl-1">
        <DropdownMenu
          onOpenChange={(open) => {
            if (open) {
              void sqlFileApi
                .recentList()
                .then(setRecentFiles)
                .catch(() => setRecentFiles([]));
            }
          }}
        >
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <FolderOpenIcon className="size-3.5" strokeWidth={1.75} />
              <span>文件</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuItem onSelect={() => onOpenFileDialog()}>
              <FolderOpenIcon className="size-3.5" strokeWidth={1.75} />
              <span>打开 SQL 文件…</span>
              <DropdownMenuShortcut>{openShortcut}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!activeTab || activeTab.browse != null}
              onSelect={() => {
                if (activeTab) onSaveTab(activeTab, false);
              }}
            >
              <SaveIcon className="size-3.5" strokeWidth={1.75} />
              <span>保存</span>
              <DropdownMenuShortcut>{saveShortcut}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!activeTab || activeTab.browse != null}
              onSelect={() => {
                if (activeTab) onSaveTab(activeTab, true);
              }}
            >
              <SaveAllIcon className="size-3.5" strokeWidth={1.75} />
              <span>另存为…</span>
              <DropdownMenuShortcut>{saveAsShortcut}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>最近文件</DropdownMenuLabel>
            {recentFiles.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                暂无最近打开的文件
              </p>
            ) : (
              recentFiles.map((entry) => (
                <DropdownMenuItem
                  key={entry.path}
                  title={entry.path}
                  onSelect={() => onOpenRecentFile(entry.path)}
                  className="flex items-center gap-2"
                >
                  <FileCode2Icon className="size-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                  <span className="shrink-0 font-medium">
                    {entry.path.split("/").pop()}
                  </span>
                  <span className="min-w-0 truncate text-[10px] text-muted-foreground">
                    {entry.path}
                  </span>
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <Popover
          open={snippetsOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen) {
              setSnippetsOpen(true);
            } else if (!hasActiveModalLayer()) {
              void requestCloseSnippets();
            }
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <BookmarkIcon className="size-3.5" strokeWidth={1.75} />
              <span>收藏</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[28rem] max-w-[88vw] p-0"
            onEscapeKeyDown={(event) => {
              if (hasActiveModalLayer()) {
                event.preventDefault();
                return;
              }
              if (snippetDraftDirty) {
                event.preventDefault();
                void requestCloseSnippets();
              }
            }}
            onInteractOutside={(event) => {
              if (hasActiveModalLayer()) {
                event.preventDefault();
                return;
              }
              if (snippetDraftDirty) {
                event.preventDefault();
                void requestCloseSnippets();
              }
            }}
          >
            <SnippetPanel
              embedded
              connectionId={connection.id}
              connectionName={connection.name}
              currentSql={activeTab?.browse ? "" : (activeTab?.sqlText ?? "")}
              onDraftDirtyChange={setSnippetDraftDirty}
              onRequestParams={(snippet, params) => {
                setSnippetDraftDirty(false);
                setSnippetsOpen(false);
                onRequestSnippetParams(snippet, params);
              }}
              onClose={() => void requestCloseSnippets()}
              onBlockedMessage={onBlockedMessage}
            />
          </PopoverContent>
        </Popover>

        <Popover
          open={historyOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen || !hasActiveModalLayer()) {
              setHistoryOpen(nextOpen);
            }
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <HistoryIcon className="size-3.5" strokeWidth={1.75} />
              <span>历史</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[28rem] max-w-[88vw] p-0"
            onInteractOutside={(event) => {
              if (hasActiveModalLayer()) {
                event.preventDefault();
              }
            }}
          >
            <HistoryPanel
              embedded
              currentConnectionId={connection.id}
              onPick={(sql) => {
                setHistoryOpen(false);
                onPickHistorySql(sql);
              }}
              onOpenInNewTab={(sql) => {
                setHistoryOpen(false);
                onOpenHistoryInNewTab(sql);
              }}
              onClose={() => setHistoryOpen(false)}
            />
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
