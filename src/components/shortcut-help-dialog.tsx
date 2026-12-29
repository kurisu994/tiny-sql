"use client";

import { useMemo } from "react";
import {
  CompassIcon,
  FileCode2Icon,
  KeyboardIcon,
  Table2Icon,
  type LucideIcon,
} from "lucide-react";

import {
  APP_SHORTCUTS,
  formatShortcut,
  type ShortcutSpec,
} from "@/components/shared/shortcut-manager";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** ShortcutHelpDialog 公开属性契约 */
export interface ShortcutHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ShortcutRow {
  label: string;
  description?: string;
  /** 支持多个并列按键组合展示 */
  combos: Array<ShortcutSpec | string>;
}

interface ShortcutGroup {
  id: string;
  title: string;
  icon: LucideIcon;
  items: ShortcutRow[];
}

const SELECT_ALL_SPEC: ShortcutSpec = { key: "a", mod: true };
const COPY_CELL_SPEC: ShortcutSpec = { key: "c", mod: true };

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: "global",
    title: "全局与导航",
    icon: CompassIcon,
    items: [
      {
        label: "快速切换与命令面板",
        description: "搜索连接、表、SQL 收藏与全局动作",
        combos: [APP_SHORTCUTS.commandPalette],
      },
      {
        label: "键盘快捷键速查",
        combos: [APP_SHORTCUTS.shortcutHelp],
      },
      {
        label: "打开应用设置",
        combos: [APP_SHORTCUTS.openSettings],
      },
      {
        label: "折叠 / 展开连接侧栏",
        combos: [APP_SHORTCUTS.toggleConnectionSidebar],
      },
      {
        label: "折叠 / 展开对象树侧栏",
        combos: [
          APP_SHORTCUTS.toggleSchemaSidebar,
          APP_SHORTCUTS.toggleSchemaSidebarAlt,
        ],
      },
      {
        label: "关闭弹窗或取消当前操作",
        combos: [APP_SHORTCUTS.escape],
      },
    ],
  },
  {
    id: "query",
    title: "查询与文件",
    icon: FileCode2Icon,
    items: [
      {
        label: "执行当前 SQL",
        combos: [APP_SHORTCUTS.executeQuery],
      },
      {
        label: "新建查询标签页",
        combos: [APP_SHORTCUTS.newTab],
      },
      {
        label: "关闭当前标签页",
        combos: [APP_SHORTCUTS.closeTab],
      },
      {
        label: "打开 SQL 文件",
        combos: [APP_SHORTCUTS.openSql],
      },
      {
        label: "保存 SQL 文件",
        combos: [APP_SHORTCUTS.saveSql],
      },
      {
        label: "另存为 SQL 文件",
        combos: [APP_SHORTCUTS.saveSqlAs],
      },
      {
        label: "唤起 AI SQL 助手",
        combos: [APP_SHORTCUTS.aiAssist],
      },
    ],
  },
  {
    id: "grid",
    title: "数据网格与复制",
    icon: Table2Icon,
    items: [
      {
        label: "全选当前表格行",
        combos: [SELECT_ALL_SPEC],
      },
      {
        label: "复制当前焦点单元格",
        combos: [COPY_CELL_SPEC],
      },
      {
        label: "复制选中行为 JSON",
        combos: [APP_SHORTCUTS.copyAsJson],
      },
      {
        label: "复制选中行为 Markdown 表格",
        combos: [APP_SHORTCUTS.copyAsMarkdown],
      },
      {
        label: "复制选中行为 INSERT 语句",
        combos: [APP_SHORTCUTS.copyAsInsert],
      },
      {
        label: "编辑单元格 / 置为 SQL NULL",
        description: "在编辑模式单元格中使用",
        combos: ["F2 / Enter", "Shift+Enter"],
      },
    ],
  },
];

/**
 * 全局键盘快捷键速查弹窗（`⌘/` / `Ctrl+/`）：
 * 按「全局与导航」「查询与文件」「数据网格与复制」三组动态展示当前平台键位。
 */
export function ShortcutHelpDialog({
  open,
  onOpenChange,
}: ShortcutHelpDialogProps) {
  const renderedGroups = useMemo(
    () =>
      SHORTCUT_GROUPS.map((group) => ({
        ...group,
        items: group.items.map((item) => ({
          ...item,
          badges: item.combos.map((combo) =>
            typeof combo === "string" ? combo : formatShortcut(combo),
          ),
        })),
      })),
    [],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sheet" className="sm:max-w-2xl">
        <DialogHeader className="border-b border-border bg-sidebar/60 px-5 py-4">
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary-subtle text-primary-accent">
              <KeyboardIcon className="size-4" strokeWidth={1.75} />
            </span>
            键盘快捷键速查
          </DialogTitle>
          <DialogDescription>
            已自动适配当前系统修饰键；按{" "}
            <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
              {formatShortcut(APP_SHORTCUTS.escape)}
            </kbd>{" "}
            可随时关闭本窗口。
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-5">
          {renderedGroups.map((group) => {
            const Icon = group.icon;
            return (
              <section key={group.id} className="space-y-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-tight text-foreground">
                  <Icon
                    className="size-3.5 text-primary-accent"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {group.title}
                </h3>
                <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                  {group.items.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">
                          {item.label}
                        </div>
                        {item.description && (
                          <div className="text-[11px] text-muted-foreground">
                            {item.description}
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.badges.map((text, idx) => (
                          <kbd
                            key={`${item.label}-${idx}`}
                            className="inline-flex min-w-6 items-center justify-center rounded-md border border-border bg-muted/85 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground shadow-2xs tabular-nums"
                          >
                            {text}
                          </kbd>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
