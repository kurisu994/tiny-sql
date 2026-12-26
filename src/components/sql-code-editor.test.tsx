import { EditorView } from "@codemirror/view";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SqlCodeEditor } from "@/components/sql-code-editor";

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
});
