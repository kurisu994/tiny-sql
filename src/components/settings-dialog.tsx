"use client";

import { useEffect, useState } from "react";
import {
  Code2Icon,
  FingerprintIcon,
  InfoIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "lucide-react";

import { SettingsAiTab } from "@/components/settings-ai-tab";
import { SettingsTrustedHosts } from "@/components/settings-trusted-hosts";
import { SecurityPanel } from "@/components/settings/security-panel";
import { SettingsGeneralTab } from "@/components/settings/settings-general-tab";
import {
  PreferenceGroup,
  SettingRow,
} from "@/components/settings/settings-primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isTauriRuntime, updateApi } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";
import { useConfirmStore } from "@/stores/confirm-store";
import {
  EDITOR_FONT_SIZE_CHOICES,
  useSettingsStore,
  type SettingsTabId,
} from "@/stores/settings-store";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 「关于」页触发一次手动检查更新，复用应用菜单同一条链路 */
  onCheckUpdate: () => void;
  checkingUpdate: boolean;
  /** 打开主密码设置弹窗（保留向后兼容，安全页已内联完整主密码管理） */
  onOpenSecurity: () => void;
}

const SETTINGS_NAV_ITEMS: Array<{
  id: SettingsTabId;
  label: string;
  description: string;
  icon: typeof SlidersHorizontalIcon;
}> = [
  {
    id: "general",
    label: "通用",
    description: "外观、界面密度、SSH 拓扑展示与应用更新偏好。",
    icon: SlidersHorizontalIcon,
  },
  {
    id: "editor",
    label: "编辑器",
    description: "调整 SQL 编辑器排版与实时预览效果。",
    icon: Code2Icon,
  },
  {
    id: "security",
    label: "安全",
    description: "写操作二次确认护栏与本地主密码加密保护。",
    icon: ShieldCheckIcon,
  },
  {
    id: "trusted-hosts",
    label: "信任主机",
    description: "管理 tiny-sql 自有 known_hosts.json 中的 SSH 公钥指纹。",
    icon: FingerprintIcon,
  },
  {
    id: "ai",
    label: "AI 助手",
    description: "配置 BYOK 大模型服务商，严格遵循零行数据隐私隔离。",
    icon: SparklesIcon,
  },
  {
    id: "about",
    label: "关于",
    description: "查看版本信息、检查更新或重置本机应用偏好。",
    icon: InfoIcon,
  },
];

/**
 * Apple macOS System Settings 风格双栏应用设置中心（§6.4）：
 * - 左侧固定 184px 导览栏（SettingsTabId）+ 右侧分组偏好卡片；
 * - 响应 `settings-store.requestedSettingsTab`，允许任意深层视图直达指定标签页；
 * - 弹性固定高度 `h-[min(560px,86vh)]`，切换标签页零高度跳动且适配 900×600 最小窗口。
 */
export function SettingsDialog({
  open,
  onOpenChange,
  onCheckUpdate,
  checkingUpdate,
  onOpenSecurity: _onOpenSecurity,
}: SettingsDialogProps) {
  const {
    confirmWrite,
    editorFontSize,
    requestedSettingsTab,
    clearSettingsRequest,
    update,
    reset,
  } = useSettingsStore();
  const confirm = useConfirmStore((s) => s.confirm);

  const [activeTab, setActiveTab] = useState<SettingsTabId>("general");
  const [version, setVersion] = useState("");

  // 消费来自深层视图（如 MITM 告警 / AI 栏）的直达分页请求
  useEffect(() => {
    if (!open || !requestedSettingsTab) return;
    setActiveTab(requestedSettingsTab);
    clearSettingsRequest();
  }, [open, requestedSettingsTab, clearSettingsRequest]);

  // 打开时拉取应用版本
  useEffect(() => {
    if (!open) return;
    void updateApi.getAppVersion().then(setVersion).catch(() => setVersion(""));
  }, [open]);

  async function handleResetDefaults() {
    const ok = await confirm({
      title: "恢复默认设置",
      message:
        "将把通用、外观、界面密度与编辑器偏好恢复为默认值。\n不会影响已保存的连接配置、SQL 历史、AI API Key 与主密码。",
      confirmText: "恢复默认",
    });
    if (!ok) return;
    reset();
  }

  const currentMeta =
    SETTINGS_NAV_ITEMS.find((item) => item.id === activeTab) ??
    SETTINGS_NAV_ITEMS[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="xl"
        className="flex h-[min(560px,86vh)] max-h-[86vh] flex-row gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>
            修改即时生效并保存在本机，不随连接配置同步。
          </DialogDescription>
        </DialogHeader>

        {/* 左侧 macOS System Settings 导览栏 */}
        <nav
          role="tablist"
          aria-orientation="vertical"
          aria-label="设置分类"
          className="flex w-[184px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar/95 p-3 select-none"
        >
          <div className="px-2 pb-2.5 text-xs font-semibold tracking-wide text-muted-foreground">
            设置
          </div>
          <div className="flex flex-1 flex-col gap-0.5">
            {SETTINGS_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const selected = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(item.id)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                    selected
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "text-sidebar-foreground hover:bg-sidebar-accent",
                  )}
                >
                  <Icon
                    className={cn(
                      "size-4 shrink-0",
                      selected
                        ? "text-primary-foreground"
                        : "text-muted-foreground",
                    )}
                    strokeWidth={1.75}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
          <div className="border-t border-sidebar-border pt-2.5 text-[11px] text-muted-foreground">
            偏好即时保存于本机
          </div>
        </nav>

        {/* 右侧分组偏好内容区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div className="shrink-0 border-b border-border px-6 pt-5 pb-3.5 pr-12">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">
              {currentMeta.label}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {currentMeta.description}
            </p>
          </div>

          <div
            role="tabpanel"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4"
          >
            {activeTab === "general" && <SettingsGeneralTab open={open} />}

            {activeTab === "editor" && (
              <PreferenceGroup title="SQL 编辑器">
                <SettingRow
                  title="SQL 编辑器字号"
                  description="即时生效，作用于所有 SQL 编辑标签页，不重建编辑器实例。"
                  control={
                    <NativeSelect
                      aria-label="SQL 编辑器字号"
                      sizeVariant="sm"
                      wrapperClassName="w-28"
                      value={editorFontSize}
                      onChange={(e) =>
                        update({ editorFontSize: Number(e.target.value) })
                      }
                    >
                      {EDITOR_FONT_SIZE_CHOICES.map((size) => (
                        <option key={size} value={size}>
                          {size} px
                        </option>
                      ))}
                    </NativeSelect>
                  }
                />
                <div className="px-4 py-3">
                  <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                    实时字号预览
                  </div>
                  <pre
                    className="overflow-x-auto rounded-lg border border-border bg-muted/50 px-3 py-2.5 font-mono leading-relaxed text-foreground"
                    style={{ fontSize: `${editorFontSize}px` }}
                  >
                    {`SELECT id, name, updated_at\nFROM users\nWHERE status = 1\nORDER BY id DESC\nLIMIT 100;`}
                  </pre>
                </div>
              </PreferenceGroup>
            )}

            {activeTab === "security" && (
              <>
                <PreferenceGroup title="执行保护">
                  <SettingRow
                    title="写操作二次确认"
                    description="执行 INSERT / UPDATE / DELETE / DDL 前弹确认框。应用只读连接与后端护栏始终生效。"
                    control={
                      <Switch
                        aria-label="写操作二次确认"
                        checked={confirmWrite}
                        onCheckedChange={(checked) =>
                          update({ confirmWrite: checked })
                        }
                      />
                    }
                  />
                </PreferenceGroup>

                <PreferenceGroup title="本地加密与主密码">
                  <div className="p-4">
                    <SecurityPanel inlineFeedback />
                  </div>
                </PreferenceGroup>
              </>
            )}

            {activeTab === "trusted-hosts" && <SettingsTrustedHosts />}

            {activeTab === "ai" && <SettingsAiTab />}

            {activeTab === "about" && (
              <>
                <div className="flex items-center gap-4 rounded-xl border border-border bg-card p-4 shadow-2xs">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-border bg-sidebar">
                    <img
                      src="/logo.svg"
                      alt="tiny-sql"
                      className="h-6 w-auto"
                      draggable={false}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        tiny-sql
                      </span>
                      <Badge variant="muted" size="xs" className="font-mono">
                        {version ? `v${version}` : "桌面客户端"}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      多级跳板机友好的 MySQL / PostgreSQL / SQLite 桌面客户端
                    </p>
                  </div>
                </div>

                <PreferenceGroup title="维护与重置">
                  <SettingRow
                    title="检查更新"
                    description={
                      isTauriRuntime()
                        ? "立即向更新服务器查询新版本。"
                        : "仅桌面应用可用。"
                    }
                    control={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={checkingUpdate || !isTauriRuntime()}
                        onClick={onCheckUpdate}
                      >
                        <RefreshCwIcon
                          data-icon="inline-start"
                          className={checkingUpdate ? "animate-spin" : undefined}
                          strokeWidth={1.75}
                        />
                        {checkingUpdate ? "检查中…" : "立即检查"}
                      </Button>
                    }
                  />
                  <SettingRow
                    title="恢复默认设置"
                    description="仅重置界面偏好，不影响连接配置、SQL 历史、AI API Key 与主密码。"
                    control={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleResetDefaults()}
                      >
                        <RotateCcwIcon data-icon="inline-start" strokeWidth={1.75} />
                        恢复默认
                      </Button>
                    }
                  />
                </PreferenceGroup>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
