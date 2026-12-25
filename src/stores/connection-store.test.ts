import { beforeEach, describe, expect, it, vi } from "vitest";

// mock 掉 tauri IPC，纯前端测 store 逻辑
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";

import type { StoredConnection } from "@/lib/tauri-api";
import { useConnectionStore } from "@/stores/connection-store";

const mockInvoke = vi.mocked(invoke);
const defaultSsl = {
  mode: "disabled" as const,
  caPath: "",
  clientCertPath: "",
  clientKeyPath: "",
};
const defaultAdvanced = {
  keepAliveEnabled: true,
  keepAliveIntervalSeconds: 60,
  keepAliveFailureThreshold: 3,
  connectTimeoutEnabled: true,
  connectTimeoutSeconds: 30,
  readTimeoutEnabled: false,
  readTimeoutSeconds: 30,
  writeTimeoutEnabled: true,
  writeTimeoutSeconds: 30,
  compressionEnabled: false,
  autoConnect: false,
};

const sampleConn: StoredConnection = {
  id: "1",
  name: "a",
  driver: "mysql",
  host: "h",
  port: 3306,
  user: "u",
  password: "",
  database: "",
  ssh: { enabled: false, hops: [] },
  ssl: defaultSsl,
  advanced: defaultAdvanced,
};

beforeEach(() => {
  mockInvoke.mockReset();
  useConnectionStore.setState({
    connections: [],
    loading: false,
    initialized: false,
    error: null,
  });
});

describe("connection-store", () => {
  it("load 拉取列表并清空 loading 且标记 initialized", async () => {
    expect(useConnectionStore.getState().initialized).toBe(false);
    mockInvoke.mockResolvedValueOnce([sampleConn]);
    await useConnectionStore.getState().load();
    expect(mockInvoke).toHaveBeenCalledWith("connection_list");
    expect(useConnectionStore.getState().connections).toHaveLength(1);
    expect(useConnectionStore.getState().loading).toBe(false);
    expect(useConnectionStore.getState().initialized).toBe(true);
  });

  it("load 返回空列表时也会把 initialized 置为 true", async () => {
    mockInvoke.mockResolvedValueOnce([]);
    await useConnectionStore.getState().load();
    expect(useConnectionStore.getState().connections).toEqual([]);
    expect(useConnectionStore.getState().initialized).toBe(true);
  });

  it("load 出错时把 i18n key 翻译进 error 并标记 initialized", async () => {
    mockInvoke.mockRejectedValueOnce("error.driver.connect_failed");
    await useConnectionStore.getState().load();
    expect(useConnectionStore.getState().error).toBe("数据库连接失败");
    expect(useConnectionStore.getState().initialized).toBe(true);
  });

  it("create 后重新拉取列表", async () => {
    mockInvoke.mockResolvedValueOnce(sampleConn).mockResolvedValueOnce([sampleConn]);
    await useConnectionStore.getState().create({
      name: "a",
      driver: "mysql",
      host: "h",
      port: 3306,
      user: "u",
      password: "",
      database: "",
      ssh: { enabled: false, hops: [] },
      ssl: defaultSsl,
      advanced: defaultAdvanced,
    });
    expect(mockInvoke).toHaveBeenCalledWith("connection_create", {
      input: expect.objectContaining({ name: "a" }),
    });
    expect(mockInvoke).toHaveBeenCalledWith("connection_list");
  });

  it("reorder 先本地落位再写后端", async () => {
    const b = { ...sampleConn, id: "2", name: "b" };
    useConnectionStore.setState({ connections: [sampleConn, b] });
    mockInvoke.mockResolvedValueOnce(undefined);

    await useConnectionStore.getState().reorder(["2", "1"]);

    expect(mockInvoke).toHaveBeenCalledWith("connection_reorder", { ids: ["2", "1"] });
    expect(useConnectionStore.getState().connections.map((c) => c.id)).toEqual(["2", "1"]);
  });

  it("reorder 失败时回滚顺序并报错", async () => {
    const b = { ...sampleConn, id: "2", name: "b" };
    useConnectionStore.setState({ connections: [sampleConn, b] });
    mockInvoke.mockRejectedValueOnce("error.security.locked");

    await useConnectionStore.getState().reorder(["2", "1"]);

    expect(useConnectionStore.getState().connections.map((c) => c.id)).toEqual(["1", "2"]);
    expect(useConnectionStore.getState().error).toBeTruthy();
  });

  it("reorder 的 ids 与当前列表对不上时改为重新拉取", async () => {
    useConnectionStore.setState({ connections: [sampleConn] });
    mockInvoke.mockResolvedValueOnce([sampleConn]);

    await useConnectionStore.getState().reorder(["ghost"]);

    expect(mockInvoke).toHaveBeenCalledWith("connection_list");
    expect(mockInvoke).not.toHaveBeenCalledWith("connection_reorder", expect.anything());
  });

  it("remove 调 connection_delete 后重新拉取", async () => {
    mockInvoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce([]);
    await useConnectionStore.getState().remove("1");
    expect(mockInvoke).toHaveBeenCalledWith("connection_delete", { id: "1" });
    expect(mockInvoke).toHaveBeenCalledWith("connection_list");
  });
});
