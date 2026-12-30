"use client";

import {
  acceptCompletion,
  autocompletion,
  completionStatus,
} from "@codemirror/autocomplete";
import { sql } from "@codemirror/lang-sql";
import { forceLinting, linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useMemo, useRef } from "react";

/** 编辑器核心扩展配置代次：调整 keymap / autocompletion 等核心扩展时递增，触发 dev HMR 原地重建 EditorView */
const EDITOR_SETUP_VERSION = 2;

/** 单光标插入 2 空格，跨行选区对选中行统一右缩进 2 空格（避免按 Tab 焦点飞出编辑器） */
function indentSqlWithTab(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const changes = view.state.changeByRange((range) => {
    const startLine = view.state.doc.lineAt(range.from);
    const endLine = view.state.doc.lineAt(range.to);
    if (range.empty || startLine.number === endLine.number) {
      return {
        changes: { from: range.from, to: range.to, insert: "  " },
        range: EditorSelection.cursor(range.from + 2),
      };
    }
    const lineChanges: ChangeSpec[] = [];
    for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
      const line = view.state.doc.line(ln);
      lineChanges.push({ from: line.from, insert: "  " });
    }
    const lineCount = endLine.number - startLine.number + 1;
    return {
      changes: lineChanges,
      range: EditorSelection.range(range.from + 2, range.to + lineCount * 2),
    };
  });
  view.dispatch(changes, { scrollIntoView: true, userEvent: "input.indent" });
  return true;
}

/** Shift-Tab 对当前行或选中行左反缩进（移除行首最多 2 个空格或 1 个制表符） */
function outdentSqlWithShiftTab(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const changes = view.state.changeByRange((range) => {
    const startLine = view.state.doc.lineAt(range.from);
    const endLine = view.state.doc.lineAt(range.to);
    const lineChanges: ChangeSpec[] = [];
    let removedBeforeFrom = 0;
    let totalRemoved = 0;
    for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
      const line = view.state.doc.line(ln);
      let removeLen = 0;
      if (line.text.startsWith("  ")) removeLen = 2;
      else if (line.text.startsWith("\t") || line.text.startsWith(" ")) removeLen = 1;
      if (removeLen > 0) {
        lineChanges.push({ from: line.from, to: line.from + removeLen });
        if (ln === startLine.number) {
          removedBeforeFrom = Math.min(removeLen, range.from - line.from);
        }
        totalRemoved += removeLen;
      }
    }
    if (lineChanges.length === 0) {
      return { range };
    }
    return {
      changes: lineChanges,
      range: EditorSelection.range(
        Math.max(startLine.from, range.from - removedBeforeFrom),
        Math.max(startLine.from, range.to - totalRemoved),
      ),
    };
  });
  view.dispatch(changes, { scrollIntoView: true, userEvent: "delete.dedent" });
  return true;
}

import {
  analyzeSqlEditorText,
  extractSqlErrorLine,
  type SqlDiagnostic,
} from "@/lib/sql-editor";
import {
  buildSqlConfig,
  joinCompletionSource,
  type SqlCompletionMetadata,
} from "@/lib/sql-completion";
import { driverLabel } from "@/lib/tauri-api";
import type { ColumnMeta, DriverKind, TableMeta } from "@/lib/tauri-api";
import { cn } from "@/lib/utils";

export interface SqlCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  /** 光标或选区变化，供「执行当前语句」读取，不触发父组件重渲染 */
  onSelectionChange?: (selection: { cursor: number; from: number; to: number }) => void;
  /** 聚焦编辑器按 ⌘I / Ctrl+I 唤起 AI 副驾驶（未启用 AI 时不传入） */
  onOpenAiAssist?: () => void;
  disabled: boolean;
  queryErrorMsg: string | null;
  driver: DriverKind;
  namespaces: string[];
  selectedNamespace: string | null;
  tables: TableMeta[];
  columnsByTable: Record<string, ColumnMeta[]>;
  /** 无外框铺满模式：用于工作台 Edge-to-Edge 排布，避免盒中盒边框嵌套 */
  borderless?: boolean;
  className?: string;
}

/**
 * Apple HIG 风格 CodeMirror 6 主题：
 * - 全部颜色均通过 globals.css `.tiny-sql-editor` 与 `.dark .tiny-sql-editor` 变量驱动；
 * - 同步美化自动补全浮层、搜索替换面板与 Lint 诊断标记，层级低于全局 Radix 弹窗。
 */
const appleEditorTheme = EditorView.theme({
  "&": {
    height: "var(--tiny-sql-editor-height, 240px)",
    border: "1px solid var(--tiny-sql-editor-border)",
    borderRadius: "8px",
    backgroundColor: "var(--tiny-sql-editor-bg)",
    color: "var(--tiny-sql-editor-fg)",
    fontSize: "var(--tiny-sql-editor-font-size, 12px)",
    transition: "border-color 120ms ease",
  },
  "&.cm-focused": {
    borderColor: "var(--tiny-sql-editor-focus)",
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "10px 0",
    caretColor: "var(--tiny-sql-editor-caret)",
  },
  ".cm-line": {
    padding: "0 14px",
  },
  ".cm-gutters": {
    borderRight: "1px solid var(--tiny-sql-editor-gutter-border)",
    backgroundColor: "var(--tiny-sql-editor-gutter-bg)",
    color: "var(--tiny-sql-editor-gutter-fg)",
    fontVariantNumeric: "tabular-nums",
    paddingLeft: "4px",
    paddingRight: "2px",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 8px 0 6px",
    minWidth: "28px",
    fontSize: "11px",
  },
  ".cm-foldGutter .cm-gutterElement": {
    padding: "0 3px",
    opacity: "0.6",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--tiny-sql-editor-active-line)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--tiny-sql-editor-active-line)",
    color: "var(--tiny-sql-editor-fg)",
    fontWeight: "500",
  },
  ".cm-selectionBackground": {
    backgroundColor: "var(--tiny-sql-editor-selection)",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--tiny-sql-editor-selection)",
  },
  ".cm-matchingBracket": {
    backgroundColor: "var(--primary-subtle)",
    borderRadius: "3px",
    outline: "1px solid color-mix(in srgb, var(--primary-accent) 35%, transparent)",
  },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    borderRadius: "10px",
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    boxShadow: "0 12px 32px rgba(0, 0, 0, 0.14)",
    zIndex: "40",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete": {
    padding: "4px",
  },
  ".cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    maxHeight: "220px",
  },
  ".cm-tooltip-autocomplete > ul > li": {
    padding: "4px 8px",
    borderRadius: "6px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  ".cm-tooltip-autocomplete ul li[aria-selected]": {
    backgroundColor: "var(--tiny-sql-editor-selection)",
    color: "var(--tiny-sql-editor-fg)",
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    fontSize: "11px",
    fontStyle: "normal",
    color: "var(--muted-foreground)",
  },
  ".cm-completionMatchedText": {
    textDecoration: "none",
    fontWeight: "600",
    color: "var(--primary-accent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--sidebar)",
    color: "var(--foreground)",
    borderColor: "var(--border)",
    zIndex: "30",
  },
  ".cm-panel.cm-search": {
    padding: "6px 10px",
    fontSize: "12px",
    fontFamily: "var(--font-sans)",
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "6px",
  },
  ".cm-panel.cm-search input.cm-textfield": {
    borderRadius: "6px",
    border: "1px solid var(--input)",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    padding: "2px 8px",
    height: "24px",
    fontSize: "12px",
    outline: "none",
  },
  ".cm-panel.cm-search input.cm-textfield:focus": {
    borderColor: "var(--tiny-sql-editor-focus)",
  },
  ".cm-panel.cm-search button.cm-button": {
    borderRadius: "6px",
    border: "1px solid var(--border)",
    backgroundImage: "none",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    padding: "2px 8px",
    height: "24px",
    fontSize: "11px",
    cursor: "pointer",
  },
  ".cm-panel.cm-search button.cm-button:hover": {
    backgroundColor: "var(--accent)",
  },
  ".cm-diagnostic-error": {
    borderLeft: "3px solid var(--danger)",
    backgroundColor: "var(--danger-subtle)",
    padding: "4px 8px",
    fontSize: "12px",
  },
  ".cm-lintRange-error": {
    backgroundImage:
      "linear-gradient(45deg, transparent 65%, var(--danger) 80%, transparent 90%)",
    backgroundPosition: "left bottom",
    backgroundRepeat: "repeat-x",
    backgroundSize: "6px 3px",
  },
});

const borderlessTheme = EditorView.theme({
  "&": {
    border: "none",
    borderRadius: "0",
  },
  "&.cm-focused": {
    borderColor: "transparent",
    outline: "none",
  },
});

/** CodeMirror 6 SQL 编辑器：按三种 driver 选择方言，提供 schema-aware 补全和错误 gutter。 */
export function SqlCodeEditor({
  value,
  onChange,
  onRun,
  onSelectionChange,
  onOpenAiAssist,
  disabled,
  queryErrorMsg,
  driver,
  namespaces,
  selectedNamespace,
  tables,
  columnsByTable,
  borderless = false,
  className,
}: SqlCodeEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  const onSelectionRef = useRef(onSelectionChange);
  const onOpenAiAssistRef = useRef(onOpenAiAssist);
  /** 快速输入后在补全防抖（25ms）尚未落定前按 Tab，暂存 200ms 待采纳窗口，补全激活瞬间自动采纳 */
  const pendingTabAcceptUntilRef = useRef(0);

  // 每实例独立 Compartment，避免同页存在多个编辑器实例时互相覆盖配置
  const editableCompartmentRef = useRef(new Compartment());
  const languageCompartmentRef = useRef(new Compartment());
  const lintCompartmentRef = useRef(new Compartment());
  const frameCompartmentRef = useRef(new Compartment());

  const completionMetadata = useMemo<SqlCompletionMetadata>(
    () => ({
      driver,
      namespaces,
      selectedNamespace,
      tables,
      columnsByTable,
    }),
    [columnsByTable, driver, namespaces, selectedNamespace, tables],
  );

  onChangeRef.current = onChange;
  onRunRef.current = onRun;
  onSelectionRef.current = onSelectionChange;
  onOpenAiAssistRef.current = onOpenAiAssist;

  function publishSelection(state: EditorState) {
    const selection = state.selection.main;
    onSelectionRef.current?.({
      cursor: selection.head,
      from: selection.from,
      to: selection.to,
    });
  }

  useEffect(() => {
    if (!containerRef.current || viewRef.current) return;

    const editableCompartment = editableCompartmentRef.current;
    const languageCompartment = languageCompartmentRef.current;
    const lintCompartment = lintCompartmentRef.current;
    const frameCompartment = frameCompartmentRef.current;

    const view = new EditorView({
      parent: containerRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          // 本地内存元数据补全无需 100ms 防抖与 75ms 交互锁，避免刚敲完字立刻按 Tab 被忽略
          autocompletion({
            activateOnTypingDelay: 25,
            interactionDelay: 0,
          }),
          appleEditorTheme,
          frameCompartment.of(borderless ? borderlessTheme : []),
          lintGutter(),
          Prec.highest(
            keymap.of([
              {
                key: "Tab",
                run: (editorView) => {
                  if (acceptCompletion(editorView)) {
                    pendingTabAcceptUntilRef.current = 0;
                    return true;
                  }
                  // 补全查询正处于 pending 防抖态：立即吃掉 Tab 防焦点跳出，待激活瞬间自动采纳
                  if (completionStatus(editorView.state) === "pending") {
                    pendingTabAcceptUntilRef.current = Date.now() + 200;
                    return true;
                  }
                  return indentSqlWithTab(editorView);
                },
              },
              {
                key: "Shift-Tab",
                run: outdentSqlWithShiftTab,
              },
              {
                key: "Mod-Enter",
                run: () => {
                  onRunRef.current();
                  return true;
                },
              },
              {
                key: "Mod-i",
                run: () => {
                  if (!onOpenAiAssistRef.current) return false;
                  onOpenAiAssistRef.current();
                  return true;
                },
              },
            ]),
          ),
          editableCompartment.of(editableExtensions(disabled)),
          languageCompartment.of(sqlExtension(completionMetadata)),
          lintCompartment.of(sqlLintExtension(queryErrorMsg, driver)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              // 用户继续打字或编辑文档时取消旧的待采纳 Tab 标记
              if (pendingTabAcceptUntilRef.current > 0) {
                pendingTabAcceptUntilRef.current = 0;
              }
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              publishSelection(update.state);
            }
            if (
              pendingTabAcceptUntilRef.current > 0 &&
              completionStatus(update.state) === "active"
            ) {
              const stillFresh = Date.now() <= pendingTabAcceptUntilRef.current;
              pendingTabAcceptUntilRef.current = 0;
              if (stillFresh) {
                queueMicrotask(() => {
                  if (viewRef.current === update.view) {
                    acceptCompletion(update.view);
                  }
                });
              }
            }
          }),
        ],
      }),
    });

    viewRef.current = view;
    publishSelection(view.state);
    return () => {
      pendingTabAcceptUntilRef.current = 0;
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [EDITOR_SETUP_VERSION]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartmentRef.current.reconfigure(
        editableExtensions(disabled),
      ),
    });
  }, [disabled]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: frameCompartmentRef.current.reconfigure(
        borderless ? borderlessTheme : [],
      ),
    });
  }, [borderless]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: languageCompartmentRef.current.reconfigure(
        sqlExtension(completionMetadata),
      ),
    });
  }, [completionMetadata]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: lintCompartmentRef.current.reconfigure(
        sqlLintExtension(queryErrorMsg, driver),
      ),
    });
    forceLinting(view);
  }, [driver, queryErrorMsg]);

  return (
    <div
      className={cn(
        "tiny-sql-editor",
        disabled && "tiny-sql-editor-disabled",
        className,
      )}
      ref={containerRef}
    />
  );
}

function editableExtensions(disabled: boolean): Extension {
  return [
    EditorState.readOnly.of(disabled),
    EditorView.editable.of(!disabled),
  ];
}

function sqlExtension(metadata: SqlCompletionMetadata): Extension {
  const config = buildSqlConfig(metadata);
  const dialect = config.dialect;
  return [
    sql(config),
    ...(dialect
      ? [
          dialect.language.data.of({
            autocomplete: joinCompletionSource(metadata),
          }),
        ]
      : []),
  ];
}

function sqlLintExtension(
  queryErrorMsg: string | null,
  driver: DriverKind,
): Extension {
  return linter((view) => {
    const diagnostics = analyzeSqlEditorText(view.state.doc.toString())
      .diagnostics.map((diagnostic) => toCodeMirrorDiagnostic(view, diagnostic));
    const serverLine = extractSqlErrorLine(queryErrorMsg);
    if (serverLine) {
      diagnostics.push(
        serverErrorDiagnostic(view, serverLine, queryErrorMsg ?? "", driver),
      );
    }
    return diagnostics;
  });
}

function toCodeMirrorDiagnostic(
  view: EditorView,
  diagnostic: SqlDiagnostic,
): Diagnostic {
  const from = posFromLineColumn(view, diagnostic.line, diagnostic.column);
  const to = Math.min(view.state.doc.length, from + Math.max(1, diagnostic.length));
  return {
    from,
    to,
    severity: "error",
    message: diagnostic.message,
    source: "tiny-sql",
  };
}

function serverErrorDiagnostic(
  view: EditorView,
  lineNumber: number,
  message: string,
  driver: DriverKind,
): Diagnostic {
  const line = view.state.doc.line(Math.min(lineNumber, view.state.doc.lines));
  const to = Math.min(
    view.state.doc.length,
    Math.max(line.to, line.from + 1),
  );
  return {
    from: line.from,
    to,
    severity: "error",
    message,
    source: driverLabel(driver),
  };
}

function posFromLineColumn(view: EditorView, lineNumber: number, column: number) {
  const line = view.state.doc.line(Math.min(lineNumber, view.state.doc.lines));
  return Math.min(line.to, line.from + Math.max(0, column - 1));
}
