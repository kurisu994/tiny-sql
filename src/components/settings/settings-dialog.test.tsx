import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

import { invoke } from "@tauri-apps/api/core";
import { ConnectionDialogs } from "@/components/connection-dialogs";
import { SettingsDialog } from "@/components/settings-dialog";
import { ERROR_ZH } from "@/lib/tauri-api";
import { useSessionStore } from "@/stores/session-store";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settings-store";

describe("SettingsDialog & MITM 跳转联动", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation((cmd: string) => {
      if (cmd === "ssh_known_hosts_list") return Promise.resolve([]);
      if (cmd === "ai_get_key_status") return Promise.resolve(false);
      return Promise.resolve(null);
    });
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      requestedSettingsTab: null,
    });
    useSessionStore.setState({
      status: "idle",
      errorMsg: null,
      activeConnection: null,
      hopStatuses: {},
      passphraseFor: null,
    });
  });

  it("通用页可切换界面密度与 SSH 拓扑展示模式并写入 settings-store", () => {
    render(
      <SettingsDialog
        open={true}
        onOpenChange={() => {}}
        onCheckUpdate={() => {}}
        checkingUpdate={false}
        onOpenSecurity={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "标准" }));
    expect(useSettingsStore.getState().density).toBe("standard");
    expect(document.documentElement.dataset.density).toBe("standard");

    fireEvent.change(screen.getByLabelText("SSH 拓扑栏展示模式"), {
      target: { value: "expanded" },
    });
    expect(useSettingsStore.getState().topologyMode).toBe("expanded");
  });

  it("openSettingsTo 请求直达「信任主机」页后自动切换并清空瞬态请求", async () => {
    useSettingsStore.getState().openSettingsTo("trusted-hosts");

    render(
      <SettingsDialog
        open={true}
        onOpenChange={() => {}}
        onCheckUpdate={() => {}}
        checkingUpdate={false}
        onOpenSecurity={() => {}}
      />,
    );

    expect(
      screen.getByRole("tab", { name: "信任主机" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(useSettingsStore.getState().requestedSettingsTab).toBeNull();
    expect(
      await screen.findByText("暂无已记录的 SSH 信任主机指纹。"),
    ).toBeInTheDocument();
  });

  it("MITM 指纹不匹配告警弹窗提供直达信任主机设置的跳转且不含忽略按钮", () => {
    useSessionStore.setState({
      status: "error",
      errorMsg: ERROR_ZH["error.ssh.host_key_mismatch"],
      activeConnection: null,
      hopStatuses: {},
    });

    render(<ConnectionDialogs />);

    expect(
      screen.getByText("SSH 主机指纹不匹配，已拒绝连接"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /忽略/ })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "前往信任主机设置" }),
    );
    expect(useSettingsStore.getState().requestedSettingsTab).toBe(
      "trusted-hosts",
    );
  });
});
