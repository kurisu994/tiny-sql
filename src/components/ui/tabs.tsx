"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

/** 标签栏视觉形态：Apple Segmented Control（默认）或底线式 Underline。 */
export type TabsVariant = "segmented" | "underline";

function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      className={cn("flex flex-col gap-3", className)}
      {...props}
    />
  );
}

/** 标签容器：默认 Apple Segmented Control，可切 variant="underline"。 */
function TabsList({
  className,
  variant = "segmented",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  variant?: TabsVariant;
}) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        "group/tabs-list inline-flex w-fit items-center text-muted-foreground",
        variant === "segmented" &&
          "h-8 rounded-lg bg-muted/90 p-0.5 ring-1 ring-border/70",
        variant === "underline" &&
          "h-9 gap-1 rounded-none border-b border-border bg-transparent p-0",
        className,
      )}
      {...props}
    />
  );
}

/** 标签触发器：自动跟随父级 TabsList 的 segmented / underline 形态。 */
function TabsTrigger({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      onClick={(e) => {
        // macOS WKWebView 点击按钮不会自动转移 DOM 焦点，显式聚焦避免旧标签残留 focus-visible 环
        e.currentTarget.focus();
        onClick?.(e);
      }}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        "group-data-[variant=segmented]/tabs-list:h-7 group-data-[variant=segmented]/tabs-list:min-w-14 group-data-[variant=segmented]/tabs-list:rounded-md group-data-[variant=segmented]/tabs-list:px-2.5 group-data-[variant=segmented]/tabs-list:data-[state=active]:bg-background group-data-[variant=segmented]/tabs-list:data-[state=active]:text-foreground group-data-[variant=segmented]/tabs-list:data-[state=active]:shadow-xs group-data-[variant=segmented]/tabs-list:data-[state=active]:ring-1 group-data-[variant=segmented]/tabs-list:data-[state=active]:ring-border/80 group-data-[variant=segmented]/tabs-list:data-[state=active]:focus-visible:ring-2 group-data-[variant=segmented]/tabs-list:data-[state=active]:focus-visible:ring-ring/55 group-data-[variant=segmented]/tabs-list:dark:data-[state=active]:bg-card",
        "group-data-[variant=underline]/tabs-list:h-9 group-data-[variant=underline]/tabs-list:rounded-none group-data-[variant=underline]/tabs-list:px-3 group-data-[variant=underline]/tabs-list:text-muted-foreground group-data-[variant=underline]/tabs-list:hover:text-foreground group-data-[variant=underline]/tabs-list:data-[state=active]:text-foreground group-data-[variant=underline]/tabs-list:after:absolute group-data-[variant=underline]/tabs-list:after:right-1.5 group-data-[variant=underline]/tabs-list:after:-bottom-px group-data-[variant=underline]/tabs-list:after:left-1.5 group-data-[variant=underline]/tabs-list:after:h-0.5 group-data-[variant=underline]/tabs-list:after:rounded-full group-data-[variant=underline]/tabs-list:after:bg-transparent group-data-[variant=underline]/tabs-list:data-[state=active]:after:bg-primary",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
