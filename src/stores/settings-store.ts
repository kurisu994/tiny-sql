// 应用偏好设置（zustand）
//
// 只存「纯 UI 偏好」，落 localStorage：不含密钥、连接信息等敏感数据，
// 因此不走后端加密 store（与 column-widths 的持久化策略一致）。
// 读取容错：localStorage 不可用或内容损坏时静默回落到默认值，
// 保证隐私模式 / 首次启动也能正常用。

import { create } from "zustand";

import {
  applyAppearance,
  isThemePreference,
  type ThemePreference,
} from "@/lib/appearance";

const STORAGE_KEY = "tiny-sql:settings";

/** 数据浏览默认每页行数的可选项，与 browse-view 的分页下拉保持一致 */
export const PAGE_SIZE_CHOICES = [100, 500, 1000] as const;
/** SQL 编辑器字号可选项（px） */
export const EDITOR_FONT_SIZE_CHOICES = [11, 12, 13, 14, 16] as const;
/** SQL 编辑器高度拖拽范围（px） */
export const EDITOR_HEIGHT_MIN = 120;
export const EDITOR_HEIGHT_MAX = 560;
/** 左侧连接侧栏宽度拖拽范围（px） */
export const SIDEBAR_WIDTH_MIN = 180;
export const SIDEBAR_WIDTH_MAX = 420;
const DEFAULT_SIDEBAR_WIDTH = 240;

export type { ThemePreference };

/** 界面生产力密度模式（compact 默认 24px 高密度 / standard 28px 舒适留白） */
export const DENSITY_CHOICES = ["compact", "standard"] as const;
export type DensityMode = (typeof DENSITY_CHOICES)[number];
export const DENSITY_LABELS: Record<DensityMode, string> = {
  compact: "紧凑",
  standard: "标准",
};

export function isDensityMode(value: unknown): value is DensityMode {
  return value === "compact" || value === "standard";
}

/** SSH 拓扑可观测栏默认展示策略 */
export const TOPOLOGY_MODE_CHOICES = ["auto", "expanded", "compact"] as const;
export type TopologyMode = (typeof TOPOLOGY_MODE_CHOICES)[number];
export const TOPOLOGY_MODE_LABELS: Record<TopologyMode, string> = {
  auto: "自动紧凑",
  expanded: "始终展开",
  compact: "手动紧凑",
};

export function isTopologyMode(value: unknown): value is TopologyMode {
  return value === "auto" || value === "expanded" || value === "compact";
}

/** 设置中心分页标识（用于跨模块安全跳转，如 MITM 告警直达信任主机） */
export type SettingsTabId =
  | "general"
  | "editor"
  | "security"
  | "trusted-hosts"
  | "ai"
  | "about";

/** 代理地址最大长度，防止误粘贴超长内容塞满 localStorage */
const PROXY_MAX_LENGTH = 512;
/** AI 接口地址与模型名最大长度，仅存非敏感偏好 */
const AI_URL_MAX_LENGTH = 512;
const AI_MODEL_MAX_LENGTH = 128;

/** BYOK AI 服务商类型（FR-265） */
export type AiProvider = "openai_compatible" | "ollama";

export function isAiProvider(value: unknown): value is AiProvider {
  return value === "openai_compatible" || value === "ollama";
}

/**
 * 更新代理支持的 scheme，与后端 reqwest 的能力一一对应。
 *
 * socks 一族需要 reqwest 的 socks feature，由 `src-tauri/Cargo.toml` 显式依赖
 * reqwest 启用（见那里的注释与 `update_proxy_supports_*` 测试）。
 */
const PROXY_SCHEMES = [
  "http:",
  "https:",
  "socks4:",
  "socks4a:",
  "socks5:",
  "socks5h:",
];

/** 校验更新代理地址。空串合法，表示不使用代理。 */
export function isValidProxyUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (value.length > PROXY_MAX_LENGTH) return false;
  try {
    const url = new URL(value);
    return PROXY_SCHEMES.includes(url.protocol) && url.hostname !== "";
  } catch {
    return false;
  }
}

/** 取实际生效的代理地址：留空或非法时返回 undefined（即直连） */
export function effectiveProxy(raw: string): string | undefined {
  const value = raw.trim();
  if (!value || !isValidProxyUrl(value)) return undefined;
  return value;
}

/** 可持久化的偏好项 */
export interface Settings {
  /** 启动后与每 24 小时自动检查更新 */
  autoCheckUpdate: boolean;
  /** 检查与下载更新使用的代理地址（http / https / socks5 等），空串表示直连 */
  updateProxy: string;
  /** 执行写操作（INSERT/UPDATE/DELETE/DDL 等）前弹二次确认 */
  confirmWrite: boolean;
  /** 新建表数据浏览 tab 时的默认每页行数 */
  defaultPageSize: number;
  /** SQL 编辑器字号（px） */
  editorFontSize: number;
  /** SQL 编辑器高度（px），拖拽分隔条后记住 */
  editorHeight: number;
  /** 界面外观：跟随系统 / 浅色 / 深色 */
  theme: ThemePreference;
  /** 界面密度：紧凑（24px） / 标准（28px），同步到 <html data-density> */
  density: DensityMode;
  /** SSH 拓扑条展示模式：自动紧凑 / 始终展开 / 手动紧凑 */
  topologyMode: TopologyMode;
  /** 左侧连接侧栏是否收起 */
  sidebarCollapsed: boolean;
  /** 左侧连接侧栏宽度（px） */
  sidebarWidth: number;
  /** BYOK AI 副驾驶总开关（默认关闭；FR-265） */
  aiEnabled: boolean;
  /** BYOK AI 服务商（openai_compatible / ollama） */
  aiProvider: AiProvider;
  /** BYOK AI 接口地址（不含密钥） */
  aiBaseUrl: string;
  /** BYOK AI 模型名称 */
  aiModel: string;
}

/** 把编辑器高度限制在可拖范围内；非法值回落默认高度 */
export function clampEditorHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EDITOR_HEIGHT;
  return Math.min(EDITOR_HEIGHT_MAX, Math.max(EDITOR_HEIGHT_MIN, Math.round(value)));
}

/** 把侧栏宽度限制在可拖范围内；非法值回落默认宽度 */
export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, Math.round(value)));
}

const DEFAULT_EDITOR_HEIGHT = 240;

export const DEFAULT_SETTINGS: Settings = {
  autoCheckUpdate: true,
  updateProxy: "",
  confirmWrite: true,
  defaultPageSize: 1000,
  editorFontSize: 12,
  editorHeight: DEFAULT_EDITOR_HEIGHT,
  theme: "system",
  density: "compact",
  topologyMode: "auto",
  sidebarCollapsed: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  aiEnabled: false,
  aiProvider: "openai_compatible",
  aiBaseUrl: "",
  aiModel: "",
};

/** 逐字段校验读回的 JSON：任何字段缺失或越界都退回默认值，不整体丢弃 */
function sanitize(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_SETTINGS };
  const value = raw as Record<string, unknown>;
  const pick = <T extends number>(key: string, choices: readonly T[], fallback: T): T => {
    const v = value[key];
    return typeof v === "number" && (choices as readonly number[]).includes(v)
      ? (v as T)
      : fallback;
  };
  return {
    autoCheckUpdate:
      typeof value.autoCheckUpdate === "boolean"
        ? value.autoCheckUpdate
        : DEFAULT_SETTINGS.autoCheckUpdate,
    // 兜底非法值：旧版本存进来的内容也由 effectiveProxy 在使用点回落直连
    updateProxy:
      typeof value.updateProxy === "string" &&
      value.updateProxy.length <= PROXY_MAX_LENGTH
        ? value.updateProxy
        : DEFAULT_SETTINGS.updateProxy,
    confirmWrite:
      typeof value.confirmWrite === "boolean"
        ? value.confirmWrite
        : DEFAULT_SETTINGS.confirmWrite,
    defaultPageSize: pick(
      "defaultPageSize",
      PAGE_SIZE_CHOICES,
      DEFAULT_SETTINGS.defaultPageSize as (typeof PAGE_SIZE_CHOICES)[number],
    ),
    editorFontSize: pick(
      "editorFontSize",
      EDITOR_FONT_SIZE_CHOICES,
      DEFAULT_SETTINGS.editorFontSize as (typeof EDITOR_FONT_SIZE_CHOICES)[number],
    ),
    editorHeight: clampEditorHeight(
      typeof value.editorHeight === "number"
        ? value.editorHeight
        : DEFAULT_SETTINGS.editorHeight,
    ),
    theme: isThemePreference(value.theme) ? value.theme : DEFAULT_SETTINGS.theme,
    density: isDensityMode(value.density)
      ? value.density
      : DEFAULT_SETTINGS.density,
    topologyMode: isTopologyMode(value.topologyMode)
      ? value.topologyMode
      : DEFAULT_SETTINGS.topologyMode,
    sidebarCollapsed:
      typeof value.sidebarCollapsed === "boolean"
        ? value.sidebarCollapsed
        : DEFAULT_SETTINGS.sidebarCollapsed,
    sidebarWidth: clampSidebarWidth(
      typeof value.sidebarWidth === "number"
        ? value.sidebarWidth
        : DEFAULT_SETTINGS.sidebarWidth,
    ),
    aiEnabled:
      typeof value.aiEnabled === "boolean"
        ? value.aiEnabled
        : DEFAULT_SETTINGS.aiEnabled,
    aiProvider: isAiProvider(value.aiProvider)
      ? value.aiProvider
      : DEFAULT_SETTINGS.aiProvider,
    aiBaseUrl:
      typeof value.aiBaseUrl === "string" &&
      value.aiBaseUrl.length <= AI_URL_MAX_LENGTH
        ? value.aiBaseUrl
        : DEFAULT_SETTINGS.aiBaseUrl,
    aiModel:
      typeof value.aiModel === "string" &&
      value.aiModel.length <= AI_MODEL_MAX_LENGTH
        ? value.aiModel
        : DEFAULT_SETTINGS.aiModel,
  };
}

/** 从 localStorage 读取偏好，损坏或不可用时回落默认值 */
export function loadSettings(): Settings {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return sanitize(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function snapshot(state: Settings): Settings {
  return {
    autoCheckUpdate: state.autoCheckUpdate,
    updateProxy: state.updateProxy,
    confirmWrite: state.confirmWrite,
    defaultPageSize: state.defaultPageSize,
    editorFontSize: state.editorFontSize,
    editorHeight: state.editorHeight,
    theme: state.theme,
    density: state.density,
    topologyMode: state.topologyMode,
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth,
    aiEnabled: state.aiEnabled,
    aiProvider: state.aiProvider,
    aiBaseUrl: state.aiBaseUrl,
    aiModel: state.aiModel,
  };
}

function persist(settings: Settings) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage 不可用时降级为「本次会话内有效」
  }
}

/**
 * 把编辑器字号写进 CSS 变量：CodeMirror 主题读 var(--tiny-sql-editor-font-size)，
 * 改字号无需重建编辑器实例。
 */
export function applyEditorFontSize(size: number) {
  globalThis.document?.documentElement.style.setProperty(
    "--tiny-sql-editor-font-size",
    `${size}px`,
  );
}

/** 编辑器高度走 CSS 变量，拖拽时不用重建 CodeMirror。 */
export function applyEditorHeight(height: number) {
  globalThis.document?.documentElement.style.setProperty(
    "--tiny-sql-editor-height",
    `${clampEditorHeight(height)}px`,
  );
}

/** 把界面密度同步到 <html data-density>，由 globals.css 切换行高与控件尺寸。 */
export function applyDensity(density: DensityMode) {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  root.dataset.density = density;
}

interface SettingsState extends Settings {
  /** 非持久化瞬态桥接：由任意子模块请求打开设置弹窗并切至指定 Tab */
  requestedSettingsTab: SettingsTabId | null;
  /** 请求打开设置并切换到指定分页（不落盘） */
  openSettingsTo: (tab: SettingsTabId) => void;
  /** 设置弹窗消费完跳转请求后清理瞬态 */
  clearSettingsRequest: () => void;
  /** 从 localStorage 载入并同步副作用（CSS 变量、外观 class 与 data-density），应用启动时调用一次 */
  hydrate: () => void;
  /** 更新部分字段并立即持久化 */
  update: (patch: Partial<Settings>) => void;
  /** 全部恢复默认 */
  reset: () => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_SETTINGS,
  requestedSettingsTab: null,

  openSettingsTo: (tab) => set({ requestedSettingsTab: tab }),

  clearSettingsRequest: () => set({ requestedSettingsTab: null }),

  hydrate: () => {
    const loaded = loadSettings();
    set(loaded);
    applyEditorFontSize(loaded.editorFontSize);
    applyEditorHeight(loaded.editorHeight);
    applyAppearance(loaded.theme);
    applyDensity(loaded.density);
  },

  update: (patch) => {
    const normalized: Partial<Settings> = { ...patch };
    if (normalized.editorHeight !== undefined) {
      normalized.editorHeight = clampEditorHeight(normalized.editorHeight);
    }
    if (normalized.sidebarWidth !== undefined) {
      normalized.sidebarWidth = clampSidebarWidth(normalized.sidebarWidth);
    }
    set(normalized);
    const next = snapshot(get());
    persist(next);
    if (patch.editorFontSize !== undefined) applyEditorFontSize(next.editorFontSize);
    if (patch.editorHeight !== undefined) applyEditorHeight(next.editorHeight);
    if (patch.theme !== undefined) applyAppearance(next.theme);
    if (patch.density !== undefined) applyDensity(next.density);
  },

  reset: () => {
    set({ ...DEFAULT_SETTINGS });
    persist({ ...DEFAULT_SETTINGS });
    applyEditorFontSize(DEFAULT_SETTINGS.editorFontSize);
    applyEditorHeight(DEFAULT_SETTINGS.editorHeight);
    applyAppearance(DEFAULT_SETTINGS.theme);
    applyDensity(DEFAULT_SETTINGS.density);
  },
}));
