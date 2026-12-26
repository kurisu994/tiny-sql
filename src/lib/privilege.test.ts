import { describe, expect, it } from "vitest";

import {
  buildCreateUserPreviewSql,
  buildCreateUserSql,
  buildDropUserSql,
  buildGrantSql,
  buildRevokeSql,
  MASKED_PASSWORD_LITERAL,
  MYSQL_PRIVILEGES,
} from "@/lib/privilege";

describe("privilege SQL", () => {
  it("生成合法 GRANT / REVOKE / USER", () => {
    expect(buildCreateUserSql("app", "%", "s3cret")).toBe(
      "CREATE USER 'app'@'%' IDENTIFIED BY 's3cret';",
    );
    expect(buildDropUserSql("app", "localhost")).toBe("DROP USER 'app'@'localhost';");
    expect(buildGrantSql("app", "%", "SELECT", "shop")).toBe(
      "GRANT SELECT ON `shop`.* TO 'app'@'%';",
    );
    expect(buildRevokeSql("app", "%", "SELECT", "*")).toBe(
      "REVOKE SELECT ON *.* FROM 'app'@'%';",
    );
  });

  it("buildCreateUserPreviewSql 脱敏隐藏明文密码并保持一致校验", () => {
    const preview = buildCreateUserPreviewSql("app", "127.0.0.1", "Super$ecret123");
    expect(preview).toBe(
      `CREATE USER 'app'@'127.0.0.1' IDENTIFIED BY '${MASKED_PASSWORD_LITERAL}';`,
    );
    expect(preview).not.toContain("Super$ecret123");

    // 与 buildCreateUserSql 保持完全一致的参数拒绝规则
    expect(buildCreateUserPreviewSql("app", "%", "")).toBeNull();
    expect(buildCreateUserPreviewSql("app", "%", "pw'or")).toBeNull();
    expect(buildCreateUserPreviewSql("app", "%", "pw\\slash")).toBeNull();
    expect(buildCreateUserPreviewSql("a';drop", "%", "valid")).toBeNull();
  });

  it("白名单全部 10 项权限均支持 GRANT 与 REVOKE", () => {
    expect(MYSQL_PRIVILEGES).toHaveLength(10);
    for (const priv of MYSQL_PRIVILEGES) {
      expect(buildGrantSql("app", "%", priv, "shop")).toBe(
        `GRANT ${priv} ON \`shop\`.* TO 'app'@'%';`,
      );
      expect(buildRevokeSql("app", "%", priv, "*")).toBe(
        `REVOKE ${priv} ON *.* FROM 'app'@'%';`,
      );
    }
  });

  it("拒绝注入字符", () => {
    expect(buildCreateUserSql("a';drop", "%", "x")).toBeNull();
    expect(buildGrantSql("app", "%", "SELECT; DROP", "shop")).toBeNull();
    expect(buildCreateUserSql("app", "%", "pw'or")).toBeNull();
  });
});
