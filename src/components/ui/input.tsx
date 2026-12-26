"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/** 输入框尺寸档位：sm（28px 紧凑）/ default（32px 标准）。 */
export interface InputProps extends React.ComponentProps<"input"> {
  sizeVariant?: "sm" | "default";
}

/** Apple HIG 风格文本输入框原语，内置极细描边、焦点光环与校验态样式。 */
function Input({
  className,
  type = "text",
  sizeVariant = "default",
  ...props
}: InputProps) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={sizeVariant}
      className={cn(
        "flex w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-[13px] text-foreground shadow-2xs transition-[border-color,box-shadow,background-color] duration-120 outline-none selection:bg-primary-subtle selection:text-foreground placeholder:text-muted-foreground/75 focus-visible:border-primary/60 focus-visible:ring-[3px] focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/25 dark:bg-card/80",
        sizeVariant === "sm" ? "h-7 px-2 text-xs" : "h-8",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
