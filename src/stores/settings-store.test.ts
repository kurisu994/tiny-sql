import { beforeEach, describe, expect, it } from "vitest";

import { resetAppearanceForTests } from "@/lib/appearance";
import {
  clampEditorHeight,
  clampSidebarWidth,
  DEFAULT_SETTINGS,
  EDITOR_HEIGHT_MAX,
  EDITOR_HEIGHT_MIN,
  effectiveProxy,
  isValidProxyUrl,
  loadSettings,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  useSettingsStore,
} from "@/stores/settings-store";

const STORAGE_KEY = "tiny-sql:settings";

function mockMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  localStorage.clear();
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, requestedSettingsTab: null });
  document.documentElement.style.removeProperty("--tiny-sql-editor-font-size");
  document.documentElement.style.removeProperty("--tiny-sql-editor-height");
  delete document.documentElement.dataset.density;
  resetAppearanceForTests();
  mockMatchMedia(false);
});

describe("settings-store", () => {
  it("默认值：首次启动无存储时全部回落默认", () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("update 立即持久化并可读回", () => {
    useSettingsStore.getState().update({ autoCheckUpdate: false });
    useSettingsStore.getState().update({ defaultPageSize: 100 });

    expect(loadSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      autoCheckUpdate: false,
      defaultPageSize: 100,
    });
  });

  it("非法值逐字段回落默认，不整体丢弃合法字段", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        autoCheckUpdate: false,
        confirmWrite: "no",
        defaultPageSize: 999,
        editorFontSize: 12,
      }),
    );

    expect(loadSettings()).toEqual({
      ...DEFAULT_SETTINGS,
      autoCheckUpdate: false,
      editorFontSize: 12,
    });
  });

  it("存储内容损坏时回落默认值", () => {
    localStorage.setItem(STORAGE_KEY, "{ 不是 JSON");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("编辑器高度越界时夹紧，hydrate 同步 CSS 变量", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, editorHeight: 9999 }),
    );

    expect(loadSettings().editorHeight).toBe(EDITOR_HEIGHT_MAX);
    expect(clampEditorHeight(Number.NaN)).toBe(DEFAULT_SETTINGS.editorHeight);
    expect(clampEditorHeight(10)).toBe(EDITOR_HEIGHT_MIN);

    useSettingsStore.getState().hydrate();
    expect(document.documentElement.style.getPropertyValue("--tiny-sql-editor-height")).toBe(
      `${EDITOR_HEIGHT_MAX}px`,
    );
  });

  it("hydrate 载入偏好并同步编辑器字号 CSS 变量", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, editorFontSize: 16 }),
    );

    useSettingsStore.getState().hydrate();

    expect(useSettingsStore.getState().editorFontSize).toBe(16);
    expect(
      document.documentElement.style.getPropertyValue(
        "--tiny-sql-editor-font-size",
      ),
    ).toBe("16px");
  });

  it("代理地址校验：留空合法，http / https / socks 均受支持", () => {
    expect(isValidProxyUrl("")).toBe(true);
    expect(isValidProxyUrl("   ")).toBe(true);
    expect(isValidProxyUrl("http://127.0.0.1:7890")).toBe(true);
    expect(isValidProxyUrl("https://proxy.internal:3128")).toBe(true);
    expect(isValidProxyUrl("http://user:pass@127.0.0.1:7890")).toBe(true);
    // socks 由 src-tauri 显式依赖 reqwest 启用 socks feature 支撑
    expect(isValidProxyUrl("socks5://127.0.0.1:7890")).toBe(true);
    expect(isValidProxyUrl("socks5h://proxy.internal:1080")).toBe(true);
    expect(isValidProxyUrl("socks4://1.2.3.4:1080")).toBe(true);

    expect(isValidProxyUrl("ftp://127.0.0.1:2121")).toBe(false);
    expect(isValidProxyUrl("127.0.0.1:7890")).toBe(false);
    expect(isValidProxyUrl("socks5://")).toBe(false);
    expect(isValidProxyUrl(`http://h/${"x".repeat(512)}`)).toBe(false);
  });

  it("effectiveProxy：留空或非法回落直连，合法地址去空白后生效", () => {
    expect(effectiveProxy("")).toBeUndefined();
    expect(effectiveProxy("   ")).toBeUndefined();
    expect(effectiveProxy("ftp://127.0.0.1:2121")).toBeUndefined();
    expect(effectiveProxy("  socks5://127.0.0.1:7890  ")).toBe(
      "socks5://127.0.0.1:7890",
    );
  });

  it("代理地址持久化：旧版本存下的非法值由 effectiveProxy 兜底", () => {
    useSettingsStore.getState().update({ updateProxy: "socks5://127.0.0.1:7890" });
    expect(loadSettings().updateProxy).toBe("socks5://127.0.0.1:7890");

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, updateProxy: "socks5://" }),
    );
    expect(loadSettings().updateProxy).toBe("socks5://");
    expect(effectiveProxy("socks5://")).toBeUndefined();
  });

  it("外观默认跟随系统，非法值回落默认", () => {
    expect(loadSettings().theme).toBe("system");
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, theme: "sepia" }),
    );
    expect(loadSettings().theme).toBe("system");
  });

  it("hydrate / update 外观会切换 html.dark", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, theme: "dark" }),
    );
    useSettingsStore.getState().hydrate();
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    useSettingsStore.getState().update({ theme: "light" });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(loadSettings().theme).toBe("light");
  });

  it("reset 恢复默认并落盘", () => {
    useSettingsStore.getState().update({ confirmWrite: false, editorFontSize: 14 });
    useSettingsStore.getState().reset();

    expect(useSettingsStore.getState().confirmWrite).toBe(true);
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    expect(
      document.documentElement.style.getPropertyValue(
        "--tiny-sql-editor-font-size",
      ),
    ).toBe("12px");
    expect(document.documentElement.dataset.density).toBe("compact");
  });

  it("density 默认 compact 并同步 <html data-density>，非法值回落默认", () => {
    expect(loadSettings().density).toBe("compact");
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, density: "ultra" }),
    );
    expect(loadSettings().density).toBe("compact");

    useSettingsStore.getState().hydrate();
    expect(document.documentElement.dataset.density).toBe("compact");

    useSettingsStore.getState().update({ density: "standard" });
    expect(document.documentElement.dataset.density).toBe("standard");
    expect(loadSettings().density).toBe("standard");
  });

  it("topologyMode / sidebarCollapsed / sidebarWidth 持久化与越界保护", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_SETTINGS,
        topologyMode: "invalid",
        sidebarCollapsed: true,
        sidebarWidth: 9999,
      }),
    );

    const loaded = loadSettings();
    expect(loaded.topologyMode).toBe("auto");
    expect(loaded.sidebarCollapsed).toBe(true);
    expect(loaded.sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(10)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(Number.NaN)).toBe(DEFAULT_SETTINGS.sidebarWidth);

    useSettingsStore.getState().update({
      topologyMode: "expanded",
      sidebarCollapsed: false,
      sidebarWidth: 280,
    });
    expect(loadSettings()).toMatchObject({
      topologyMode: "expanded",
      sidebarCollapsed: false,
      sidebarWidth: 280,
    });
  });

  it("requestedSettingsTab 为瞬态桥接：openSettingsTo / clearSettingsRequest 不写入 localStorage", () => {
    expect(useSettingsStore.getState().requestedSettingsTab).toBeNull();

    useSettingsStore.getState().openSettingsTo("trusted-hosts");
    expect(useSettingsStore.getState().requestedSettingsTab).toBe("trusted-hosts");
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    useSettingsStore.getState().clearSettingsRequest();
    expect(useSettingsStore.getState().requestedSettingsTab).toBeNull();
  });
});
