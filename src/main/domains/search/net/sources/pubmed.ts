/**
 * @description PubMed（NCBI E-utilities）：esearch（字段标签/布尔算符/日期区间）+ efetch 摘要 XML 两步。
 * 分类多选在 PubMed 无对应语法；行间算符 AND/OR/ANDNOT 映射 AND/OR/NOT（PubMed 原生布尔）。
 * XML 解析与实体解码在 pubmedXml.ts。
 */

import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '@main/domains/search/net/types'
import type { SearchField } from '@shared/search/filters'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { CONTACT_EMAIL, getText, parseJsonBody } from '@main/domains/search/net/http'
import { buildConditionQuery, padDateParts } from '@main/domains/search/net/queryTerms'
import { parsePubmedXml } from '@main/domains/search/net/sources/pubmedXml'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsSort,
} from '@shared/search/net/capabilities'

/**
 * @description SearchField → PubMed 字段标签；PubMed 无评论字段，co 退化全字段检索。
 */
const FIELD_TAG: Record<SearchField, string | null> = {
  all: null,
  ti: '[ti]',
  au: '[au]',
  abs: '[tiab]',
  co: null,
  jr: '[ta]',
}

/**
 * @description PubMed 行间连接词（ANDNOT → NOT）。
 */
const OP_API: Record<string, string> = { AND: 'AND', OR: 'OR', ANDNOT: 'NOT' }

/**
 * @description 字段限定词项：含空白加双引号作短语检索。
 * @param field 字段（all/ti/au/abs/co/jr）。
 * @param text 已剥离内嵌引号的关键词。
 * @returns PubMed 词项（如 "foo bar"[ti]）。
 */
function fieldTerm(field: SearchField, text: string): string {
  const tag = FIELD_TAG[field] ?? ''
  return /\s/.test(text)
    ? `"${text}"${tag}`
    : `${text}${tag}`
}

/**
 * 日期值 → PubMed 日期（YYYY/MM/DD）。
 * @description 接受 YYYY / YYYY-MM / YYYY-MM-DD；缺省段按端点方向补极值（起始补 01/01、截止补该月末日）。
 * @param value 日期值（undefined = 该端不设界）。
 * @param isEnd true=截止端。
 * @returns 日期串；value 为空返回 null。
 */
function dateValue(value: string | undefined, isEnd: boolean): string | null {
  if (!value)
    return null
  const { y, m, d } = padDateParts(value, isEnd, 9999)
  return `${String(y).padStart(4, '0')}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`
}

export class PubmedSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.pubmed

  constructor(private apiKey: string | null) {}

  id(): string {
    return 'pubmed'
  }

  /**
   * @description E-utilities 公共参数（tool/email 恒带；api_key 填了才带）。
   */
  private commonParams(u: URL): void {
    u.searchParams.set('tool', 'PaperBrain')
    u.searchParams.set('email', CONTACT_EMAIL)
    const k = this.apiKey?.trim()
    if (k)
      u.searchParams.set('api_key', k)
  }

  async search(
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const caps = this.capabilities
    const start = Number(cursor ?? 0) || 0
    const term = buildConditionQuery(query, filters, caps, fieldTerm, OP_API)
    const dateActive = (filters?.dateFrom || filters?.dateTo) && caps.dateRange.level !== 'unsupported'
    const from = dateActive
      ? dateValue(filters?.dateFrom, false)
      : null
    const to = dateActive
      ? dateValue(filters?.dateTo, true)
      : null
    // 纯日期检索：term 用 [dp] 区间承载（esearch 不允许空 term）
    const finalTerm = term ?? (from || to
      ? `${from ?? '1800/01/01'}:${to ?? '9999/12/31'}[dp]`
      : null)
    if (!finalTerm)
      throw new Error('PubMed 不支持分类筛选，请输入搜索关键词')
    const es = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi')
    this.commonParams(es)
    es.searchParams.set('db', 'pubmed')
    es.searchParams.set('term', finalTerm)
    es.searchParams.set('retstart', String(start))
    es.searchParams.set('retmax', String(limit))
    const sortKey = filters?.sort ?? 'relevance'
    es.searchParams.set('sort', sortKey === 'submittedDesc' && sourceSupportsSort(caps, sortKey)
      ? 'pub_date'
      : 'relevance')
    es.searchParams.set('retmode', 'json')
    const r1 = await getText(es.toString(), signal)
    if (r1.status !== 200) {
      const hint
        = r1.status === 429
          ? '（NCBI 限速：请稍后再试，或到设置中配置免费 NCBI API Key 提升至 10 次/秒）'
          : ''
      throw new Error(`PubMed 返回状态 ${r1.status}${hint}`)
    }
    const v = parseJsonBody(r1.text, 'PubMed')
    const er = v.esearchresult as Record<string, unknown> | undefined
    if (!er)
      throw new Error('PubMed 响应异常')
    if (typeof er.error === 'string')
      throw new TypeError(`PubMed 搜索失败: ${er.error}`)
    const total = Number(er.count ?? 0) || 0
    const idlist = (er.idlist ?? []) as string[]
    if (!idlist.length) {
      return {
        source: 'pubmed',
        items: [],
        has_more: false,
        next: null,
      }
    }

    const ef = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi')
    this.commonParams(ef)
    ef.searchParams.set('db', 'pubmed')
    ef.searchParams.set('id', idlist.join(','))
    ef.searchParams.set('rettype', 'abstract')
    ef.searchParams.set('retmode', 'xml')
    const r2 = await getText(ef.toString(), signal)
    if (r2.status !== 200) {
      const hint = r2.status === 429
        ? '（NCBI 限速，请稍后再试）'
        : ''
      throw new Error(`PubMed 返回状态 ${r2.status}${hint}`)
    }
    const arts = parsePubmedXml(r2.text)

    const items: SearchItem[] = []
    arts.forEach((a, i) => {
      if (!a.title)
        return
      const pmid = a.pmid || idlist[i] || ''
      items.push({
        title: a.title,
        authors: a.authors,
        year: a.year ?? null,
        venue: a.venue || null,
        abstract: a.abstractParts.join(' '),
        doi: a.doi ?? null,
        arxiv_id: null,
        pmid: pmid || null,
        cited_by: null,
        volume: a.volume ?? null,
        issue: a.issue ?? null,
        pages: a.pages ?? null,
        url: pmid
          ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
          : null,
      })
    })
    // 偏移游标按 esearch 原始 id 数推进；解析跳过条目不改变分页位置
    const has_more = idlist.length > 0 && start + idlist.length < total
    return {
      source: 'pubmed',
      items,
      has_more,
      next: has_more
        ? String(start + idlist.length)
        : null,
    }
  }
}
