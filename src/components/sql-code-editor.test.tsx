import {
  completionStatus,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { SqlCodeEditor } from "@/components/sql-code-editor";

// jsdom 未实现 Range.getClientRects，补齐最小桩避免 CodeMirror 异步 rAF 测量抛异常
beforeAll(() => {
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = (() => ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    })) as unknown as Range["getClientRects"];
  }
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
});

function dispatchModKey(target: HTMLElement, key: string) {
  const isMac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
  fireEvent.keyDown(target, {
    key,
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true,
  });
}

describe("SqlCodeEditor keymap precedence", () => {
  it("光标在 SQL 内时 Mod-i 与 Mod-Enter 优先触发回调而不被 basicSetup 吞掉", () => {
    const onChange = vi.fn();
    const onRun = vi.fn();
    const onOpenAiAssist = vi.fn();

    const { container } = render(
      <SqlCodeEditor
        value="SELECT * FROM users"
        onChange={onChange}
        onRun={onRun}
        onOpenAiAssist={onOpenAiAssist}
        disabled={false}
        queryErrorMsg={null}
        driver="mysql"
        namespaces={["app"]}
        selectedNamespace="app"
        tables={[{ name: "users", tableType: "BASE TABLE", rows: 10, comment: null }]}
        columnsByTable={{}}
      />,
    );

    const cmContent = container.querySelector(".cm-content") as HTMLElement | null;
    expect(cmContent).not.toBeNull();

    const view = EditorView.findFromDOM(cmContent!);
    expect(view).not.toBeNull();

    // 将光标置于 "SELECT * FROM users" 内部（"users" 词中）
    view!.dispatch({ selection: { anchor: 16 } });
    cmContent!.focus();

    dispatchModKey(cmContent!, "i");
    expect(onOpenAiAssist).toHaveBeenCalledTimes(1);
    expect(view!.state.selection.main.from).toBe(16);
    expect(view!.state.selection.main.to).toBe(16);

    dispatchModKey(cmContent!, "Enter");
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(view!.state.doc.toString()).toBe("SELECT * FROM users");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("未传 onOpenAiAssist 时 Mod-i 不会误报错", () => {
    const onRun = vi.fn();
    const { container } = render(
      <SqlCodeEditor
        value="SELECT * FROM users"
        onChange={vi.fn()}
        onRun={onRun}
        disabled={false}
        queryErrorMsg={null}
        driver="postgresql"
        namespaces={["public"]}
        selectedNamespace="public"
        tables={[]}
        columnsByTable={{}}
      />,
    );

    const cmContent = container.querySelector(".cm-content") as HTMLElement;
    cmContent.focus();
    expect(() => dispatchModKey(cmContent, "i")).not.toThrow();

    dispatchModKey(cmContent, "Enter");
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("无边框铺满模式正常挂载并保持 Mod-Enter 执行快捷键", () => {
    const onRun = vi.fn();
    const { container } = render(
      <SqlCodeEditor
        borderless
        value="SELECT 1"
        onChange={vi.fn()}
        onRun={onRun}
        disabled={false}
        queryErrorMsg={null}
        driver="sqlite"
        namespaces={["main"]}
        selectedNamespace="main"
        tables={[]}
        columnsByTable={{}}
      />,
    );

    const cmContent = container.querySelector(".cm-content") as HTMLElement;
    expect(cmContent).not.toBeNull();
    cmContent.focus();
    dispatchModKey(cmContent, "Enter");
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("自动补全展开或刚输入待激活时按 Tab 均可立即补全且阻止焦点移出，无补全时支持 Tab/Shift-Tab 缩进", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <SqlCodeEditor
        value="SELECT * FROM follow_re"
        onChange={onChange}
        onRun={vi.fn()}
        disabled={false}
        queryErrorMsg={null}
        driver="mysql"
        namespaces={["app"]}
        selectedNamespace="app"
        tables={[
          { name: "follow_record", tableType: "BASE TABLE", rows: 10, comment: null },
          { name: "follow_record_2023", tableType: "BASE TABLE", rows: 10, comment: null },
        ]}
        columnsByTable={{}}
      />,
    );

    const cmContent = container.querySelector(".cm-content") as HTMLElement;
    const view = EditorView.findFromDOM(cmContent)!;

    view.dispatch({ selection: { anchor: "SELECT * FROM follow_re".length } });
    cmContent.focus();

    // 1) 展开自动补全后无需等待 75ms，按 Tab 立即采纳高亮表名 follow_record 且阻止默认焦点转移
    startCompletion(view);
    await waitFor(() => expect(completionStatus(view.state)).toBe("active"));

    const tabActiveEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(tabActiveEvent);
    expect(tabActiveEvent.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("SELECT * FROM follow_record");
    expect(onChange).toHaveBeenLastCalledWith("SELECT * FROM follow_record");

    // 2) 模拟快速输入处于 pending 防抖态时 0ms 立刻按 Tab：不丢焦点且补全激活后自动落为 follow_record
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "SELECT * FROM follow_r" },
      selection: { anchor: "SELECT * FROM follow_r".length },
    });
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "e" },
      selection: { anchor: view.state.doc.length + 1 },
      userEvent: "input.type",
    });
    expect(completionStatus(view.state)).toBe("pending");

    const tabPendingEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(tabPendingEvent);
    expect(tabPendingEvent.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(view.state.doc.toString()).toBe("SELECT * FROM follow_record"),
    );

    // 3) 无补全浮层时按 Tab / Shift-Tab 执行 2 空格缩进与反缩进，绝不移出焦点
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "SELECT 1" },
      selection: { anchor: 0 },
    });
    expect(completionStatus(view.state)).toBeNull();

    const tabIndentEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(tabIndentEvent);
    expect(tabIndentEvent.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("  SELECT 1");

    const shiftTabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(shiftTabEvent);
    expect(shiftTabEvent.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("SELECT 1");
  });
});
