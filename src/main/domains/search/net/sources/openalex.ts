/**
 * @description OpenAlex（官方 API；2026-02 起需免费 API Key：无 Key 每日额度受限且 cursor 翻页仅首页可用）。
 * 筛选映射：条件行 → .search 过滤器（AND 连接），日期 → from/to_publication_date，
 * 排序 → relevance_score / publication_date；行间 OR/ANDNOT 与分类在 OpenAlex 无对应语法，降级合并。
 */

import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '@main/domains/search/net/types'
import type { SearchField, SearchSort } from '@shared/search/filters'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { CONTACT_EMAIL, getJson } from '@main/domains/search/net/http'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsField,
  sourceSupportsSort,
} from '@shared/search/net/capabilities'

/**
 * @description SearchField → OpenAlex works 过滤器键；OpenAlex 无评论字段，co 退化全题录检索。
 */
const FIELD_FILTER: Record<SearchField, string> = {
  all: 'title_and_abstract.search',
  ti: 'title.search',
  au: 'raw_author_name.search',
  abs: 'abstract.search',
  co: 'title_and_abstract.search',
  jr: 'primary_location.source.display_name.search',
}

/**
 * @description abstract_inverted_index → 摘要文本。
 */
function rebuildAbstract(w: Record<string, unknown>): string {
  const map = (w.abstract_inverted_index ?? null) as Record<string, number[]> | null
  if (!map)
    return ''
  const pairs: [number, string][] = []
  for (const [word, positions] of Object.entries(map)) {
    for (const p of positions) pairs.push([p, word])
  }
  pairs.sort((a, b) => a[0] - b[0])
  return pairs.map(x => x[1]).join(' ')
}

/**
 * @description OpenAlex ids 中的 URL 形态标识 → 末段值（如 pmid 链接取数字段）。
 */
function idTail(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim())
    return null
  const s = raw.trim()
  const m = /\/([^/]+)\/?$/.exec(s)
  return m ? m[1] : s
}

/**
 * @description 从 location 链接提取无版本 arXiv ID（落地页与 PDF 链接均识别）。
 * @param locations OpenAlex location 列表（含 primary_location 与 locations 段）。
 * @returns 首个命中的 arXiv ID；无命中返回 null。
 */
function arxivFromLocations(locations: Record<string, unknown>[]): string | null {
  for (const loc of locations) {
    for (const key of ['landing_page_url', 'pdf_url']) {
      const url = loc[key]
      if (typeof url !== 'string')
        continue
      const m = /arxiv\.org\/(?:abs|pdf)\/([^?#]+)/i.exec(url)
      if (!m)
        continue
      const id = m[1]
        .replace(/\.pdf$/i, '')
        .replace(/\/+$/, '')
        .replace(/v\d+$/i, '')
        .trim()
      if (id)
        return id
    }
  }
  return null
}

/**
 * 组装 filter 参数：非 all 条件行按字段映射（逗号 = AND），日期区间映射 from/to_publication_date。
 * @description 词文中的逗号会截断过滤器值，替换为空格防串键；分类多选与 unsupported 字段无对应过滤器，跳过。
 * @param f 结构化筛选。
 * @param caps 源能力描述（字段执行方式）。
 * @returns filter 参数值（无过滤条件返回 null）。
 */
function buildFilter(f: SearchFilters | undefined, caps: SearchSourceCapabilities): string | null {
  const parts: string[] = []
  for (const c of f?.conditions ?? []) {
    const t = c.text.trim()
    if (!t || c.field === 'all' || !sourceSupportsField(caps, c.field))
      continue
    parts.push(`${FIELD_FILTER[c.field]}:${t.replace(/,/g, ' ')}`)
  }
  if ((f?.dateFrom || f?.dateTo) && caps.dateRange.level !== 'unsupported') {
    if (f.dateFrom)
      parts.push(`from_publication_date:${f.dateFrom}`)
    if (f.dateTo)
      parts.push(`to_publication_date:${f.dateTo}`)
  }
  return parts.length
    ? parts.join(',')
    : null
}

/**
 * 组装 search 参数：词与 all 条件行合并（空格连接，近似 AND）。
 * @description search 参数激活 relevance_score 排序；行间算符 OR/ANDNOT 在 OpenAlex 无对应语法，降级合并。
 * @param query 关键词。
 * @param f 结构化筛选。
 * @param caps 源能力描述（all 字段执行方式）。
 * @returns search 参数值（无词返回 null）。
 */
function buildSearch(query: string, f: SearchFilters | undefined, caps: SearchSourceCapabilities): string | null {
  const allConds = (f?.conditions ?? []).filter(c => c.field === 'all' && sourceSupportsField(caps, c.field))
  const words = [
    query.trim(),
    ...allConds.map(c => c.text.trim()),
  ]
    .filter(Boolean)
    .map(s => s.replace(/,/g, ' '))
  return words.length
    ? words.join(' ')
    : null
}

/**
 * @description 排序键 → OpenAlex sort 值；relevance_score 必须有 search 参数激活，无词时退出版本日期倒序；不支持的排序键退回相关度。
 * @param sort 排序键。
 * @param hasSearch 是否存在 search 参数。
 * @param caps 源能力描述（排序执行方式）。
 * @returns OpenAlex sort 参数值。
 */
function sortValue(sort: SearchSort | undefined, hasSearch: boolean, caps: SearchSourceCapabilities): string {
  if (sort === 'submittedDesc' && sourceSupportsSort(caps, sort))
    return 'publication_date:desc'
  if (sort === 'relevance' && hasSearch)
    return 'relevance_score:desc'
  return hasSearch ? 'relevance_score:desc' : 'publication_date:desc'
}

export class OpenAlexSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.openalex

  constructor(private apiKey: string | null) {}

  id(): string {
    return 'openalex'
  }

  async search(
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const caps = this.capabilities
    const search = buildSearch(query, filters, caps)
    const filter = buildFilter(filters, caps)
    if (!search && !filter)
      throw new Error('请输入搜索关键词')
    const u = new URL('https://api.openalex.org/works')
    if (search)
      u.searchParams.set('search', search)
    if (filter)
      u.searchParams.set('filter', filter)
    u.searchParams.set(
      'select',
      'display_name,authorships,publication_year,doi,ids,primary_location,locations,abstract_inverted_index,cited_by_count,biblio',
    )
    u.searchParams.set('per-page', String(Math.min(Math.max(1, limit), 100)))
    // cursor 翻页（无 Key 仅首页可取，续页返回 401）；首页 cursor=*
    u.searchParams.set('cursor', cursor || '*')
    u.searchParams.set('sort', sortValue(filters?.sort, !!search, caps))
    u.searchParams.set('mailto', CONTACT_EMAIL)
    const key = this.apiKey?.trim()
    if (key)
      u.searchParams.set('api_key', key)
    const v = (await getJson(u.toString(), signal)) as Record<string, unknown>
    const meta = (v.meta ?? {}) as Record<string, unknown>
    const next = typeof meta.next_cursor === 'string'
      ? meta.next_cursor
      : null
    const raw = (v.results ?? []) as Record<string, unknown>[]
    const items: SearchItem[] = []
    for (const w of raw) {
      const title = String(w.display_name ?? '').trim()
      if (!title)
        continue
      const authors = ((w.authorships ?? []) as Record<string, unknown>[]).map(
        a =>
          String(
            ((a.author ?? {}) as Record<string, unknown>).display_name ?? '',
          ),
      )
      const ids = (w.ids ?? {}) as Record<string, unknown>
      const doiRaw
        = (typeof w.doi === 'string'
          ? w.doi
          : null)
        ?? (typeof ids.doi === 'string'
          ? ids.doi
          : null)
      const doi = doiRaw
        ? doiRaw.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
        : null
      const loc = (w.primary_location ?? {}) as Record<string, unknown>
      const locations = [
        loc,
        ...(((w.locations ?? []) as Record<string, unknown>[]) ?? []),
      ]
      const src = (loc.source ?? {}) as Record<string, unknown>
      const url
        = (typeof loc.landing_page_url === 'string'
          ? loc.landing_page_url
          : null)
        ?? (doi
          ? `https://doi.org/${doi}`
          : null)
      const biblio = (w.biblio ?? {}) as Record<string, unknown>
      const first = typeof biblio.first_page === 'string'
        ? biblio.first_page
        : null
      const last = typeof biblio.last_page === 'string'
        ? biblio.last_page
        : null
      items.push({
        title,
        authors,
        year: typeof w.publication_year === 'number'
          ? w.publication_year
          : null,
        venue: typeof src.display_name === 'string'
          ? src.display_name
          : null,
        abstract: rebuildAbstract(w),
        doi,
        arxiv_id: arxivFromLocations(locations),
        pmid: idTail(ids.pmid),
        cited_by: typeof w.cited_by_count === 'number'
          ? w.cited_by_count
          : null,
        volume: typeof biblio.volume === 'string' && biblio.volume
          ? biblio.volume
          : null,
        issue: typeof biblio.issue === 'string' && biblio.issue
          ? biblio.issue
          : null,
        pages: first
          ? (last && last !== first
              ? `${first}-${last}`
              : first)
          : null,
        url,
      })
    }
    // 续页以 API 的 next_cursor 为准；空页或游标原地不动时不生成续页（防不前进的分页）
    const has_more = !!next && next !== cursor && raw.length > 0
    return {
      source: 'openalex',
      items,
      has_more,
      next: has_more ? next : null,
    }
  }
}
