/**
 * 把「普通词」改写成只匹配标题和 URL 的条件，不改服务端：
 *   foo  →  (title:foo or url:foo)
 *
 * 实例的查询语法本来就支持 `field:值`、括号和 or，所以扩展只需在发送前
 * 重写查询串。`#标签`、`!关键字`、`title:`/`desc:` 等显式条件、服务端的
 * `+tag`/`-favicon` 存在性条件、以及 and/or/not 和括号原样保留；显式条件不受影响
 * （用户主动要搜描述/笔记时仍然生效）。
 */

import { DEFAULT_FIELD_NAMES, PRESENCE_NAMES, isPresenceToken } from "./search-syntax.js";

const FIELD_PREFIX = /^([a-z_][a-z0-9_]*):/i;
const BOOLEAN = /^(and|or|not)$/i;
const NEEDS_QUOTE = /[\s()"'#!]/;

/** 拆词：保留引号整体、括号、标签、关键字，其余按空白切 */
export function tokenizeQuery(input: string): string[] | null {
  const tokens: string[] = [];
  let index = 0;

  while (index < input.length) {
    const char = input[index];

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === "(" || char === ")") {
      tokens.push(char);
      index += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      const end = input.indexOf(char, index + 1);
      if (end === -1) return null; // 引号没闭合，交给服务端原样处理
      tokens.push(input.slice(index, end + 1));
      index = end + 1;
      continue;
    }

    let end = index;
    while (end < input.length && !/[\s()]/.test(input[end])) {
      // 引号紧跟在词后（如 title:"a b"）时，把引号段整体吃掉
      if (input[end] === '"' || input[end] === "'") {
        const close = input.indexOf(input[end], end + 1);
        if (close === -1) return null;
        end = close + 1;
        continue;
      }
      end += 1;
    }
    tokens.push(input.slice(index, end));
    index = end;
  }

  return tokens;
}

function quoteTerm(token: string): string {
  return NEEDS_QUOTE.test(token) ? `"${token.replace(/"/g, '\\"')}"` : token;
}

/** 普通词 → (title:x or url:x)；其余令牌原样返回 */
export function narrowQuery(
  query: string,
  presenceNames: ReadonlySet<string> = PRESENCE_NAMES,
  fieldNames: ReadonlySet<string> = DEFAULT_FIELD_NAMES,
): string {
  const trimmed = query.trim();
  if (!trimmed) return "";

  const tokens = tokenizeQuery(trimmed);
  if (!tokens) return trimmed;

  const rewritten = tokens.map((token) => {
    if (token === "(" || token === ")") return token;
    if (BOOLEAN.test(token)) return token;
    if (token.startsWith("#") || token.startsWith("!")) return token;
    if (isPresenceToken(token, presenceNames)) return token;
    const field = FIELD_PREFIX.exec(token);
    if (field && fieldNames.has(field[1].toLowerCase())) return token;

    const value = token.startsWith('"') || token.startsWith("'") ? token : quoteTerm(token);
    return `(title:${value} or url:${value})`;
  });

  return rewritten.join(" ");
}
