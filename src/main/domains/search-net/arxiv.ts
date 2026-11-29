import type { SearchField } from '@shared/arxiv/domain'
import type { SearchSourceCapabilities } from '@shared/search-net/capabilities'
// arXiv 域实现：Atom API 检索源、查询组装、feed 解析。
// 域知识（ID 规范/URL/语义表/查询契约类型）在 src/shared/arxiv/。
import type { SearchFilters, SearchItem, SearchPage, SearchSource } from './types'
import { absUrl, idFromAtomUri, SORT_API_MAP } from '@shared/arxiv/domain'
import { SEARCH_CAPABILITIES } from '@shared/search-net/capabilities'
import { getText } from './types'

/**
 * 解析 arXiv Atom feed 文本为条目列表。
 * @description Atom 结构规整，正则逐 entry 提取；ID 经 idFromAtomUri 剥前缀与版本号。
 * 出版日期取 published 的日期部分（丢弃时分秒），更新日期取 updated 的日期部分；期刊出处优先 journal_ref、缺省 arXiv。
 * @param text Atom feed 原文。
 * @returns 条目列表与原始 entry 数（无 title 的 entry 跳过，但计入原始数供分页推进）。
 */
function parseArxivEntries(text: string): { items: SearchItem[], rawCount: number } {
  const items: SearchItem[] = []
  const entries = text.split(/<entry>/).slice(1)
  for (const raw of entries) {
    const block = raw.split('</entry>')[0]
    const tag = (name: string): string => {
      const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))
      return m
        ? m[1].trim()
        : ''
    }
    const title = tag('title').replace(/\s+/g, ' ')
    if (!title)
      continue
    const authors = [
      ...block.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g),
    ].map(
      m => m[1].trim(),
    )
    const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(tag('published'))
    const updated = /^(\d{4}-\d{2}-\d{2})/.exec(tag('updated'))?.[1] ?? null
    const abstractText = tag('summary').replace(/\s+/g, ' ').trim()
    const arxivId = idFromAtomUri(tag('id'))
    const journalRef = tag('arxiv:journal_ref').replace(/\s+/g, ' ')
    let url: string | null = null
    for (const m of block.matchAll(/<link[^>]*href="([^"]+)"[^>]*>/g)) {
      const href = m[1]
      if (m[0].includes('rel="alternate"'))
        url = href
      else if (!url)
        url = href
    }
    if (!url && arxivId)
      url = absUrl(arxivId)
    items.push({
      title,
      authors,
      year: date
        ? Number(date[1])
        : null,
      month: date
        ? Number(date[2])
        : null,
      day: date
        ? Number(date[3])
        : null,
      venue: journalRef || 'arXiv',
      abstract: abstractText,
      doi: tag('arxiv:doi') || null,
      arxiv_id: arxivId,
      cited_by: null,
      comment: tag('arxiv:comment').replace(/\s+/g, ' ') || null,
      url,
      updated_at: updated,
    })
  }
  return { items, rawCount: entries.length }
}

/**
 * @description 字段限定词项：含空白加双引号作短语检索。
 * @param field 字段前缀（all/ti/au/abs/co/jr）。
 * @param text 已剥离内嵌引号的关键词。
 * @returns arXiv 词项（如 ti:"foo bar"）。
 */
function fieldTerm(field: SearchField, text: string): string {
  return /\s/.test(text)
    ? `${field}:"${text}"`
    : `${field}:${text}`
}

/**
 * 组装 search_query：conditions 行间按 op 平铺原生算符，条件组与词项/分类/日期之间 AND，分类多选之间 OR。
 * @description 词含空白时加双引号作短语检索（内嵌引号剥离）；空词条件行跳过、首个生效条件忽略 op；条件组多词项时加括号（防组内 OR/ANDNOT 连接词吞掉组外 AND）；无任何条件时回退全时段 submittedDate（arXiv 对空 search_query 报错）。
 * @param query 关键词（可能为空串=纯筛选检索）。
 * @param f 结构化筛选（各条件映射见 docs/development-guide.md「arXiv 源映射」）。
 * @returns arXiv 原生查询串。
 */
function buildSearchQuery(query: string, f?: SearchFilters): string {
  const parts: string[] = []
  const word = query.replace(/"/g, '')
  if (word)
    parts.push(fieldTerm('all', word))
  const terms: string[] = []
  for (const c of f?.conditions ?? []) {
    const t = c.text.replace(/"/g, '').trim()
    if (!t)
      continue
    terms.push(terms.length === 0
      ? fieldTerm(c.field, t)
      : `${c.op ?? 'AND'} ${fieldTerm(c.field, t)}`)
  }
  if (terms.length === 1)
    parts.push(terms[0])
  else if (terms.length > 1)
    parts.push(`(${terms.join(' ')})`)
  const cats = f?.categories ?? []
  if (cats.length === 1)
    parts.push(`cat:${cats[0]}`)
  else if (cats.length > 1)
    parts.push(`(${cats.map(c => `cat:${c}`).join(' OR ')})`)
  if (f?.dateFrom || f?.dateTo) {
    parts.push(`submittedDate:[${dateBound(f.dateFrom, false)} TO ${dateBound(f.dateTo, true)}]`)
  }
  if (!parts.length)
    parts.push('submittedDate:[000101010000 TO 299912312359]')
  return parts.join(' AND ')
}

/**
 * 日期值 → arXiv submittedDate 端点（YYYYMMDDHHMM）。
 * @description 接受 YYYY / YYYYMM / YYYYMMDD（数字剥离后按段解释）；缺省段按端点方向补极值（起始补 01010000、截止补该月末日 2359），空值用全时段极值端点。
 * @param value 日期值（YYYY-MM-DD 或更短前缀；undefined = 该端不设界）。
 * @param isEnd true=截止端（补该月最大日与 2359），false=起始端（补 01 日与 0000）。
 * @returns 12 位数字端点串。
 */
function dateBound(value: string | undefined, isEnd: boolean): string {
  if (!value)
    return isEnd ? '299912312359' : '000101010000'
  const d = value.replace(/\D/g, '')
  const y = Number(d.slice(0, 4)) || (isEnd ? 2999 : 1)
  const m = Number(d.slice(4, 6)) || (isEnd ? 12 : 1)
  const dayMax = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const day = Number(d.slice(6, 8)) || (isEnd ? dayMax : 1)
  return (
    String(y).padStart(4, '0')
    + String(m).padStart(2, '0')
    + String(day).padStart(2, '0')
    + (isEnd ? '2359' : '0000')
  )
}

export class ArxivSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.arxiv

  id(): string {
    return 'arxiv'
  }

  async search(
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    // 游标 = 数字偏移的串形封装（start=0 起；消费方不感知分页机制）
    const start = Number(cursor ?? 0) || 0
    const u = new URL('https://export.arxiv.org/api/query')
    u.searchParams.set('search_query', buildSearchQuery(query, filters))
    u.searchParams.set('start', String(start))
    u.searchParams.set('max_results', String(limit))
    u.searchParams.set('sortBy', SORT_API_MAP[filters?.sort ?? 'relevance'])
    u.searchParams.set('sortOrder', 'descending')
    const { status, text } = await getText(u.toString(), signal)
    if (status !== 200)
      throw new Error(`arXiv 返回状态 ${status}`)
    const { items, rawCount } = parseArxivEntries(text)
    // 游标按原始 entry 数推进（解析跳过条目不改变 API 分页位置）；
    // 翻页终点以 feed 的 totalResults 为准，缺该字段时退回整页判断；空页不生成游标
    const total = Number(/<opensearch:totalResults[^>]*>([\s\S]*?)<\/opensearch:totalResults>/.exec(text)?.[1])
    const has_more
      = rawCount > 0 && (Number.isFinite(total)
        ? start + rawCount < total
        : rawCount >= limit)
    return {
      source: 'arxiv',
      items,
      has_more,
      next: has_more
        ? String(start + rawCount)
        : null,
    }
  }
}
