import { describe, expect, it } from "vitest";

import {
  looksLikeConnectionUri,
  parseConnectionUri,
} from "@/lib/connection-uri";

describe("parseConnectionUri", () => {
  it("解析标准 MySQL 连接串（含 URL 解码账密、默认端口与 ssl-mode）", () => {
    const res = parseConnectionUri(
      "mysql://admin%40corp:p%40ss%3Aword%231@db.internal/billing?ssl-mode=VERIFY_IDENTITY",
    );
    expect(res).toEqual({
      ok: true,
      value: {
        driver: "mysql",
        host: "db.internal",
        port: 3306,
        user: "admin@corp",
        password: "p@ss:word#1",
        database: "billing",
        sslMode: "verify_identity",
        suggestedName: "db.internal/billing",
      },
    });
  });

  it("解析 PostgreSQL / postgres:// 含 IPv6 主机、显式端口与 sslmode", () => {
    const res = parseConnectionUri(
      "postgresql://pg_user:secret@[::1]:5433/analytics?sslmode=verify-ca",
    );
    expect(res).toEqual({
      ok: true,
      value: {
        driver: "postgresql",
        host: "::1",
        port: 5433,
        user: "pg_user",
        password: "secret",
        database: "analytics",
        sslMode: "verify_ca",
        suggestedName: "::1/analytics",
      },
    });

    const shortScheme = parseConnectionUri("postgres://alice@10.0.0.8/app?sslmode=require");
    expect(shortScheme.ok).toBe(true);
    if (shortScheme.ok) {
      expect(shortScheme.value.driver).toBe("postgresql");
      expect(shortScheme.value.port).toBe(5432);
      expect(shortScheme.value.password).toBe("");
      expect(shortScheme.value.sslMode).toBe("required");
    }
  });

  it("保留显式 80 端口，不被 http 默认端口吞并", () => {
    const res = parseConnectionUri("mysql://root:pw@proxy.local:80/demo");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.port).toBe(80);
    }
  });

  it("解析 JDBC MySQL 与 JDBC PostgreSQL 连接串", () => {
    const jdbcMysql = parseConnectionUri(
      "jdbc:mysql://readonly:pass@127.0.0.1:3307/orders?useSSL=true",
    );
    expect(jdbcMysql).toEqual({
      ok: true,
      value: {
        driver: "mysql",
        host: "127.0.0.1",
        port: 3307,
        user: "readonly",
        password: "pass",
        database: "orders",
        sslMode: "required",
        suggestedName: "127.0.0.1/orders",
      },
    });

    const jdbcPg = parseConnectionUri(
      "jdbc:postgresql://pg.local/core?sslmode=disable",
    );
    expect(jdbcPg).toEqual({
      ok: true,
      value: {
        driver: "postgresql",
        host: "pg.local",
        port: 5432,
        user: "",
        password: "",
        database: "core",
        sslMode: "disabled",
        suggestedName: "pg.local/core",
      },
    });
  });

  it("解析 SQLite 绝对路径、相对路径、空格编码与 Windows 盘符路径", () => {
    expect(parseConnectionUri("sqlite:///var/data/my%20app.db")).toEqual({
      ok: true,
      value: {
        driver: "sqlite",
        host: "",
        port: 0,
        user: "",
        password: "",
        database: "/var/data/my app.db",
        suggestedName: "my app.db",
      },
    });

    const rel = parseConnectionUri("sqlite://./local.sqlite3");
    expect(rel.ok).toBe(true);
    if (rel.ok) {
      expect(rel.value.database).toBe("./local.sqlite3");
      expect(rel.value.suggestedName).toBe("local.sqlite3");
    }

    const win = parseConnectionUri("sqlite:///C:/data/app.db");
    expect(win.ok).toBe(true);
    if (win.ok) {
      expect(win.value.database).toBe("C:/data/app.db");
    }
  });

  it("非法连接串返回结构化错误而不抛异常", () => {
    expect(parseConnectionUri("").ok).toBe(false);
    expect(parseConnectionUri("not-a-uri").ok).toBe(false);
    expect(parseConnectionUri("redis://127.0.0.1:6379").ok).toBe(false);
    expect(parseConnectionUri("mysql://127.0.0.1:99999/app").ok).toBe(false);
    expect(parseConnectionUri("mysql://127.0.0.1:abc/app").ok).toBe(false);
    expect(parseConnectionUri("mysql://bad%ZZ@127.0.0.1/app").ok).toBe(false);
    expect(parseConnectionUri("sqlite://").ok).toBe(false);
  });

  it("looksLikeConnectionUri 准确识别受支持协议前缀", () => {
    expect(looksLikeConnectionUri("mysql://127.0.0.1/db")).toBe(true);
    expect(looksLikeConnectionUri("jdbc:postgresql://host/db")).toBe(true);
    expect(looksLikeConnectionUri("sqlite:///tmp/a.db")).toBe(true);
    expect(looksLikeConnectionUri("https://example.com")).toBe(false);
    expect(looksLikeConnectionUri("核心账务主库")).toBe(false);
  });
});
