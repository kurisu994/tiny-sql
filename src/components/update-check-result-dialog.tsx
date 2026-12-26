"use client";

import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface UpdateCheckResultDialogProps {
  notice: string | null;
  error: string | null;
  onDismiss: () => void;
}

/** 展示应用菜单手动检查更新后的成功或失败结果（保留「知道了」按钮文案契约）。 */
export function UpdateCheckResultDialog({
  notice,
  error,
  onDismiss,
}: UpdateCheckResultDialogProps) {
  const open = Boolean(notice || error);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDismiss();
      }}
    >
      <DialogContent size="sm">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span
              className={
                error
                  ? "flex size-9 shrink-0 items-center justify-center rounded-xl bg-danger-subtle text-danger-foreground"
                  : "flex size-9 shrink-0 items-center justify-center rounded-xl bg-success-subtle text-success-foreground"
              }
            >
              {error ? (
                <CircleAlertIcon className="size-4.5" strokeWidth={1.75} />
              ) : (
                <CircleCheckIcon className="size-4.5" strokeWidth={1.75} />
              )}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle>
                {error ? "检查更新失败" : "检查更新"}
              </DialogTitle>
              <DialogDescription>{error ?? notice}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" onClick={onDismiss}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
