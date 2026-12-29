// 全局快捷键匹配与跨平台展示文案（Apple HIG §2.4）
//
// 核心约束：
// 1. 严格校验全部修饰键（metaKey / ctrlKey / altKey / shiftKey），
//    例如 Cmd+S 必须确保 !ctrlKey && !altKey && !shiftKey，避免 ⌥⌘S 误触保存。
// 2. 忽略中文输入法合成（isComposing / keyCode === 229），避免吞掉候选上屏键。
// 3. 在 macOS 上按下 Option 组合键时 event.key 可能变为扩展字符（如 ⌥S -> "ß"），
//    通过 event.code 兜底匹配物理按键，保证 ⌥⌘S / ⌥⌘B 稳定生效。

/** 单个快捷键定义 */
export interface ShortcutSpec {
  /** 目标键（大小写不敏感，如 "s" / "k" / "Enter" / "Escape" / "\\" / "," / "/"） */
  key: string;
  /** 可选物理键位 code（如 "Slash"），用于键盘布局差异或修饰键改写 event.key 时兜底 */
  code?: string;
  /** 平台主修饰键：macOS 为 Cmd (metaKey)，Windows / Linux 为 Ctrl (ctrlKey) */
  mod?: boolean;
  /** 显式要求 Control 键 */
  ctrl?: boolean;
  /** 显式要求 Meta / Command 键 */
  meta?: boolean;
  /** 显式要求 Alt / Option 键 */
  alt?: boolean;
  /** 显式要求 Shift 键 */
  shift?: boolean;
  /** 是否允许长按重复触发（默认 false） */
  allowRepeat?: boolean;
}

/** 快捷键匹配可选项（主要供测试指定平台或忽略 defaultPrevented） */
export interface MatchShortcutOptions {
  /** 显式指定是否按 macOS 语义匹配；省略时自动检测当前运行平台 */
  isMac?: boolean;
  /** 捕获阶段或自定义监听需要忽略 defaultPrevented 时传 true */
  ignoreDefaultPrevented?: boolean;
}

/** 供 matchesShortcut 读取的最小键盘事件形状，便于单测构造轻量事件对象 */
export type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
> & {
  code?: string;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  defaultPrevented?: boolean;
};

/** 规范化的全站快捷键目录（见 UI_UX_DESIGN_REVIEW §2.4） */
export const APP_SHORTCUTS = {
  commandPalette: { key: "k", mod: true },
  shortcutHelp: { key: "/", code: "Slash", mod: true },
  saveSql: { key: "s", mod: true },
  saveSqlAs: { key: "s", mod: true, shift: true },
  openSql: { key: "o", mod: true },
  executeQuery: { key: "Enter", mod: true },
  aiAssist: { key: "i", mod: true },
  copyAsJson: { key: "j", mod: true, shift: true },
  copyAsMarkdown: { key: "m", mod: true, shift: true },
  copyAsInsert: { key: "i", mod: true, shift: true },
  closeTab: { key: "w", mod: true },
  newTab: { key: "t", mod: true },
  openSettings: { key: ",", mod: true },
  toggleConnectionSidebar: { key: "s", mod: true, alt: true },
  toggleSchemaSidebar: { key: "b", mod: true, alt: true },
  toggleSchemaSidebarAlt: { key: "\\", mod: true },
  escape: { key: "Escape" },
} as const satisfies Record<string, ShortcutSpec>;

/** 检测当前是否运行在 macOS / Apple 平台（SSR 与 jsdom 下安全回落）。 */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const uaDataPlatform = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  const raw = uaDataPlatform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(raw);
}

/** 判断键盘事件是否处于 IME 输入法合成中（中文/日文选词期间不拦截）。 */
export function isImeComposing(event: ShortcutKeyEvent): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229;
}

/** 把目标 key 映射到物理 event.code，解决 macOS Option 组合键改变 event.key 的问题。 */
function expectedPhysicalCode(key: string): string | null {
  if (key.length === 1) {
    const upper = key.toUpperCase();
    if (upper >= "A" && upper <= "Z") return `Key${upper}`;
    if (upper >= "0" && upper <= "9") return `Digit${upper}`;
    switch (key) {
      case ",":
        return "Comma";
      case ".":
        return "Period";
      case "\\":
        return "Backslash";
      case "/":
        return "Slash";
      case "[":
        return "BracketLeft";
      case "]":
        return "BracketRight";
      default:
        return null;
    }
  }
  return null;
}

function matchesKey(event: ShortcutKeyEvent, spec: ShortcutSpec): boolean {
  const normalizedTarget = spec.key.toLowerCase();
  if (event.key.toLowerCase() === normalizedTarget) return true;
  if (spec.code && event.code === spec.code) return true;
  // 仅当按下 Alt/Option（macOS 产生扩展字符）且提供了物理 code 时按 code 兜底
  if (event.altKey && event.code) {
    const physical = expectedPhysicalCode(spec.key);
    if (physical && event.code === physical) return true;
  }
  return false;
}

/**
 * 精确匹配键盘事件与快捷键规范：
 * 严格比对 metaKey / ctrlKey / altKey / shiftKey 四个布尔位，防止组合键串扰。
 */
export function matchesShortcut(
  event: ShortcutKeyEvent,
  spec: ShortcutSpec,
  options?: MatchShortcutOptions,
): boolean {
  if (isImeComposing(event)) return false;
  if (!options?.ignoreDefaultPrevented && event.defaultPrevented) return false;
  if (!spec.allowRepeat && event.repeat) return false;

  const isMac = options?.isMac ?? isMacPlatform();
  const expectMeta = isMac ? Boolean(spec.mod || spec.meta) : Boolean(spec.meta);
  const expectCtrl = isMac ? Boolean(spec.ctrl) : Boolean(spec.mod || spec.ctrl);
  const expectAlt = Boolean(spec.alt);
  const expectShift = Boolean(spec.shift);

  if (
    Boolean(event.metaKey) !== expectMeta ||
    Boolean(event.ctrlKey) !== expectCtrl ||
    Boolean(event.altKey) !== expectAlt ||
    Boolean(event.shiftKey) !== expectShift
  ) {
    return false;
  }

  return matchesKey(event, spec);
}

/** 格式化单键展示标签（macOS 用符号，其他平台用清晰英文名）。 */
function formatKeyLabel(key: string, isMac: boolean): string {
  switch (key.toLowerCase()) {
    case "enter":
      return isMac ? "↩" : "Enter";
    case "escape":
      return isMac ? "⎋" : "Esc";
    case "backspace":
      return isMac ? "⌫" : "Backspace";
    case "tab":
      return isMac ? "⇥" : "Tab";
    case "arrowup":
      return "↑";
    case "arrowdown":
      return "↓";
    case "arrowleft":
      return "←";
    case "arrowright":
      return "→";
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}

/**
 * 生成快捷键展示文案：
 * - macOS 遵循 Apple HIG 修饰键顺序 ⌃⌥⇧⌘（例如 ⌥⌘S、⌘↩）；
 * - 非 macOS 输出 Ctrl+Alt+Shift+S 形式。
 */
export function formatShortcut(
  spec: ShortcutSpec,
  options?: { isMac?: boolean },
): string {
  const isMac = options?.isMac ?? isMacPlatform();
  const keyLabel = formatKeyLabel(spec.key, isMac);

  if (isMac) {
    let prefix = "";
    if (spec.ctrl) prefix += "⌃";
    if (spec.alt) prefix += "⌥";
    if (spec.shift) prefix += "⇧";
    if (spec.mod || spec.meta) prefix += "⌘";
    return `${prefix}${keyLabel}`;
  }

  const parts: string[] = [];
  if (spec.mod || spec.ctrl) parts.push("Ctrl");
  if (spec.alt) parts.push("Alt");
  if (spec.shift) parts.push("Shift");
  if (spec.meta) parts.push("Meta");
  parts.push(keyLabel);
  return parts.join("+");
}

/** 判断事件源是否处于普通可编辑控件内（input / textarea / select / contentEditable）。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

/** 检测当前 DOM 是否存在打开的模态弹窗或全屏锁屏，用于全局快捷键让位。 */
export function hasActiveModalLayer(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[data-modal-lock="true"], [data-slot="alert-dialog-content"], [data-slot="dialog-content"]',
    ),
  );
}
