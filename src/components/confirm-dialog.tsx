"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangleIcon, HelpCircleIcon } from "lucide-react";

import { ConnectionIdentityBadge } from "@/components/shared/connection-identity-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useConfirmStore } from "@/stores/confirm-store";

/** 队列自动晋升下一条确认请求时的确认按钮防误触冷却时间（ms） */
export const CONFIRM_PROMOTION_GUARD_MS = 250;

/**
 * 全局确认弹窗（P0-03 & Apple HIG §2.4）：
 * - 固定处于 z-[70]（由 AlertDialog 保证），永远浮于业务 Sheet 与锁屏之上；
 * - 消费 confirm-store 的 FIFO 队列并按请求 ID 结算，避免并发覆盖或误取消后续项；
 * - 队列切换瞬间提供短时防双击/连点保护，阻止双击确认第一项时误批准下一项危险操作；
 * - 支持多行换行（whitespace-pre-line break-words）、可选目标身份条与可滚动等宽 SQL/详情预览；
 * - danger 为 true 时默认聚焦取消按钮，防止裸按 Enter 误触发破坏性操作。
 */
export function ConfirmDialog() {
  const current = useConfirmStore((s) => s.current);
  const pendingCount = useConfirmStore((s) => s.pending.length);
  const respond = useConfirmStore((s) => s.respond);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const prevActiveIdRef = useRef<string | null>(null);
  // 同步时间戳保护：即使两次点击落在 React 重渲染前同一事件循环内，也绝不跨请求批准
  const guardUntilRef = useRef<number>(0);
  const [promotionGuarded, setPromotionGuarded] = useState(false);

  const activeId = current?.id ?? null;
  const isDanger = Boolean(current?.danger);
  const hideCancel = Boolean(current?.hideCancel);
  const previewText = current?.sql ?? current?.detail ?? null;
  const hasPreview = Boolean(previewText && previewText.trim().length > 0);

  // 监测直接从上一条非空请求晋升到下一条请求（包含外部 store 触发的晋升）
  useEffect(() => {
    const prevId = prevActiveIdRef.current;
    prevActiveIdRef.current = activeId;

    if (!activeId) {
      guardUntilRef.current = 0;
      setPromotionGuarded(false);
      return;
    }

    if (prevId !== null && prevId !== activeId) {
      guardUntilRef.current = Date.now() + CONFIRM_PROMOTION_GUARD_MS;
      setPromotionGuarded(true);
    }
  }, [activeId]);

  useEffect(() => {
    if (!promotionGuarded || !activeId) return;
    const remaining = Math.max(0, guardUntilRef.current - Date.now());
    const timer = globalThis.setTimeout(() => {
      guardUntilRef.current = 0;
      setPromotionGuarded(false);
    }, remaining || CONFIRM_PROMOTION_GUARD_MS);
    return () => globalThis.clearTimeout(timer);
  }, [activeId, promotionGuarded]);

  // 队列从上一条无缝切到下一条危险确认时，同样把焦点落到取消按钮
  useEffect(() => {
    if (!activeId || !isDanger || hideCancel) return;
    const frame = globalThis.requestAnimationFrame?.(() => {
      cancelRef.current?.focus();
    });
    cancelRef.current?.focus();
    return () => {
      if (frame !== undefined) globalThis.cancelAnimationFrame?.(frame);
    };
  }, [activeId, isDanger, hideCancel]);

  function settleCurrent(ok: boolean) {
    if (!activeId) return;
    if (useConfirmStore.getState().pending.length > 0) {
      guardUntilRef.current = Date.now() + CONFIRM_PROMOTION_GUARD_MS;
      setPromotionGuarded(true);
    }
    respond(ok, activeId);
  }

  return (
    <AlertDialog
      open={current !== null}
      onOpenChange={(open) => {
        // Esc 关闭视为否定，按 activeId 结算避免影响队列中的下一条请求
        if (!open && activeId) settleCurrent(false);
      }}
    >
      <AlertDialogContent
        size={hasPreview ? "lg" : "default"}
        onOpenAutoFocus={(event) => {
          if (isDanger && !hideCancel) {
            event.preventDefault();
            cancelRef.current?.focus();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogMedia tone={isDanger ? "danger" : "info"}>
            {isDanger ? (
              <AlertTriangleIcon strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <HelpCircleIcon strokeWidth={1.75} aria-hidden="true" />
            )}
          </AlertDialogMedia>
          <AlertDialogTitle>{current?.title ?? "确认操作"}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line break-words">
            {current?.message}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {current?.target && (
          <ConnectionIdentityBadge
            target={current.target}
            variant="sheet"
            className="w-full"
          />
        )}

        {hasPreview && previewText && (
          <div className="min-w-0">
            <pre
              data-slot="confirm-sql-preview"
              className="max-h-52 overflow-auto rounded-xl border border-border bg-muted/65 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground select-text"
            >
              {previewText}
            </pre>
          </div>
        )}

        <AlertDialogFooter>
          {pendingCount > 0 && (
            <span className="mr-auto text-xs text-muted-foreground tabular-nums">
              另有 {pendingCount} 项待确认
            </span>
          )}
          {!hideCancel && (
            <AlertDialogCancel
              ref={cancelRef}
              onClick={(event) => {
                event.preventDefault();
                settleCurrent(false);
              }}
            >
              {current?.cancelText ?? "取消"}
            </AlertDialogCancel>
          )}
          <AlertDialogAction
            variant={isDanger ? "destructive" : "default"}
            disabled={promotionGuarded}
            onClick={(event) => {
              event.preventDefault();
              // 阻断双击连击（detail > 1）及队列切换冷却期内的跨请求误确认
              if (
                event.detail > 1 ||
                promotionGuarded ||
                Date.now() < guardUntilRef.current
              ) {
                return;
              }
              settleCurrent(true);
            }}
          >
            {current?.confirmText ?? "确定"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
