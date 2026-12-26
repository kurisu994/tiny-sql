import type { Metadata } from "next";

import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/appearance";

import "./globals.css";

export const metadata: Metadata = {
  title: "tiny-sql",
  description: "多级跳板机友好的 MySQL / PostgreSQL / SQLite 桌面客户端",
};

/**
 * 启动期同步主题与界面密度（data-density），避免 hydrate 前闪烁。
 * 复用 appearance 的主题脚本并附加密度读取，不依赖 zustand。
 */
const APP_BOOTSTRAP_SCRIPT = `${THEME_BOOTSTRAP_SCRIPT}(function(){try{var raw=localStorage.getItem("tiny-sql:settings");var d=raw?JSON.parse(raw).density:"compact";document.documentElement.dataset.density=d==="standard"?"standard":"compact";}catch(e){document.documentElement.dataset.density="compact";}})();`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-density="compact" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: APP_BOOTSTRAP_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
