"use client";

import { Eye, EyeOff } from "lucide-react";

/** 统一图标属性接口，保持历史调用兼容。 */
export interface IconProps {
  className?: string;
}

/** 眼睛图标（显示明文密码），底层统一由 Lucide 渲染。 */
export function EyeIcon({ className }: IconProps) {
  return <Eye className={className} strokeWidth={1.75} aria-hidden="true" />;
}

/** 眼睛带斜杠图标（隐藏密码），底层统一由 Lucide 渲染。 */
export function EyeOffIcon({ className }: IconProps) {
  return <EyeOff className={className} strokeWidth={1.75} aria-hidden="true" />;
}
