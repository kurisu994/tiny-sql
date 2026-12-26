import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CloneTableDialog } from "@/components/clone-table-dialog";
import { dbApi, type ColumnMeta, type StoredConnection } from "@/lib/tauri-api";

const conn: StoredConnection = {
  id: "c1",
  name: "local-mysql",
  driver: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  password: "",
  database: "demo",
  ssh: { enabled: false, hops: [] },
  ssl: {
    mode: "disabled",
    caPath: "",
    clientCertPath: "",
    clientKeyPath: "",
  },
  advanced: {
    keepAliveEnabled: false,
    keepAliveIntervalSeconds: 30,
    keepAliveFailureThreshold: 3,
    connectTimeoutEnabled: true,
    connectTimeoutSeconds: 10,
    readTimeoutEnabled: false,
    readTimeoutSeconds: 30,
    writeTimeoutEnabled: false,
    writeTimeoutSeconds: 30,
    compressionEnabled: false,
    autoConnect: false,
  },
};

const sampleColumns: ColumnMeta[] = [
  {
    name: "id",
    dataType: "int",
    nullable: false,
    defaultValue: null,
    columnKey: "PRI",
    comment: null,
  },
];

describe("CloneTableDialog 异步 SQL 预览防过期回归", () => {
  it("修改新表名后立即清空旧表 SQL 并禁用提交，直至新表预览返回", async () => {
    let resolveSecondCols: ((value: ColumnMeta[]) => void) | null = null;
    let callCount = 0;

    const listColsSpy = vi
      .spyOn(dbApi, "listColumns")
      .mockImplementation(() => {
        callCount += 1;
        if (callCount === 1) {
          return Promise.resolve(sampleColumns);
        }
        return new Promise<ColumnMeta[]>((resolve) => {
          resolveSecondCols = resolve;
        });
      });
    const listConstraintsSpy = vi
      .spyOn(dbApi, "listConstraints")
      .mockResolvedValue([]);
    const listIndexesSpy = vi
      .spyOn(dbApi, "listIndexes")
      .mockResolvedValue([]);

    try {
      render(
        <CloneTableDialog
          open
          connection={conn}
          database="demo"
          schema={null}
          sourceTable="orders"
          onOpenChange={vi.fn()}
        />,
      );

      // 首次加载 orders_copy 的建表 SQL
      await waitFor(() => {
        expect(
          screen.getByText(/CREATE TABLE.*orders_copy/i),
        ).toBeInTheDocument();
      });

      // 把新表名改成 orders_v2，并同时填好匹配令牌 demo.orders_v2
      const destInput = screen.getByDisplayValue("orders_copy");
      fireEvent.change(destInput, { target: { value: "orders_v2" } });
      const confirmInput = screen.getByPlaceholderText("demo.orders_v2");
      fireEvent.change(confirmInput, { target: { value: "demo.orders_v2" } });

      // 新预览尚在途：绝不能展示旧 orders_copy 的 SQL，提交按钮必须禁用
      expect(screen.queryByText(/CREATE TABLE.*orders_copy/i)).toBeNull();
      expect(
        screen.getByRole("button", { name: "生成预览中…" }),
      ).toBeDisabled();

      // 放行第二次异步响应后，展示 orders_v2 的新鲜 SQL 且提交按钮解锁
      await act(async () => {
        resolveSecondCols?.(sampleColumns);
      });
      await waitFor(() => {
        expect(screen.getByText(/CREATE TABLE.*orders_v2/i)).toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: "预览并创建" }),
        ).not.toBeDisabled();
      });
    } finally {
      listColsSpy.mockRestore();
      listConstraintsSpy.mockRestore();
      listIndexesSpy.mockRestore();
    }
  });
});
