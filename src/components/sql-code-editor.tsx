"use client";

import { sql } from "@codemirror/lang-sql";
import { forceLinting, linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useMemo, useRef } from "react";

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
          appleEditorTheme,
          frameCompartment.of(borderless ? borderlessTheme : []),
          lintGutter(),
          Prec.high(
            keymap.of([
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
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              publishSelection(update.state);
            }
          }),
        ],
      }),
    });

    viewRef.current = view;
    publishSelection(view.state);
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
