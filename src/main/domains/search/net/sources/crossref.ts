/**
 * @description Crossref（官方 REST API；免 Key，mailto 礼貌池）。
 * 查询映射：条件行 → query.bibliographic / query.author / query.container-title（query.title 已废弃不用），
 * 行间算符在 Crossref 无字段级语法（各 query.* 参数间恒 AND），降级空格合并；日期 → from/until-pub-date 过滤器；
 * 分页 cursor=* / next-cursor（offset 上限 1 万，cursor 无上限）。
 */

import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '@main/domains/search/net/types'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { CONTACT_EMAIL, getJson } from '@main/domains/search/net/http'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsField,
  sourceSupportsSort,
} from '@shared/search/net/capabilities'

/**
 * @description select 字段集（Crossref 仅返回此处列出的顶层字段，压响应体积）。
 */
const SELECT_FIELDS
  = 'DOI,title,author,issued,container-title,volume,issue,page,abstract,is-referenced-by-count,URL'

/**
 * @description 字符串或字符串数组字段 → 单值（取首个非空）。
 */
function oneOf(v: unknown): string | null {
  if (typeof v === 'string' && v.trim())
    return v.trim()
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = typeof x === 'string'
        ? x.trim()
        : ''
      if (s)
        return s
    }
  }
  return null
}

/**
 * @description JATS 标签体摘要（如 <jats:p>…</jats:p>）→ 纯文本。
 */
function stripJats(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @description Crossref author 条目 → 显示名（literal / given+family）。
 */
function authorName(a: Record<string, unknown>): string {
  const lit = typeof a.literal === 'string'
    ? a.literal.trim()
    : ''
  if (lit)
    return lit
  const given = typeof a.given === 'string'
    ? a.given.trim()
    : ''
  const family = typeof a.family === 'string'
    ? a.family.trim()
    : ''
  return [given, family].filter(Boolean).join(' ')
}

/**
 * 组装 query 参数：条件行按字段映射（au → query.author，jr → query.container-title，其余 → query.bibliographic）。
 * @description 同字段多行以空格合并（近似 AND）；词文中的空格即 Crossref 分词边界，无需引号；不支持字段跳过。
 * @param query 关键词。
 * @param f 结构化筛选。
 * @param caps 源能力描述（字段执行方式）。
 * @returns query.* 参数对列表。
 */
function buildQueryParams(
  query: string,
  f: SearchFilters | undefined,
  caps: SearchSourceCapabilities,
): Array<[string, string]> {
  const bibliographic: string[] = [
    query.trim(),
  ]
  const authors: string[] = []
  const containers: string[] = []
  for (const c of f?.conditions ?? []) {
    const t = c.text.trim()
    if (!t || !sourceSupportsField(caps, c.field))
      continue
    if (c.field === 'au')
      authors.push(t)
    else if (c.field === 'jr')
      containers.push(t)
    else bibliographic.push(t)
  }
  const out: Array<[string, string]> = []
  const bib = bibliographic.filter(Boolean).join(' ')
  if (bib)
    out.push(['query.bibliographic', bib])
  if (authors.length) {
    out.push([
      'query.author',
      authors.join(' '),
    ])
  }
  if (containers.length) {
    out.push([
      'query.container-title',
      containers.join(' '),
    ])
  }
  return out
}

export class CrossrefSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.crossref

  id(): string {
    return 'crossref'
  }

  async search(
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const caps = this.capabilities
    const u = new URL('https://api.crossref.org/works')
    const parts: string[] = []
    if ((filters?.dateFrom || filters?.dateTo) && caps.dateRange.level !== 'unsupported') {
      if (filters.dateFrom)
        parts.push(`from-pub-date:${filters.dateFrom}`)
      if (filters.dateTo)
        parts.push(`until-pub-date:${filters.dateTo}`)
    }
    const qps = buildQueryParams(query, filters, caps)
    // 纯日期检索可只带 filter 参数（Crossref 允许无 query.* 条件）
    if (!qps.length && !parts.length)
      throw new Error('请输入搜索关键词')
    for (const [k, v] of qps) u.searchParams.set(k, v)
    if (parts.length)
      u.searchParams.set('filter', parts.join(','))
    u.searchParams.set('select', SELECT_FIELDS)
    u.searchParams.set('rows', String(Math.min(Math.max(1, limit), 1000)))
    // 排序：relevance 用默认 score；submittedDesc → published；updatedDesc 无对应字段（不伪装）
    if (filters?.sort === 'submittedDesc' && sourceSupportsSort(caps, filters.sort)) {
      u.searchParams.set('sort', 'published')
      u.searchParams.set('order', 'desc')
    }
    u.searchParams.set('cursor', cursor || '*')
    u.searchParams.set('mailto', CONTACT_EMAIL)
    const v = (await getJson(u.toString(), signal)) as Record<string, unknown>
    const message = (v.message ?? {}) as Record<string, unknown>
    const next = typeof message['next-cursor'] === 'string'
      ? (message['next-cursor'])
      : null
    const raw = (message.items ?? []) as Record<string, unknown>[]
    const items: SearchItem[] = []
    for (const w of raw) {
      const title = oneOf(w.title)
      if (!title)
        continue
      const authors = ((w.author ?? []) as Record<string, unknown>[]).map(authorName).filter(Boolean)
      const issuedParts = ((w.issued as Record<string, unknown> | undefined)?.['date-parts'] ?? null) as
        | number[][]
        | null
      const dp = issuedParts?.[0] ?? []
      const year = typeof dp[0] === 'number'
        ? dp[0]
        : null
      const month = typeof dp[1] === 'number'
        ? dp[1]
        : null
      const day = typeof dp[2] === 'number'
        ? dp[2]
        : null
      const doi = typeof w.DOI === 'string'
        ? w.DOI
        : null
      const abstractRaw = typeof w.abstract === 'string'
        ? stripJats(w.abstract)
        : ''
      const url = typeof w.URL === 'string' && w.URL
        ? w.URL
        : doi
          ? `https://doi.org/${doi}`
          : null
      items.push({
        title,
        authors,
        year,
        month,
        day,
        venue: oneOf(w['container-title']),
        abstract: abstractRaw,
        doi,
        arxiv_id: null,
        cited_by: typeof w['is-referenced-by-count'] === 'number'
          ? (w['is-referenced-by-count'])
          : null,
        volume: typeof w.volume === 'string' && w.volume
          ? w.volume
          : null,
        issue: typeof w.issue === 'string' && w.issue
          ? w.issue
          : null,
        pages: typeof w.page === 'string' && w.page
          ? w.page
          : null,
        url,
      })
    }
    // 续页以 API 的 next-cursor 为准；空页或游标原地不动时不生成续页（防不前进的分页）
    const has_more = !!next && next !== cursor && raw.length > 0
    return {
      source: 'crossref',
      items,
      has_more,
      next: has_more ? next : null,
    }
  }
}
