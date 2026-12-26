// MySQL 权限 SQL 生成（FR-262 / P0-05）。标识符白名单，避免拼进注入字符。

const ACCOUNT_USER = /^[A-Za-z0-9_$.-]+$/;
const ACCOUNT_HOST = /^[A-Za-z0-9_$.%-]+$/;
const IDENT = /^[A-Za-z0-9_]+$/;

/** 允许通过可视化面板授予或收回的 MySQL 权限白名单 */
export const MYSQL_PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "ALTER",
  "INDEX",
  "GRANT OPTION",
  "ALL PRIVILEGES",
] as const;

export type MysqlPrivilege = (typeof MYSQL_PRIVILEGES)[number];

const PRIVS = new Set<string>(MYSQL_PRIVILEGES);

/** 建号 UI 预览中用于替代明文密码的脱敏占位符（P0-05） */
export const MASKED_PASSWORD_LITERAL = "••••••••";

/** 校验并格式化 MySQL 账号标识符（'user'@'host'）；含非法字符时返回 null */
export function quoteMysqlAccount(user: string, host: string): string | null {
  if (!ACCOUNT_USER.test(user) || !ACCOUNT_HOST.test(host)) return null;
  return `'${user}'@'${host}'`;
}

/** 校验建号密码字面量是否满足安全拼接条件（非空且不含单引号与反斜杠） */
function isValidCreateUserPassword(password: string): boolean {
  return Boolean(password) && !password.includes("'") && !password.includes("\\");
}

/** 生成用于实际执行的 MySQL 建号 SQL（包含真实密码，严禁直接展示到 UI 预览或日志） */
export function buildCreateUserSql(
  user: string,
  host: string,
  password: string,
): string | null {
  const account = quoteMysqlAccount(user, host);
  if (!account || !isValidCreateUserPassword(password)) {
    return null;
  }
  return `CREATE USER ${account} IDENTIFIED BY '${password}';`;
}

/**
 * 生成用于 UI 与确认弹窗展示的脱敏建号预览 SQL（P0-05）：
 * 复用与 buildCreateUserSql 相同的合法性校验，将密码字面量固定脱敏为 '••••••••'。
 */
export function buildCreateUserPreviewSql(
  user: string,
  host: string,
  password: string,
): string | null {
  const account = quoteMysqlAccount(user, host);
  if (!account || !isValidCreateUserPassword(password)) {
    return null;
  }
  return `CREATE USER ${account} IDENTIFIED BY '${MASKED_PASSWORD_LITERAL}';`;
}

/** 生成删除 MySQL 用户的 DROP USER SQL */
export function buildDropUserSql(user: string, host: string): string | null {
  const account = quoteMysqlAccount(user, host);
  return account ? `DROP USER ${account};` : null;
}

/** 生成授予 MySQL 权限的 GRANT SQL */
export function buildGrantSql(
  user: string,
  host: string,
  privilege: string,
  database: string,
): string | null {
  const account = quoteMysqlAccount(user, host);
  if (!account || !PRIVS.has(privilege)) return null;
  if (database !== "*" && !IDENT.test(database)) return null;
  const scope = database === "*" ? "*.*" : `\`${database}\`.*`;
  return `GRANT ${privilege} ON ${scope} TO ${account};`;
}

/** 生成收回 MySQL 权限的 REVOKE SQL */
export function buildRevokeSql(
  user: string,
  host: string,
  privilege: string,
  database: string,
): string | null {
  const grant = buildGrantSql(user, host, privilege, database);
  return grant ? grant.replace("GRANT ", "REVOKE ").replace(" TO ", " FROM ") : null;
}
