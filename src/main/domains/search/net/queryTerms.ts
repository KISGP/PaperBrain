/**
 * @description 布尔串型检索源的条件组装公共件：arXiv / PubMed / Scopus 共享同一控制流
 * （主框词与条件行按行间算符连接、条件组加括号、空词行与不支持字段跳过），
 * 差异仅在字段词项串形与算符字面量，由参数注入。
 */

import type { SearchField, SearchFilters } from '@shared/search/filters'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { sourceSupportsField } from '@shared/search/net/capabilities'

/**
 * @description 条件行组装：主框词与生效条件行按行间算符连接成查询串。
 * @param query 关键词（可为空串=纯筛选检索）。
 * @param f 结构化筛选；空词条件行跳过，不被源支持的字段跳过。
 * @param caps 源能力描述（字段执行方式）。
 * @param term 字段词项串形（各源自带，如 ti:"x" / "x"[ti] / TITLE("x")）。
 * @param op 行间连接词 → 源原生算符字面量。
 * @returns 查询串；无词无条件返回 null。
 */
export function buildConditionQuery(
  query: string,
  f: SearchFilters | undefined,
  caps: SearchSourceCapabilities,
  term: (field: SearchField, text: string) => string,
  op: Record<string, string>,
): string | null {
  const parts: string[] = []
  const word = query.replace(/"/g, '').trim()
  if (word)
    parts.push(term('all', word))
  const terms: string[] = []
  for (const c of f?.conditions ?? []) {
    const t = c.text.replace(/"/g, '').trim()
    if (!t || !sourceSupportsField(caps, c.field))
      continue
    terms.push(terms.length === 0
      ? term(c.field, t)
      : `${op[c.op ?? 'AND']} ${term(c.field, t)}`)
  }
  if (terms.length === 1)
    parts.push(terms[0])
  else if (terms.length > 1)
    parts.push(`(${terms.join(' ')})`)
  return parts.length
    ? parts.join(' AND ')
    : null
}

/**
 * @description 日期段补全核心：数字剥离后按 YYYY-MM-DD 前缀逐段解释，缺省段按端点方向补极值。
 * @remarks 月末日以 `new Date(Date.UTC(y, m, 0))` 取上月末日的惯用法求得。
 * @param value 非空日期值（YYYY-MM-DD 或更短前缀）。
 * @param isEnd true=截止端。
 * @param endYear 截止端缺省年份极值（各源不同：arXiv 2999 / PubMed 9999）。
 * @returns 补全后的年 / 月 / 日数值。
 */
export function padDateParts(value: string, isEnd: boolean, endYear: number): { y: number, m: number, d: number } {
  const digits = value.replace(/\D/g, '')
  const y = Number(digits.slice(0, 4)) || (isEnd ? endYear : 1)
  const m = Number(digits.slice(4, 6)) || (isEnd ? 12 : 1)
  const dayMax = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const d = Number(digits.slice(6, 8)) || (isEnd ? dayMax : 1)
  return { y, m, d }
}
