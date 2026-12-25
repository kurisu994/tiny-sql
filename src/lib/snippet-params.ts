// SQL 收藏片段命名参数占位符解析与代入（R3.1）
//
// 词法状态机精确跳过字面量、标识符、注释、PG dollar-quote 与 ::type 强转，
// 仅在普通 SQL 位置提取 `:param_name`（匹配 `:[A-Za-z_][A-Za-z0-9_]*`）。

const DOLLAR_TAG_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;
const PARAM_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

interface ParamOccurrence {
  name: string;
  start: number;
  end: number;
}

/** 扫描 SQL 文本中所有合法命名参数占位符的位置（按出现顺序） */
function scanParamOccurrences(sql: string): ParamOccurrence[] {
  const occurrences: ParamOccurrence[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];

    // 1. 单引号字符串 '...'（支持 '' 与 \' 转义）
    if (ch === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 2. 双引号标识符/字符串 "..."（支持 "" 与 \" 转义）
    if (ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 3. 反引号标识符 `...`（支持 `` 转义）
    if (ch === "`") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "`") {
          if (sql[i + 1] === "`") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 4. 行注释 -- ... 与 MySQL 井号注释 # ...（排除 PG JSON 操作符 #> / #>>）
    if ((ch === "-" && sql[i + 1] === "-") || (ch === "#" && sql[i + 1] !== ">")) {
      i += ch === "-" ? 2 : 1;
      while (i < sql.length && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // 5. 块注释 /* ... */
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < sql.length) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          i += 2;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 6. PostgreSQL dollar-quote $tag$...$tag$
    if (ch === "$") {
      const tagMatch = DOLLAR_TAG_RE.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIndex = sql.indexOf(tag, i + tag.length);
        if (closeIndex === -1) {
          i = sql.length;
        } else {
          i = closeIndex + tag.length;
        }
        continue;
      }
    }

    // 7. PostgreSQL 类型强转 ::type 与命名参数 :param
    if (ch === ":") {
      if (sql[i + 1] === ":") {
        while (i < sql.length && sql[i] === ":") {
          i += 1;
        }
        continue;
      }
      const identMatch = PARAM_IDENT_RE.exec(sql.slice(i + 1));
      if (identMatch) {
        const name = identMatch[0];
        const end = i + 1 + name.length;
        occurrences.push({ name, start: i, end });
        i = end;
        continue;
      }
    }

    i += 1;
  }

  return occurrences;
}

/**
 * 从 SQL 文本中提取去重后的命名参数列表（保留首次出现顺序）。
 *
 * 自动跳过单/双/反引号内容、注释、PG dollar-quote 以及 `::type` 类型强转。
 */
export function extractSnippetParams(sql: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const occ of scanParamOccurrences(sql)) {
    if (!seen.has(occ.name)) {
      seen.add(occ.name);
      result.push(occ.name);
    }
  }
  return result;
}

/**
 * 将用户填写的参数值按词法位置代回 SQL 中的 `:param` 占位符。
 *
 * 若某个参数在 `values` 中未提供键，则保留原 `:param` 占位符不变。
 */
export function applySnippetParams(
  sql: string,
  values: Record<string, string>,
): string {
  const occurrences = scanParamOccurrences(sql);
  if (occurrences.length === 0) return sql;

  let out = "";
  let cursor = 0;
  for (const occ of occurrences) {
    out += sql.slice(cursor, occ.start);
    if (Object.prototype.hasOwnProperty.call(values, occ.name)) {
      out += values[occ.name];
    } else {
      out += sql.slice(occ.start, occ.end);
    }
    cursor = occ.end;
  }
  out += sql.slice(cursor);
  return out;
}
