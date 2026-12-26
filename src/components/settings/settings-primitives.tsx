"use client";

import type React from "react";

/** macOS System Settings 风格分组偏好卡片容器 */
export function PreferenceGroup({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      {title && (
        <h3 className="px-1 text-[11px] font-semibold tracking-wide text-muted-foreground">
          {title}
        </h3>
      )}
      <div className="divide-y divide-border/75 rounded-xl border border-border bg-card shadow-2xs">
        {children}
      </div>
    </section>
  );
}

/** 一行偏好设置：左侧标题 + 说明，右侧对齐控件 */
export function SettingRow({
  title,
  description,
  control,
}: {
  title: string;
  description: string;
  control: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-5 px-4 py-3">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-foreground">{title}</div>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
