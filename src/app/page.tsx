"use client";

import { useEffect, useState } from "react";

import { listen } from "@tauri-apps/api/event";

import { CommandPalette } from "@/components/command-palette";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ConnectionDialogs } from "@/components/connection-dialogs";
import { ConnectionForm } from "@/components/connection-form";
import { ConnectionSidebar } from "@/components/connection-sidebar";
import { CreateDatabaseDialog } from "@/components/create-database-dialog";
import { SchemaBrowser } from "@/components/schema-browser";
import { SettingsDialog } from "@/components/settings-dialog";
import { ShareDialog } from "@/components/share-dialog";
import {
  SecuritySettingsDialog,
  UnlockDialog,
} from "@/components/security-dialogs";
import { UpdateCheckResultDialog } from "@/components/update-check-result-dialog";
import { UpdateDialog } from "@/components/update-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAutoConnect } from "@/hooks/use-auto-connect";
import { useUpdateChecker } from "@/hooks/use-update-checker";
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
  const openConnection = useSessionStore((s) => s.open);
  const reconnectConnection = useSessionStore((s) => s.reconnect);
  const closeConnection = useSessionStore((s) => s.close);
  const confirm = useConfirmStore((s) => s.confirm);
  const securityStatus = useSecurityStore((s) => s.status);
  const securityInitialized = useSecurityStore((s) => s.initialized);
  const refreshSecurity = useSecurityStore((s) => s.refresh);
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const hydrateSettings = useSettingsStore((s) => s.hydrate);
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

  // 偏好设置从 localStorage 载入（含编辑器字号与外观 class）
  useEffect(() => {
    hydrateSettings();
  }, [hydrateSettings]);

  // 应用菜单「Settings...」（⌘,）唤起设置弹窗
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const un = listen(APP_EVENTS.openSettings, () => setSettingsOpen(true));
    return () => {
      un.then((f) => f());
    };
  }, []);

  // 全局快捷键：⌘K / Ctrl+K 打开快速切换面板（捕获阶段拦截，阻止向 CodeMirror 传递 Ctrl-K 删行）
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        event.stopPropagation();
        if (securityStatus === "locked") return;
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [securityStatus]);

  useEffect(() => {
    if (securityInitialized && securityStatus !== "locked") {
      load();
      void loadSnippets();
    } else if (securityStatus === "locked") {
      resetSnippets();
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

  function startCreate() {
    setForm({ mode: "create" });
    setSelectedId(null);
  }

  function openEdit(c: StoredConnection) {
    setForm({ mode: "edit", conn: c });
    setSelectedId(c.id);
  }

  function closeForm() {
    setForm(null);
  }

  // 连接 / 进入命令列界面：已连接到该连接则不重连，控制台已在右侧
  function openSession(c: StoredConnection) {
    if (sessionStatus !== "connecting" && openId !== c.id) {
      openConnection(c.id, undefined, c);
    }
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

  // 删除连接：先断开正在使用的会话，再清理选中态与表单
  async function deleteConnection(c: StoredConnection) {
    const ok = await confirm({
      title: "删除连接",
      message: `确定删除连接「${c.name}」？此操作不可撤销。`,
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
    <main className="flex h-screen">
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
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onCheckUpdate={() => void manualCheck()}
        checkingUpdate={checking}
        onOpenSecurity={() => setSecurityDialogOpen(true)}
      />
      <ShareDialog
        open={shareOpen}
        connections={connections}
        onOpenChange={setShareOpen}
        onImported={load}
      />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      <CreateDatabaseDialog
        open={databaseDialogConn !== null}
        connection={databaseDialogConn}
        onOpenChange={(open) => {
          if (!open) setDatabaseDialogConn(null);
        }}
      />

      {/* 新建 / 编辑连接弹窗 */}
      <Dialog
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) closeForm();
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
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

      {/* 左侧连接列表（单层分组折叠 + 组内拖拽排序） */}
      <ConnectionSidebar
        connections={connections}
        loading={loading}
        error={error}
        selectedId={selectedId}
        openId={openId}
        sessionStatus={sessionStatus}
        securityStatus={securityStatus}
        onSelectId={setSelectedId}
        onStartCreate={startCreate}
        onOpenEdit={openEdit}
        onOpenSession={openSession}
        onReconnectSession={(c) => void reconnectConnection(c)}
        onCloseSession={() => void closeConnection()}
        onDuplicate={(c) => void duplicateConnection(c)}
        onDelete={(c) => void deleteConnection(c)}
        onCreateDatabase={setDatabaseDialogConn}
        onReorder={(ids) => void reorder(ids)}
        onOpenSecurity={() => setSecurityDialogOpen(true)}
        onOpenShare={() => setShareOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      {/* 右侧：已连接 → schema 浏览；否则空状态 */}
      <section className="min-w-0 flex-1">
        {showingSession && openConn ? (
          <SchemaBrowser connection={openConn} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-neutral-400">
            选择左侧连接（双击或右键连接），或点「+ 新建」创建一个。
          </div>
        )}
      </section>
    </main>
  );
}
