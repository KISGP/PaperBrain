import type { SearchField } from '@shared/arxiv/domain'
import type { SearchSourceCapabilities } from '@shared/search-net/capabilities'
// Scopus（Elsevier 官方；免费层 = 元数据 + 被引数 + 卷期页，无摘要）。
// 查询组装：SearchField → Scopus 字段键，行间算符 AND/OR/ANDNOT 原生支持；日期映射 PUBYEAR 区间（Scopus 粒度为年）。
import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '../types'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsField,
  sourceSupportsSort,
} from '@shared/search-net/capabilities'
import { getText, UA } from '../types'

/**
 * @description SearchField → Scopus 字段键；OpenAlex 无评论语义，co 退化全题录检索。
 */
const FIELD_KEY: Record<SearchField, string> = {
  all: 'TITLE-ABS-KEY',
  ti: 'TITLE',
  au: 'AUTH-NAME',
  abs: 'ABS',
  co: 'TITLE-ABS-KEY',
  jr: 'SRCE',
}

/**
 * @description Scopus 行间连接词（ANDNOT → AND NOT）。
 */
const OP_API: Record<string, string> = { AND: 'AND', OR: 'OR', ANDNOT: 'AND NOT' }

/**
 * @description 字段限定词项：含空白加双引号作短语检索。
 * @param field 字段（all/ti/au/abs/co/jr）。
 * @param text 已剥离内嵌引号的关键词。
 * @returns Scopus 词项（如 TITLE("foo bar")）。
 */
function fieldTerm(field: SearchField, text: string): string {
  const key = FIELD_KEY[field]
  return /\s/.test(text)
    ? `${key}("${text}")`
    : `${key}(${text})`
}

/**
 * 组装 Scopus query：词与条件行按 op 连接，条件组加括号（与 arXiv 组装同构）。
 * @description 分类多选在 Scopus 无对应语法；不支持字段跳过；无任何条件时返回 null（由调用方以 PUBYEAR 区间或报错兜底）。
 * @param query 关键词（可为空串）。
 * @param f 结构化筛选。
 * @param caps 源能力描述（字段执行方式）。
 * @returns Scopus 查询串；无词无条件返回 null。
 */
function buildQuery(
  query: string,
  f: SearchFilters | undefined,
  caps: SearchSourceCapabilities,
): string | null {
  const parts: string[] = []
  const word = query.replace(/"/g, '').trim()
  if (word)
    parts.push(fieldTerm('all', word))
  const terms: string[] = []
  for (const c of f?.conditions ?? []) {
    const t = c.text.replace(/"/g, '').trim()
    if (!t || !sourceSupportsField(caps, c.field))
      continue
    terms.push(terms.length === 0
      ? fieldTerm(c.field, t)
      : `${OP_API[c.op ?? 'AND']} ${fieldTerm(c.field, t)}`)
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
 * @description 日期端 → PUBYEAR 区间词（Scopus 粒度为年：起始端 > 上一年，截止端 < 下一年，即闭区间）。
 * @param dateFrom 起始日期（YYYY-MM-DD 或更短前缀；undefined = 不设界）。
 * @param dateTo 截止日期。
 * @returns 区间词；两端都空返回 null。
 */
function yearRange(dateFrom?: string, dateTo?: string): string | null {
  const fromYear = dateFrom
    ? Number(dateFrom.replace(/\D/g, '').slice(0, 4))
    : NaN
  const toYear = dateTo
    ? Number(dateTo.replace(/\D/g, '').slice(0, 4))
    : NaN
  if (!Number.isFinite(fromYear) || fromYear <= 0) {
    if (!Number.isFinite(toYear) || toYear <= 0)
      return null
    return `PUBYEAR < ${toYear + 1}`
  }
  if (!Number.isFinite(toYear) || toYear <= 0)
    return `PUBYEAR > ${fromYear - 1}`
  return `PUBYEAR > ${fromYear - 1} AND PUBYEAR < ${toYear + 1}`
}

/**
 * @description 排序键 → Scopus sort 值（无更新日期排序，由能力描述声明）。
 */
const SORT_API: Record<string, string> = {
  relevance: 'relevancy',
  submittedDesc: '-pubdate',
}

export class ScopusSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.scopus

  constructor(private apiKey: string | null) {}

  id(): string {
    return 'scopus'
  }

  async search(
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const caps = this.capabilities
    const key = this.apiKey?.trim()
    if (!key)
      throw new Error('需在设置中配置 Elsevier API Key（dev.elsevier.com 免费申请）')
    const start = Number(cursor ?? 0) || 0
    const q = buildQuery(query, filters, caps)
    const years
      = (filters?.dateFrom || filters?.dateTo) && caps.dateRange.level !== 'unsupported'
        ? yearRange(filters?.dateFrom, filters?.dateTo)
        : null
    const finalQuery = [q, years].filter(Boolean).join(' AND ')
    if (!finalQuery)
      throw new Error('Scopus 不支持分类筛选，请输入搜索关键词')
    const sortKey = filters?.sort ?? 'relevance'
    const apiSort = sourceSupportsSort(caps, sortKey)
      ? (SORT_API[sortKey] ?? SORT_API.relevance)
      : SORT_API.relevance
    const u = new URL('https://api.elsevier.com/content/search/scopus')
    u.searchParams.set('query', finalQuery)
    u.searchParams.set('start', String(start))
    u.searchParams.set('count', String(Math.min(limit, 25)))
    u.searchParams.set('sort', apiSort)
    const { status, text } = await getText(u.toString(), signal, {
      headers: { 'X-ELS-APIKey': key, 'user-agent': UA },
    })
    if (status !== 200) {
      let msg = ''
      try {
        const v = JSON.parse(text) as Record<string, unknown>
        msg = String(
          (((v['service-error'] as Record<string, unknown>)?.status as Record<string, unknown>)
            ?.statusText ?? ''),
        )
      }
      catch {
        /* 非 JSON 错误体 */
      }
      const hint = msg.includes('Invalid API Key')
        ? '（API Key 无效，请到设置检查）'
        : msg.toLowerCase().includes('quota') || status === 429
          ? '（本周配额已用完）'
          : ''
      throw new Error(msg
        ? `Scopus 返回状态 ${status}: ${msg}${hint}`
        : `Scopus 返回状态 ${status}`)
    }
    let v: Record<string, unknown>
    try {
      v = JSON.parse(text) as Record<string, unknown>
    }
    catch {
      // 200 体可能是被代理/网关篡改的 HTML，报人话而非裸 SyntaxError
      throw new Error('Scopus 响应不是有效 JSON（可能被代理或网关拦截）')
    }
    const sr = (v['search-results'] ?? {}) as Record<string, unknown>
    const total = Number(sr['opensearch:totalResults'] ?? 0) || 0
    const raw = (sr.entry ?? []) as Record<string, unknown>[]
    const items: SearchItem[] = []
    for (const e of raw) {
      const title = String(e['dc:title'] ?? '').trim()
      if (!title)
        continue
      // 免费层搜索视图只给第一作者
      const authors = typeof e['dc:creator'] === 'string'
        ? [e['dc:creator']]
        : []
      const cover = typeof e['prism:coverDate'] === 'string'
        ? (e['prism:coverDate'])
        : ''
      const year = /^\d{4}/.test(cover)
        ? Number(cover.slice(0, 4))
        : null
      const month = /^\d{4}-\d{2}/.test(cover)
        ? Number(cover.slice(5, 7))
        : null
      const day = /^\d{4}-\d{2}-\d{2}/.test(cover)
        ? Number(cover.slice(8, 10))
        : null
      const links = (e.link ?? []) as Record<string, unknown>[]
      const scopusLink = links.find(l => l['@ref'] === 'scopus')
      const url = (scopusLink?.['@href'] as string) ?? (e['prism:url'] as string) ?? null
      items.push({
        title,
        authors,
        year,
        month,
        day,
        venue: (e['prism:publicationName'] as string) ?? null,
        abstract: '',
        doi: (e['prism:doi'] as string) ?? null,
        arxiv_id: null,
        cited_by: Number(e['citedby-count']) || null,
        volume: (e['prism:volume'] as string) ?? null,
        issue: (e['prism:issueIdentifier'] as string) ?? null,
        pages: (e['prism:pageRange'] as string) ?? null,
        url,
      })
    }
    // 偏移游标按原始 entry 数推进；空页不生成游标
    const has_more = raw.length > 0 && start + raw.length < total
    return {
      source: 'scopus',
      items,
      has_more,
      next: has_more
        ? String(start + raw.length)
        : null,
    }
  }
}
