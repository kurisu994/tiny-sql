// SSH 信任主机管理与 ~/.ssh/config 只读导入 IPC 封装

import { invoke } from "@tauri-apps/api/core";

import type { SshHopConfig } from "@/lib/tauri-api";

/** SSH 认证方式扩展（兼容 keyboardInteractive） */
export type ExtendedSshAuthType =
  | SshHopConfig["authType"]
  | "keyboardInteractive";

/** 后端下发 SSH 交互式认证（OTP / 2FA）挑战的事件名 */
export const SSH_KEYBOARD_INTERACTIVE_EVENT =
  "ssh:keyboard-interactive-request";

/** SSH 交互式认证单条提示载荷 */
export interface KeyboardInteractivePromptPayload {
  prompt: string;
  echo: boolean;
}

/** `ssh:keyboard-interactive-request` 事件载荷 */
export interface KeyboardInteractiveRequestPayload {
  challengeId: string;
  connectionId: string;
  hopIndex: number;
  host: string;
  port: number;
  username: string;
  name: string;
  instructions: string;
  prompts: KeyboardInteractivePromptPayload[];
}

/** 已记录的 SSH 信任主机指纹条目（来自自有 known_hosts.json） */
export interface KnownHostEntry {
  hostPort: string;
  host: string;
  port: number;
  fingerprint: string;
}

/** `~/.ssh/config` 单次只读导入结果 */
export interface SshConfigImportResponse {
  alias: string;
  hops: SshHopConfig[];
  warnings: string[];
}

/** SSH 信任主机与 Config 导入相关 Tauri command */
export const sshApi = {
  /** 列出自有 known_hosts.json 中全部已信任主机指纹 */
  listKnownHosts: () => invoke<KnownHostEntry[]>("ssh_known_hosts_list"),
  /** 从自有 known_hosts.json 移除指定 host:port 指纹；移除后下次连接将重新触发 TOFU */
  removeKnownHost: (hostPort: string) =>
    invoke<boolean>("ssh_known_hosts_remove", { hostPort }),
  /** 单次只读列出 ~/.ssh/config 中的具名 Host 别名 */
  listConfigHosts: () => invoke<string[]>("ssh_config_list_hosts"),
  /** 单次只读解析 ~/.ssh/config 中目标 Host 及其递归 ProxyJump 多跳链路 */
  resolveConfigHost: (alias: string) =>
    invoke<SshConfigImportResponse>("ssh_config_resolve_host", { alias }),
  /** 回传 SSH keyboard-interactive 挑战回答；取消时传 null */
  respondKeyboardInteractive: (
    challengeId: string,
    answers: string[] | null,
  ) =>
    invoke<void>("ssh_keyboard_interactive_response", {
      challengeId,
      answers,
    }),
};
