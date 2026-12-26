"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { cn } from "@/lib/utils";

/** 静态语义徽章变体（不带交互悬停底色，避免误导为可点击按钮）。 */
const badgeVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1 rounded-full border border-transparent font-medium whitespace-nowrap select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        muted: "bg-muted text-muted-foreground",
        outline: "border-border bg-transparent text-foreground",
        destructive: "bg-destructive text-destructive-foreground",
        success: "bg-success-subtle text-success-foreground",
        warning: "bg-warning-subtle text-warning-foreground",
        danger: "bg-danger-subtle text-danger-foreground",
        info: "bg-info-subtle text-info-foreground",
      },
      size: {
        xs: "h-4 px-1.5 text-[10px] leading-none",
        sm: "h-5 px-2 text-[11px] leading-none",
        default: "h-5.5 px-2.5 text-xs leading-none",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "sm",
    },
  },
);

/** Apple HIG 风格状态徽章原语，用于环境、只读、事务、主键等不可点击语义标识。 */
function Badge({
  className,
  variant = "secondary",
  size = "sm",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "span";

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-size={size}
      className={cn(badgeVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
