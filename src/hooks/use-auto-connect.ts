"use client";

import { useEffect, useRef } from "react";

import { useConnectionStore } from "@/stores/connection-store";
import { useSecurityStore } from "@/stores/security-store";
import { useSessionStore } from "@/stores/session-store";

/**
 * 启动自动连接（Phase 0）：
 *
 * 在主密码状态已就绪且未锁定、连接列表完成首轮加载后，最多触发一次；
 * 按列表顺序串行打开所有勾选 `autoConnect` 的连接。若当前已有打开会话则跳过；
 * 任一连接触发私钥 passphrase 弹窗或失败则立即中止后续自动连接。
 */
export function useAutoConnect(): void {
  const securityInitialized = useSecurityStore((s) => s.initialized);
  const securityStatus = useSecurityStore((s) => s.status);
  const connections = useConnectionStore((s) => s.connections);
  const connectionsInitialized = useConnectionStore((s) => s.initialized);
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (triggeredRef.current) return;
    if (!securityInitialized || securityStatus === "locked" || !connectionsInitialized) {
      return;
    }

    // 即使列表为空也立即锁存，避免用户首次新建勾选 autoConnect 的连接保存后被误触直连
    triggeredRef.current = true;

    const session = useSessionStore.getState();
    if (
      session.openId !== null ||
      session.status === "connecting" ||
      session.passphraseFor !== null
    ) {
      return;
    }

    const targets = connections.filter((conn) => conn.advanced.autoConnect);
    if (targets.length === 0) return;

    void (async () => {
      for (const conn of targets) {
        let preempted = false;
        const unsubscribe = useSessionStore.subscribe((state) => {
          if (
            (state.openId !== null && state.openId !== conn.id) ||
            (state.activeConnection !== null &&
              state.activeConnection.id !== conn.id)
          ) {
            preempted = true;
          }
        });

        try {
          await useSessionStore.getState().open(conn.id, undefined, conn);
        } finally {
          unsubscribe();
        }

        const latest = useSessionStore.getState();
        if (
          preempted ||
          latest.passphraseFor !== null ||
          latest.status === "error" ||
          latest.status === "connecting" ||
          (latest.openId !== null && latest.openId !== conn.id)
        ) {
          break;
        }
      }
    })();
  }, [securityInitialized, securityStatus, connections, connectionsInitialized]);
}
