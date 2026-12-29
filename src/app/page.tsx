"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listen } from "@tauri-apps/api/event";

import { CommandPalette } from "@/components/command-palette";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ConnectionDialogs } from "@/components/connection-dialogs";
import { ConnectionForm } from "@/components/connection-form";
import { ConnectionSidebar } from "@/components/connection-sidebar";
import { CreateDatabaseDialog } from "@/components/create-database-dialog";
import { SchemaBrowser } from "@/components/schema-browser";
import {
  SecuritySettingsDialog,
  UnlockDialog,
} from "@/components/security-dialogs";
import { SettingsDialog } from "@/components/settings-dialog";
import { ShareDialog } from "@/components/share-dialog";
import { ShortcutHelpDialog } from "@/components/shortcut-help-dialog";
import { createOperationTarget } from "@/components/shared/operation-target";
import {
  APP_SHORTCUTS,
  formatShortcut,
  hasActiveModalLayer,
  matchesShortcut,
} from "@/components/shared/shortcut-manager";
import {
  confirmDiscardSessionChanges,
  summarizeUnsavedTabs,
} from "@/components/shared/unsaved-changes";
import { WelcomeStage } from "@/components/shell/welcome-stage";
import { WindowTitlebar } from "@/components/shell/window-titlebar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { UpdateCheckResultDialog } from "@/components/update-check-result-dialog";
import { UpdateDialog } from "@/components/update-dialog";
import { useAutoConnect } from "@/hooks/use-auto-connect";
import { useUpdateChecker } from "@/hooks/use-update-checker";
import {
  buildGlobalPaletteActions,
  type PaletteActionItem,
} from "@/lib/command-palette";
import {
  APP_EVENTS,
  isTauriRuntime,
  type StoredConnection,
} from "@/lib/tauri-api";
import { useConfirmStore } from "@/stores/confirm-store";
import { useConnectionStore } from "@/stores/connection-store";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useSnippetStore } from "@/stores/snippet-store";

/** 连接表单弹窗的状态：新建、编辑某条，或关闭 */
type FormState =
  | { mode: "create" }
  | { mode: "edit"; conn: StoredConnection }
  | null;

export default function Home() {
  const { connections, loading, error, load, create, remove, reorder } =
    useConnectionStore();
  const loadSnippets = useSnippetStore((s) => s.load);
  const resetSnippets = useSnippetStore((s) => s.reset);
  // 列表高亮选中（仅视觉），与表单弹窗解耦
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 表单弹窗状态
  const [form, setForm] = useState<FormState>(null);
  const [databaseDialogConn, setDatabaseDialogConn] =
    useState<StoredConnection | null>(null);

  const sessionStatus = useSessionStore((s) => s.status);
  const openId = useSessionStore((s) => s.openId);
  const activeConnection = useSessionStore((s) => s.activeConnection);
  const selectedDb = useSessionStore((s) => s.selectedDb);
  const selectedSchema = useSessionStore((s) => s.selectedSchema);
  const openSessions = useSessionStore((s) => s.openSessions);
  const openConnection = useSessionStore((s) => s.open);
  const reconnectConnection = useSessionStore((s) => s.reconnect);
  const closeConnection = useSessionStore((s) => s.close);
  const confirm = useConfirmStore((s) => s.confirm);
  const securityStatus = useSecurityStore((s) => s.status);
  const securityInitialized = useSecurityStore((s) => s.initialized);
  const refreshSecurity = useSecurityStore((s) => s.refresh);
  const prevSecurityStatusRef = useRef(securityStatus);
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);

  const sidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth);
  const theme = useSettingsStore((s) => s.theme);
  const density = useSettingsStore((s) => s.density);
  const requestedSettingsTab = useSettingsStore((s) => s.requestedSettingsTab);
  const clearSettingsRequest = useSettingsStore((s) => s.clearSettingsRequest);
  const hydrateSettings = useSettingsStore((s) => s.hydrate);
  const updateSettings = useSettingsStore((s) => s.update);

  const {
    updateInfo,
    checking,
    checkError,
    checkNotice,
    manualCheck,
    dismissUpdate,
    dismissCheckResult,
  } = useUpdateChecker();

  // 启动先拉取主密码状态；锁定期间不加载连接列表（后端同样会拒绝）
  useEffect(() => {
    refreshSecurity();
  }, [refreshSecurity]);

  // 偏好设置从 localStorage 载入（含编辑器字号、密度与外观 class）
  useEffect(() => {
    hydrateSettings();
  }, [hydrateSettings]);

  // 任意深层视图通过 openSettingsTo(tab) 请求跳转到指定设置页时自动打开设置中心
  useEffect(() => {
    if (!requestedSettingsTab) return;
    if (securityStatus === "locked") {
      clearSettingsRequest();
      return;
    }
    setSettingsOpen(true);
  }, [requestedSettingsTab, securityStatus, clearSettingsRequest]);

  // 应用菜单「Settings...」（⌘,）唤起设置弹窗（锁定态禁止抢焦点）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen(APP_EVENTS.openSettings, () => {
      if (useSecurityStore.getState().status === "locked") return;
      setSettingsOpen(true);
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  // 全局捕获阶段：⌘K / Ctrl+K 切换快速命令面板（阻止向 CodeMirror 传递删行）
  useEffect(() => {
    function onCaptureKeyDown(event: KeyboardEvent) {
      if (
        !matchesShortcut(event, APP_SHORTCUTS.commandPalette, {
          ignoreDefaultPrevented: true,
        })
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (securityStatus === "locked") return;
      // 存在更高优先级安全/确认弹窗时不抢焦点；仅命令面板自身开启时允许再按关闭
      if (!paletteOpen && hasActiveModalLayer()) return;
      setPaletteOpen((open) => !open);
    }
    window.addEventListener("keydown", onCaptureKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onCaptureKeyDown, { capture: true });
  }, [securityStatus, paletteOpen]);

  // 全局冒泡阶段：侧栏折叠（⌥⌘S / ⌥⌘B）、设置中心（⌘,）与快捷键速查（⌘/），经 shortcut-manager 精确校验修饰键
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (securityStatus === "locked" || hasActiveModalLayer()) return;

      if (
        matchesShortcut(event, APP_SHORTCUTS.toggleConnectionSidebar) ||
        matchesShortcut(event, APP_SHORTCUTS.toggleSchemaSidebar)
      ) {
        event.preventDefault();
        const current = useSettingsStore.getState().sidebarCollapsed;
        updateSettings({ sidebarCollapsed: !current });
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.openSettings)) {
        event.preventDefault();
        setSettingsOpen(true);
        return;
      }

      if (matchesShortcut(event, APP_SHORTCUTS.shortcutHelp)) {
        event.preventDefault();
        setShortcutHelpOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [securityStatus, updateSettings]);

  useEffect(() => {
    if (!securityInitialized) return;
    const prevStatus = prevSecurityStatusRef.current;
    prevSecurityStatusRef.current = securityStatus;
    if (securityStatus === "locked") {
      useSessionStore.getState().clearInMemoryDraftsForLock();
      resetSnippets();
      setPaletteOpen(false);
      setShortcutHelpOpen(false);
      setSecurityDialogOpen(false);
      return;
    }
    load();
    void loadSnippets();
    if (prevStatus === "locked" && useSessionStore.getState().openId) {
      void useSessionStore
        .getState()
        .restoreWorkbenchDraftsForOpenConnection();
    }
  }, [
    securityInitialized,
    securityStatus,
    load,
    loadSnippets,
    resetSnippets,
  ]);

  useAutoConnect();

  const showingSession =
    activeConnection !== null &&
    (sessionStatus === "connecting" ||
      sessionStatus === "connected" ||
      sessionStatus === "error");
  const openConn =
    activeConnection ?? connections.find((c) => c.id === openId) ?? null;
  const isConnected = sessionStatus === "connected" && openId !== null;

  const startCreate = useCallback(() => {
    setForm({ mode: "create" });
    setSelectedId(null);
  }, []);

  // ⌘K 全局动作目录（含连接态条件动作）
  const paletteActions = useMemo<PaletteActionItem[]>(() => {
    const isDarkNow =
      theme === "dark" ||
      (theme === "system" &&
        typeof document !== "undefined" &&
        document.documentElement.classList.contains("dark"));
    return buildGlobalPaletteActions({
      isConnected,
      theme,
      isDarkNow,
      density,
      shortcuts: {
        newTab: formatShortcut(APP_SHORTCUTS.newTab),
        openSettings: formatShortcut(APP_SHORTCUTS.openSettings),
        shortcutHelp: formatShortcut(APP_SHORTCUTS.shortcutHelp),
      },
    });
  }, [density, isConnected, theme]);

  const handleRunPaletteAction = useCallback(
    (actionId: string) => {
      switch (actionId) {
        case "action:new-connection":
          startCreate();
          return;
        case "action:new-tab": {
          const session = useSessionStore.getState();
          if (session.status === "connected" && session.openId) {
            session.setWorkspace("browse");
            session.newTab();
          }
          return;
        }
        case "action:workspace-browse":
          useSessionStore.getState().setWorkspace("browse");
          return;
        case "action:workspace-compare":
          useSessionStore.getState().setWorkspace("compare");
          return;
        case "action:workspace-er":
          useSessionStore.getState().setWorkspace("er");
          return;
        case "action:workspace-privilege":
          useSessionStore.getState().setWorkspace("privilege");
          return;
        case "action:toggle-theme": {
          const currentTheme = useSettingsStore.getState().theme;
          const isDarkNow =
            currentTheme === "dark" ||
            (currentTheme === "system" &&
              typeof document !== "undefined" &&
              document.documentElement.classList.contains("dark"));
          updateSettings({ theme: isDarkNow ? "light" : "dark" });
          return;
        }
        case "action:toggle-density": {
          const currentDensity = useSettingsStore.getState().density;
          updateSettings({
            density: currentDensity === "compact" ? "standard" : "compact",
          });
          return;
        }
        case "action:open-settings":
          setSettingsOpen(true);
          return;
        case "action:shortcut-help":
          setShortcutHelpOpen(true);
          return;
        default:
          return;
      }
    },
    [startCreate, updateSettings],
  );

  function openEdit(c: StoredConnection) {
    setForm({ mode: "edit", conn: c });
    setSelectedId(c.id);
  }

  function closeForm() {
    setForm(null);
  }

  // 切换或打开会话：存在活跃会话未提交修改时触发 P0-06 统一离开保护
  async function openSession(c: StoredConnection) {
    if (sessionStatus === "connecting" || openId === c.id) return;
    const session = useSessionStore.getState();
    if (session.openId && session.openId !== c.id) {
      const ok = await confirmDiscardSessionChanges(session.tabs, {
        title: `切换到「${c.name}」`,
        actionLabel: "切换连接",
        target: createOperationTarget(session.activeConnection, {
          database: session.selectedDb,
          schema: session.selectedSchema,
        }),
      });
      if (!ok) return;
    }
    void openConnection(c.id, undefined, c);
  }

  // 断开当前会话：触发统一未保存/未提交保护
  async function handleCloseSession() {
    const session = useSessionStore.getState();
    const ok = await confirmDiscardSessionChanges(session.tabs, {
      title: "断开连接",
      actionLabel: "断开连接",
      target: createOperationTarget(session.activeConnection, {
        database: session.selectedDb,
        schema: session.selectedSchema,
      }),
    });
    if (!ok) return;
    await closeConnection();
  }

  // 重连当前会话：SQL 文本会保留，但正在提交编辑、活跃事务或运行查询需先保护
  async function handleReconnectSession(c: StoredConnection) {
    const session = useSessionStore.getState();
    if (session.openId === c.id) {
      const summary = summarizeUnsavedTabs(session.tabs);
      if (
        summary.hasBlockingOperations ||
        summary.activeTransactions > 0 ||
        summary.runningQueries > 0
      ) {
        const ok = await confirmDiscardSessionChanges(session.tabs, {
          title: "重连会话",
          actionLabel: "重连会话",
          confirmText: "继续重连",
          target: createOperationTarget(c, {
            database: session.selectedDb,
            schema: session.selectedSchema,
          }),
        });
        if (!ok) return;
      }
    }
    await reconnectConnection(c);
  }

  // 复制连接：克隆配置另存为「副本」，同时复制分组、只读与环境标签
  async function duplicateConnection(c: StoredConnection) {
    await create({
      name: `${c.name} 副本`,
      driver: c.driver,
      host: c.host,
      port: c.port,
      user: c.user,
      password: c.password,
      database: c.database,
      ssh: c.ssh,
      ssl: c.ssl,
      advanced: c.advanced,
      readOnly: c.readOnly ?? false,
      env: c.env ?? "none",
      group: c.group ?? null,
    });
  }

  // 删除连接：先通过未保存保护与删除确认，再断开会话并移除
  async function deleteConnection(c: StoredConnection) {
    const session = useSessionStore.getState();
    if (session.openId === c.id) {
      const canLeave = await confirmDiscardSessionChanges(session.tabs, {
        title: "删除当前连接",
        actionLabel: "删除连接",
        target: createOperationTarget(c, {
          database: session.selectedDb,
          schema: session.selectedSchema,
        }),
      });
      if (!canLeave) return;
    }

    const ok = await confirm({
      title: "删除连接",
      message: `确定删除连接「${c.name}」？此操作不可撤销。`,
      target: createOperationTarget(c),
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    if (openId === c.id) await closeConnection();
    await remove(c.id);
    if (selectedId === c.id) setSelectedId(null);
    if (form?.mode === "edit" && form.conn.id === c.id) setForm(null);
  }

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      {/* 全局模态栈（按 P0-03 分层：z-50 业务 Sheet / z-[60] 安全 / z-[65] 锁屏 / z-[70] 确认） */}
      <ConnectionDialogs />
      <ConfirmDialog />
      {securityStatus === "locked" && <UnlockDialog />}
      {securityDialogOpen && (
        <SecuritySettingsDialog onClose={() => setSecurityDialogOpen(false)} />
      )}
      <UpdateDialog updateInfo={updateInfo} onDismiss={dismissUpdate} />
      <UpdateCheckResultDialog
        notice={checkNotice}
        error={checkError}
        onDismiss={dismissCheckResult}
      />
      <ShareDialog
        open={shareOpen}
        connections={connections}
        onOpenChange={setShareOpen}
        onImported={load}
      />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onOpenConnection={(c) => openSession(c)}
        actions={paletteActions}
        onRunAction={handleRunPaletteAction}
      />
      <ShortcutHelpDialog
        open={shortcutHelpOpen}
        onOpenChange={setShortcutHelpOpen}
      />
      <CreateDatabaseDialog
        open={databaseDialogConn !== null}
        connection={databaseDialogConn}
        onOpenChange={(open) => {
          if (!open) setDatabaseDialogConn(null);
        }}
      />

      {/* 新建 / 编辑连接三段式 macOS Sheet */}
      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) closeForm();
        }}
      >
        <DialogContent size="sheet" className="sm:max-w-3xl">
          <DialogTitle className="sr-only">
            {form?.mode === "edit" ? "编辑连接" : "新建连接"}
          </DialogTitle>
          {form && (
            <ConnectionForm
              key={form.mode === "edit" ? form.conn.id : "new"}
              editing={form.mode === "edit" ? form.conn : null}
              onDone={closeForm}
            />
          )}
        </DialogContent>
      </Dialog>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onCheckUpdate={() => void manualCheck()}
        checkingUpdate={checking}
        onOpenSecurity={() => setSecurityDialogOpen(true)}
      />

      {/* 顶层窗口级 macOS Overlay 标题栏（固定交通灯安全区 + 拖拽留白） */}
      <WindowTitlebar
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() =>
          updateSettings({ sidebarCollapsed: !sidebarCollapsed })
        }
        securityStatus={securityStatus}
        activeConnection={openConn}
        selectedDb={selectedDb}
        selectedSchema={selectedSchema}
        showingSession={showingSession}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSecurity={() => setSecurityDialogOpen(true)}
        onOpenShare={() => setShareOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* 主体 Split View：可折叠调宽连接侧栏 + 右侧工作区/欢迎台 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ConnectionSidebar
          connections={connections}
          loading={loading}
          error={error}
          selectedId={selectedId}
          openId={openId}
          openSessionIds={openSessions.map((item) => item.id)}
          sessionStatus={sessionStatus}
          securityStatus={securityStatus}
          collapsed={sidebarCollapsed}
          width={sidebarWidth}
          onWidthChange={(nextWidth) =>
            updateSettings({ sidebarWidth: nextWidth })
          }
          onSelectId={setSelectedId}
          onStartCreate={startCreate}
          onOpenEdit={openEdit}
          onOpenSession={(c) => void openSession(c)}
          onReconnectSession={(c) => void handleReconnectSession(c)}
          onCloseSession={() => void handleCloseSession()}
          onDuplicate={(c) => void duplicateConnection(c)}
          onDelete={(c) => void deleteConnection(c)}
          onCreateDatabase={setDatabaseDialogConn}
          onReorder={(ids) => void reorder(ids)}
          onOpenSecurity={() => setSecurityDialogOpen(true)}
          onOpenShare={() => setShareOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <section className="min-w-0 flex-1 overflow-hidden">
          {showingSession && openConn ? (
            <SchemaBrowser connection={openConn} />
          ) : (
            <WelcomeStage
              connections={connections}
              loading={loading}
              onStartCreate={startCreate}
              onOpenSession={(c) => void openSession(c)}
              onOpenPalette={() => setPaletteOpen(true)}
              onOpenShare={() => setShareOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
        </section>
      </div>
    </main>
  );
}
