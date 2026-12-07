/**
 * @description Scopus（Elsevier 官方；免费层 = 元数据 + 被引数 + 卷期页，无摘要）。
 * 查询组装：SearchField → Scopus 字段键，行间算符 AND/OR/ANDNOT 原生支持；日期映射 PUBYEAR 区间（Scopus 粒度为年）。
 */

import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '@main/domains/search/net/types'
import type { SearchField } from '@shared/search/filters'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { getText, parseJsonBody } from '@main/domains/search/net/http'
import { buildConditionQuery } from '@main/domains/search/net/queryTerms'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsSort,
} from '@shared/search/net/capabilities'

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
    const q = buildConditionQuery(query, filters, caps, fieldTerm, OP_API)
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
    const { status, text } = await getText(u.toString(), signal, { 'X-ELS-APIKey': key })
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
    const v = parseJsonBody(text, 'Scopus')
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
