"use client";

import * as React from "react";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 弹窗尺寸档位，涵盖标准弹窗与 macOS 固定三段式 Sheet。 */
export type DialogSize = "sm" | "md" | "lg" | "xl" | "sheet";

/**
 * 弹窗层级档位（P0-03 统一模态栈）：
 * - dialog: 常规业务 Sheet（z-50）
 * - security: 连接期安全认证如 TOFU / Passphrase（z-[60]）
 * - lock: 主密码不透明隐私锁屏（z-[65]）
 * （全局 AlertDialog / ConfirmDialog 固定在 z-[70]，始终位于最顶层。）
 */
export type DialogTier = "dialog" | "security" | "lock";

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-md",
  lg: "sm:max-w-lg",
  xl: "sm:max-w-2xl",
  sheet:
    "sm:max-w-2xl max-h-[85vh] flex flex-col gap-0 overflow-hidden p-0",
};

const DIALOG_OVERLAY_TIER_CLASS: Record<DialogTier, string> = {
  dialog: "z-50 bg-black/22 dark:bg-black/48 supports-backdrop-filter:backdrop-blur-[2px]",
  security: "z-[60] bg-black/32 dark:bg-black/58 supports-backdrop-filter:backdrop-blur-xs",
  lock: "z-[65] bg-background",
};

const DIALOG_CONTENT_TIER_CLASS: Record<DialogTier, string> = {
  dialog: "z-50",
  security: "z-[60]",
  lock: "z-[65]",
};

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

/** 弹窗遮罩层，按 tier 控制 z-index 与隐私不透明度。 */
function DialogOverlay({
  className,
  tier = "dialog",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay> & {
  tier?: DialogTier;
}) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      data-tier={tier}
      className={cn(
        "fixed inset-0 isolate duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        DIALOG_OVERLAY_TIER_CLASS[tier],
        className,
      )}
      {...props}
    />
  );
}

/** macOS 风格模态弹窗内容容器，支持 size 与层级 tier。 */
function DialogContent({
  className,
  overlayClassName,
  children,
  showCloseButton = true,
  size = "sm",
  tier = "dialog",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  size?: DialogSize;
  tier?: DialogTier;
  overlayClassName?: string;
}) {
  return (
    <DialogPortal>
      <DialogOverlay tier={tier} className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        data-tier={tier}
        data-modal-lock={tier === "lock" ? "true" : undefined}
        className={cn(
          "fixed top-1/2 left-1/2 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl bg-card p-5 text-sm text-card-foreground shadow-2xl ring-1 ring-border duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          DIALOG_CONTENT_TIER_CLASS[tier],
          DIALOG_SIZE_CLASS[size],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-3 right-3 text-muted-foreground hover:text-foreground"
              size="icon-sm"
              aria-label="关闭"
            >
              <XIcon className="size-4" strokeWidth={1.75} />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5", className)}
      {...props}
    />
  );
}

/** 固定 Sheet 模式的独立可滚动正文区。 */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn("min-h-0 flex-1 overflow-y-auto px-5 py-4", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-2xl border-t border-border bg-sidebar/70 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">关闭</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-[15px] leading-snug font-semibold tracking-tight text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-xs leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
