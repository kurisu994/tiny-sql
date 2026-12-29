"use client";

import {
  BracesIcon,
  ChevronDownIcon,
  CopyIcon,
  FileCode2Icon,
  TableIcon,
} from "lucide-react";

import {
  APP_SHORTCUTS,
  formatShortcut,
} from "@/components/shared/shortcut-manager";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** 网格选中行格式化复制类型 */
export type GridCopyFormat = "json" | "markdown" | "insert";

/** CopySelectionMenu 公开属性契约 */
export interface CopySelectionMenuProps {
  /** 当前可复制的目标行数（为 0 时禁用按钮） */
  rowCount: number;
  /** 选中某种格式时的回调 */
  onCopy: (format: GridCopyFormat) => void;
  /** 额外禁用条件 */
  disabled?: boolean;
}

/**
 * 网格顶栏显式「复制为 ▾」下拉菜单：
 * 提供 JSON / Markdown / 方言 INSERT 三种常用格式入口与平台快捷键提示，
 * 让不熟悉右键菜单和快捷键的用户也能一目了然地复制选中行。
 */
export function CopySelectionMenu({
  rowCount,
  onCopy,
  disabled = false,
}: CopySelectionMenuProps) {
  const isDisabled = disabled || rowCount <= 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={isDisabled}
          aria-label="复制选中行"
          title={
            rowCount > 0
              ? `将当前选中的 ${rowCount} 行复制为 JSON / Markdown / INSERT`
              : "先选中行或单元格后可复制"
          }
          className="h-6 gap-1 text-[11px]"
        >
          <CopyIcon className="size-3" strokeWidth={1.75} />
          <span>复制为</span>
          <ChevronDownIcon className="size-3 opacity-70" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuItem onSelect={() => onCopy("json")}>
          <BracesIcon className="size-3.5" strokeWidth={1.75} />
          复制为 JSON
          <DropdownMenuShortcut>
            {formatShortcut(APP_SHORTCUTS.copyAsJson)}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCopy("markdown")}>
          <TableIcon className="size-3.5" strokeWidth={1.75} />
          复制为 Markdown 表格
          <DropdownMenuShortcut>
            {formatShortcut(APP_SHORTCUTS.copyAsMarkdown)}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCopy("insert")}>
          <FileCode2Icon className="size-3.5" strokeWidth={1.75} />
          复制为 INSERT 语句
          <DropdownMenuShortcut>
            {formatShortcut(APP_SHORTCUTS.copyAsInsert)}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
