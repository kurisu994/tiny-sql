"use client";

import { useEffect, useState } from "react";
import { CheckIcon, XIcon } from "lucide-react";

import {
  PreferenceGroup,
  SettingRow,
} from "@/components/settings/settings-primitives";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { THEME_CHOICES, THEME_LABELS } from "@/lib/appearance";
import { cn } from "@/lib/utils";
import {
  DENSITY_CHOICES,
  DENSITY_LABELS,
  isValidProxyUrl,
  PAGE_SIZE_CHOICES,
  TOPOLOGY_MODE_CHOICES,
  TOPOLOGY_MODE_LABELS,
  useSettingsStore,
  type DensityMode,
  type ThemePreference,
  type TopologyMode,
} from "@/stores/settings-store";

/** 外观三选缩略卡（跟随系统 / 浅色 / 深色） */
function AppearancePreviewCard({
  choice,
  active,
  onSelect,
}: {
  choice: ThemePreference;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onSelect}
      className={cn(
        "flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
        active
          ? "border-primary bg-primary-subtle/70 shadow-2xs dark:border-primary-accent"
          : "border-border bg-background hover:bg-accent/50",
      )}
    >
      <span className="relative flex h-10 w-full overflow-hidden rounded-lg border border-border/80">
        {choice === "light" && (
          <>
            <span className="w-1/3 border-r border-black/10 bg-[#F5F5F7]" />
            <span className="flex-1 bg-white" />
          </>
        )}
        {choice === "dark" && (
          <>
            <span className="w-1/3 border-r border-white/10 bg-[#1E1E20]" />
            <span className="flex-1 bg-[#161618]" />
          </>
        )}
        {choice === "system" && (
          <>
            <span className="flex w-1/2 bg-[#F5F5F7]">
              <span className="w-1/2 border-r border-black/10 bg-[#ECECF0]" />
              <span className="flex-1 bg-white" />
            </span>
            <span className="flex w-1/2 bg-[#161618]">
              <span className="w-1/2 border-r border-white/10 bg-[#1E1E20]" />
              <span className="flex-1 bg-[#161618]" />
            </span>
          </>
        )}
      </span>
      <span
        className={cn(
          "text-xs font-medium",
          active ? "text-primary dark:text-[#409CFF]" : "text-foreground",
        )}
      >
        {THEME_LABELS[choice]}
      </span>
    </button>
  );
}

/** 设置中心「通用」标签页：外观、界面密度、拓扑展示模式、默认分页与应用更新代理 */
export function SettingsGeneralTab({ open }: { open: boolean }) {
  const {
    autoCheckUpdate,
    updateProxy,
    defaultPageSize,
    theme,
    density,
    topologyMode,
    update,
  } = useSettingsStore();

  const [proxyDraft, setProxyDraft] = useState(updateProxy);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const proxyDirty = proxyDraft !== updateProxy;

  useEffect(() => {
    if (!open) return;
    setProxyDraft(updateProxy);
    setProxyError(null);
  }, [open, updateProxy]);

  function commitProxy() {
    const value = proxyDraft.trim();
    if (!isValidProxyUrl(value)) {
      setProxyError(
        "地址无效：需要带 scheme 与主机的完整地址，如 socks5://127.0.0.1:7890",
      );
      return;
    }
    setProxyError(null);
    update({ updateProxy: value });
  }

  function revertProxy() {
    setProxyDraft(updateProxy);
    setProxyError(null);
  }

  return (
    <>
      <PreferenceGroup title="外观与布局">
        <div className="px-4 py-3">
          <div className="mb-2 text-[13px] font-medium text-foreground">
            外观
          </div>
          <div
            role="radiogroup"
            aria-label="外观"
            className="grid grid-cols-3 gap-2.5"
          >
            {THEME_CHOICES.map((choice) => (
              <AppearancePreviewCard
                key={choice}
                choice={choice}
                active={theme === choice}
                onSelect={() => update({ theme: choice })}
              />
            ))}
          </div>
        </div>

        <SettingRow
          title="界面密度"
          description="紧凑模式（24px 行高）保留更高同屏信息量；标准模式（28px）提供更充裕留白。"
          control={
            <div
              role="radiogroup"
              aria-label="界面密度"
              className="inline-flex h-8 items-center rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70"
            >
              {DENSITY_CHOICES.map((choice: DensityMode) => {
                const active = density === choice;
                return (
                  <button
                    key={choice}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => update({ density: choice })}
                    className={cn(
                      "h-7 rounded-md px-3 text-xs font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-xs dark:bg-card"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {DENSITY_LABELS[choice]}
                  </button>
                );
              })}
            </div>
          }
        />

        <SettingRow
          title="SSH 拓扑栏展示模式"
          description="自动紧凑默认折叠为 34px 单行脉冲条，故障或连接中自动展开诊断画布。"
          control={
            <NativeSelect
              aria-label="SSH 拓扑栏展示模式"
              sizeVariant="sm"
              wrapperClassName="w-32"
              value={topologyMode}
              onChange={(e) =>
                update({
                  topologyMode: e.target.value as TopologyMode,
                })
              }
            >
              {TOPOLOGY_MODE_CHOICES.map((choice) => (
                <option key={choice} value={choice}>
                  {TOPOLOGY_MODE_LABELS[choice]}
                </option>
              ))}
            </NativeSelect>
          }
        />

        <SettingRow
          title="默认每页行数"
          description="新打开表数据浏览页的初始分页大小，单个 tab 内仍可临时调整。"
          control={
            <NativeSelect
              aria-label="默认每页行数"
              sizeVariant="sm"
              wrapperClassName="w-32"
              value={defaultPageSize}
              onChange={(e) =>
                update({ defaultPageSize: Number(e.target.value) })
              }
            >
              {PAGE_SIZE_CHOICES.map((size) => (
                <option key={size} value={size}>
                  {size} 行 / 页
                </option>
              ))}
            </NativeSelect>
          }
        />
      </PreferenceGroup>

      <PreferenceGroup title="软件更新">
        <SettingRow
          title="自动检查更新"
          description="启动 5 秒后检查一次，之后每 24 小时一次；关闭后仍可手动检查。"
          control={
            <Switch
              aria-label="自动检查更新"
              checked={autoCheckUpdate}
              onCheckedChange={(checked) =>
                update({ autoCheckUpdate: checked })
              }
            />
          }
        />

        <div className="px-4 py-3">
          <div className="text-[13px] font-medium text-foreground">更新代理</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            支持 http / https / socks5；留空为直连。修改后点 ✓ 保存，按 Esc 或点
            ✕ 回滚草稿。
          </p>
          <div className="relative mt-2">
            <Input
              type="text"
              inputMode="url"
              spellCheck={false}
              aria-label="更新代理地址"
              aria-invalid={proxyError !== null}
              placeholder="socks5://127.0.0.1:7890"
              sizeVariant="sm"
              value={proxyDraft}
              onChange={(e) => {
                setProxyDraft(e.target.value);
                if (proxyError) setProxyError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitProxy();
                if (e.key === "Escape" && proxyDirty) {
                  e.preventDefault();
                  e.stopPropagation();
                  revertProxy();
                }
              }}
              className={cn("font-mono", proxyDirty && "pr-16")}
            />
            {proxyDirty && (
              <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label="保存代理地址"
                  title="保存（Enter）"
                  onClick={commitProxy}
                  className="rounded-md p-1 text-success hover:bg-accent"
                >
                  <CheckIcon className="size-3.5" strokeWidth={2} />
                </button>
                <button
                  type="button"
                  aria-label="放弃代理地址改动"
                  title="放弃改动（Esc）"
                  onClick={revertProxy}
                  className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <XIcon className="size-3.5" strokeWidth={2} />
                </button>
              </div>
            )}
          </div>
          {proxyError && (
            <p className="mt-1.5 text-xs text-danger-foreground">{proxyError}</p>
          )}
        </div>
      </PreferenceGroup>
    </>
  );
}
