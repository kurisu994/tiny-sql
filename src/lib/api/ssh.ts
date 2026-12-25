// SSH 信任主机管理与 ~/.ssh/config 只读导入 IPC 封装

import { invoke } from "@tauri-apps/api/core";

import type { SshHopConfig } from "@/lib/tauri-api";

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
};
