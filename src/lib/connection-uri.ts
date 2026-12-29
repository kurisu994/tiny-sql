// 数据库连接串解析纯函数模块：支持 MySQL / PostgreSQL / SQLite 与 JDBC URI。
//
// 所有非法输入均返回结构化错误，不向外抛出异常，可直接绑定至连接表单的粘贴与按钮动作。

import type { DriverKind, SslMode } from "@/lib/tauri-api";

/** 连接串解析成功后的表单字段补丁 */
export interface ParsedConnectionUri {
  /** 识别出的数据库驱动类型 */
  driver: DriverKind;
  /** 目标主机（IPv6 已剥离方括号；SQLite 为空字符串） */
  host: string;
  /** 目标端口（SQLite 为 0；其余默认 3306 / 5432） */
  port: number;
  /** 已 URL 解码的用户名 */
  user: string;
  /** 已 URL 解码的密码 */
  password: string;
  /** 默认数据库名或 SQLite 本地文件路径 */
  database: string;
  /** 若连接串包含 sslmode / ssl-mode / useSSL 参数，则映射为对应 SslMode */
  sslMode?: SslMode;
  /** 可选推荐连接名称（当表单名称为空时可回填） */
  suggestedName?: string;
}

/** 连接串解析结果 */
export type ParseConnectionUriResult =
  | { ok: true; value: ParsedConnectionUri }
  | { ok: false; error: string };

const SUPPORTED_PREFIX_PATTERN =
  /^(?:jdbc:)?(?:mysql|postgres|postgresql|sqlite3?):\/\//i;

/** 快速判断文本是否像受支持的数据库连接串（供粘贴即解析场景防误触发）。 */
export function looksLikeConnectionUri(raw: string): boolean {
  return SUPPORTED_PREFIX_PATTERN.test(raw.trim());
}

/** 将常见连接串 SSL 参数值归一化映射为项目内部 SslMode。 */
function mapSslMode(rawValue: string): SslMode | undefined {
  const normalized = rawValue.trim().toLowerCase().replace(/-/g, "_");
  switch (normalized) {
    case "disable":
    case "disabled":
    case "false":
    case "0":
    case "no":
      return "disabled";
    case "prefer":
    case "preferred":
    case "allow":
      return "preferred";
    case "require":
    case "required":
    case "true":
    case "1":
    case "yes":
      return "required";
    case "verify_ca":
    case "verifyca":
      return "verify_ca";
    case "verify_full":
    case "verify_identity":
    case "verifyidentity":
      return "verify_identity";
    default:
      return undefined;
  }
}

/** 从查询参数中按优先级查找 SSL 模式（键名大小写不敏感）。 */
function extractSslMode(params: URLSearchParams): SslMode | undefined {
  const candidates = ["sslmode", "ssl-mode", "ssl_mode", "usessl"];
  const map = new Map<string, string>();
  params.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (!map.has(lower)) {
      map.set(lower, value);
    }
  });
  for (const key of candidates) {
    const raw = map.get(key);
    if (raw !== undefined) {
      const mapped = mapSslMode(raw);
      if (mapped) return mapped;
    }
  }
  return undefined;
}

/** 安全 URL 解码：遇到非法百分号编码时返回 null 而非抛异常。 */
function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** 从 SQLite 路径推断推荐连接名（取文件名）。 */
function suggestSqliteName(filePath: string): string | undefined {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = normalized.split("/").pop()?.trim();
  return base || undefined;
}

/** 解析 SQLite 连接串（支持 sqlite:///abs/path.db、sqlite://./rel.db、sqlite://localhost/path）。 */
function parseSqliteUri(afterScheme: string): ParseConnectionUriResult {
  // 去掉可选查询串与片段
  const cutIndex = afterScheme.search(/[?#]/);
  const rawPathPart =
    cutIndex >= 0 ? afterScheme.slice(0, cutIndex) : afterScheme;

  let pathText = rawPathPart;
  // 兼容 sqlite://localhost/path/to/app.db 写法
  if (/^localhost\//i.test(pathText)) {
    pathText = pathText.slice("localhost".length);
  }
  // Windows 盘符路径 sqlite:///C:/data/app.db → C:/data/app.db
  if (/^\/[A-Za-z]:\//.test(pathText)) {
    pathText = pathText.slice(1);
  }

  const decoded = safeDecode(pathText.trim());
  if (decoded === null) {
    return { ok: false, error: "连接串中包含非法的 URL 编码字符" };
  }
  if (!decoded) {
    return { ok: false, error: "SQLite 连接串缺少数据库文件路径" };
  }

  return {
    ok: true,
    value: {
      driver: "sqlite",
      host: "",
      port: 0,
      user: "",
      password: "",
      database: decoded,
      suggestedName: suggestSqliteName(decoded),
    },
  };
}

/** 从 authority 段中提取显式端口文本（用于区分 `:80` 与未指定端口，避免 http 协议默认端口吞并）。 */
function extractExplicitPortFromRest(rest: string): string | null {
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd >= 0 ? rest.slice(0, authorityEnd) : rest;
  const atIndex = authority.lastIndexOf("@");
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (!hostPort) return null;

  if (hostPort.startsWith("[")) {
    const closeBracket = hostPort.indexOf("]");
    if (closeBracket < 0) return null;
    const afterBracket = hostPort.slice(closeBracket + 1);
    if (!afterBracket) return null;
    if (!afterBracket.startsWith(":")) return "";
    return afterBracket.slice(1);
  }

  const colonIndex = hostPort.lastIndexOf(":");
  if (colonIndex < 0) return null;
  return hostPort.slice(colonIndex + 1);
}

/**
 * 解析 MySQL / PostgreSQL / SQLite / JDBC 数据库连接串。
 *
 * 支持特性：
 * - `mysql://`、`postgres://`、`postgresql://`、`sqlite://`、`jdbc:mysql://`、`jdbc:postgresql://`；
 * - URL 解码用户名与密码；
 * - IPv6 主机（如 `[::1]:5432`）自动剥离方括号；
 * - 默认端口（MySQL 3306、PostgreSQL 5432）；
 * - `sslmode` / `ssl-mode` / `useSSL` 映射为 `SslMode`。
 */
export function parseConnectionUri(raw: string): ParseConnectionUriResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入数据库连接串" };
  }

  const match = /^(?:jdbc:)?([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error:
        "连接串格式无效，仅支持 mysql://、postgresql://、postgres://、sqlite:// 或 jdbc: 前缀",
    };
  }

  const scheme = match[1].toLowerCase();
  const rest = match[2];

  if (scheme === "sqlite" || scheme === "sqlite3") {
    return parseSqliteUri(rest);
  }

  let driver: DriverKind;
  let defaultPort: number;
  if (scheme === "mysql") {
    driver = "mysql";
    defaultPort = 3306;
  } else if (scheme === "postgres" || scheme === "postgresql") {
    driver = "postgresql";
    defaultPort = 5432;
  } else {
    return {
      ok: false,
      error: `不支持的连接协议「${scheme}://」，目前支持 MySQL、PostgreSQL 与 SQLite`,
    };
  }

  const explicitPortText = extractExplicitPortFromRest(rest);
  if (explicitPortText !== null) {
    if (!/^\d+$/.test(explicitPortText)) {
      return { ok: false, error: "连接串中的端口格式无效" };
    }
    const parsedPort = Number(explicitPortText);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return { ok: false, error: "端口号必须在 1 到 65535 之间" };
    }
  }

  // 借助标准 WHATWG URL（http special scheme）可靠解析 userinfo、IPv6、pathname 与 searchParams
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(`http://${rest}`);
  } catch {
    return { ok: false, error: "连接串格式无效，请检查主机、端口与特殊字符转义" };
  }

  const rawHostname = parsedUrl.hostname;
  if (!rawHostname) {
    return { ok: false, error: "连接串缺少主机地址" };
  }
  const host =
    rawHostname.startsWith("[") && rawHostname.endsWith("]")
      ? rawHostname.slice(1, -1)
      : rawHostname;

  const user = safeDecode(parsedUrl.username);
  const password = safeDecode(parsedUrl.password);
  if (user === null || password === null) {
    return { ok: false, error: "连接串中的账号或密码包含非法的 URL 编码" };
  }

  const rawDb = parsedUrl.pathname.replace(/^\/+/, "");
  const database = safeDecode(rawDb);
  if (database === null) {
    return { ok: false, error: "连接串中的数据库名包含非法的 URL 编码" };
  }

  const port =
    explicitPortText !== null
      ? Number(explicitPortText)
      : parsedUrl.port
        ? Number(parsedUrl.port)
        : defaultPort;

  const sslMode = extractSslMode(parsedUrl.searchParams);
  const suggestedName = database ? `${host}/${database}` : host;

  return {
    ok: true,
    value: {
      driver,
      host,
      port,
      user,
      password,
      database,
      ...(sslMode ? { sslMode } : {}),
      suggestedName,
    },
  };
}
