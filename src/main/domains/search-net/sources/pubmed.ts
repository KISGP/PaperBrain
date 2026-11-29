import type { SearchField } from '@shared/arxiv/domain'
import type { SearchSourceCapabilities } from '@shared/search-net/capabilities'
// PubMed（NCBI E-utilities）：esearch（字段标签/布尔算符/日期区间）+ efetch 摘要 XML 两步。
// 分类多选在 PubMed 无对应语法；行间算符 AND/OR/ANDNOT 映射 AND/OR/NOT（PubMed 原生布尔）。
import type { SearchFilters, SearchItem, SearchPage, SearchSource } from '../types'
import {
  SEARCH_CAPABILITIES,

  sourceSupportsField,
  sourceSupportsSort,
} from '@shared/search-net/capabilities'
import { getText } from '../types'

interface RawArticle {
  title: string
  venue: string
  year?: number | null
  volume?: string | null
  issue?: string | null
  pages?: string | null
  abstractParts: string[]
  authors: string[]
  doi?: string | null
  pmid?: string | null
}

/**
 * @description XML 实体通用解码：常用命名实体 + 数字/十六进制引用（efetch 输出含 &#x2013; 等形态，
 *  只解 lt/gt/amp 会让非 ASCII 连字符、引号实体原样进标题并污染聚合去重键）。
 */
function decodeEntities(s: string): string {
  const NAMED: Record<string, string> = {
    lt: '<',
    gt: '>',
    amp: '&',
    quot: '"',
    apos: '\'',
    nbsp: '\u00A0',
  }
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole: string, body: string) => {
    if (body.startsWith('#')) {
      const code
        = body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF
        ? String.fromCodePoint(code)
        : whole
    }
    return NAMED[body] ?? whole
  })
}

/**
 * @description efetch XML → RawArticle 列表：栈 + 单捕获槽事件流状态机。
 *  ArticleTitle/AbstractText 内含子标签，靠捕获深度收集全部文本；栈限定条件避开
 *  History 下的 PubMedPubDate 与 ReferenceList 里的同名标签。
 */
function parsePubmedXml(text: string): RawArticle[] {
  type Cap
    = | 'title' | 'venue' | 'year' | 'medlineYear' | 'abstract'
      | 'collectiveName' | 'lastName' | 'initials' | 'doi' | 'pmid'
      | 'volume' | 'issue' | 'pages'

  const arts: RawArticle[] = []
  let cur: RawArticle = {
    title: '',
    venue: '',
    year: null,
    volume: null,
    issue: null,
    pages: null,
    abstractParts: [],
    authors: [],
    doi: null,
    pmid: null,
  }
  const stack: string[] = []
  let cap: { field: Cap, depth: number } | null = null
  let buf = ''
  let abLabel: string | null = null
  let lastName = ''
  let initials = ''

  const inStack = (n: string) => stack.includes(n)
  // 事件流：用轻量正则流解析（注释优先吞掉/标签/文本/CDATA），语义与 quick-xml 状态机一致
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- 手写 HTML 分词器,输入为响应体截断文本,模式无嵌套量词
  const re = /<!--[\s\S]*?-->|<([^!?>/]+)([^>]*)>|<\/([^>]+)>|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g
  let m: RegExpExecArray | null
  for (;;) {
    m = re.exec(text)
    if (!m)
      break
    if (m[1] !== undefined) {
      // 开始标签；自闭合（<Foo/>）不压栈——压了永远等不到配对出栈，后续 depth 对齐全错位
      const name = m[1].trim()
      const attrs = m[2] ?? ''
      if (attrs.trim().endsWith('/')) {
        continue
      }
      stack.push(name)
      if (!cap && inStack('PubmedArticle')) {
        const depth = stack.length
        const attr = (n: string): string | null => {
          const a = attrs.match(new RegExp(`${n}="([^"]*)"`))
          return a ? a[1] : null
        }
        if (name === 'ArticleTitle') {
          cap = { field: 'title', depth }
        }
        else if (name === 'ISOAbbreviation' && inStack('Journal')) {
          cap = { field: 'venue', depth }
        }
        else if (name === 'Year' && inStack('PubDate')) {
          cap = { field: 'year', depth }
        }
        else if (name === 'MedlineDate' && inStack('PubDate') && cur.year == null) {
          cap = { field: 'medlineYear', depth }
        }
        else if (name === 'AbstractText' && inStack('Abstract')) {
          abLabel = attr('Label')
          cap = { field: 'abstract', depth }
        }
        else if (name === 'CollectiveName' && inStack('AuthorList') && !inStack('ReferenceList')) {
          cap = { field: 'collectiveName', depth }
        }
        else if (name === 'LastName' && inStack('AuthorList') && !inStack('ReferenceList')) {
          cap = { field: 'lastName', depth }
        }
        else if (name === 'Initials' && inStack('AuthorList') && !inStack('ReferenceList')) {
          cap = { field: 'initials', depth }
        }
        else if (name === 'ArticleId' && inStack('PubmedData')) {
          const ty = attr('IdType') ?? ''
          if (ty === 'doi')
            cap = { field: 'doi', depth }
          else if (ty === 'pubmed')
            cap = { field: 'pmid', depth }
        }
        else if (
          name === 'PMID'
          && inStack('MedlineCitation')
          && !inStack('ReferenceList')
          && cur.pmid == null
        ) {
          cap = { field: 'pmid', depth }
        }
        else if (name === 'Volume' && inStack('JournalIssue') && !inStack('ReferenceList') && cur.volume == null) {
          cap = { field: 'volume', depth }
        }
        else if (name === 'Issue' && inStack('JournalIssue') && !inStack('ReferenceList') && cur.issue == null) {
          cap = { field: 'issue', depth }
        }
        else if (
          name === 'MedlinePgn'
          && inStack('Pagination')
          && !inStack('ReferenceList')
          && cur.pages == null
        ) {
          cap = { field: 'pages', depth }
        }
      }
    }
    else if (m[3] !== undefined) {
      // 结束标签
      const name = m[3].trim()
      if (cap && stack.length === cap.depth) {
        const { field, depth } = cap
        cap = null
        const t = buf
        buf = ''
        switch (field) {
          case 'title':
            cur.title = t
            break
          case 'venue':
            cur.venue = t
            break
          case 'year':
            cur.year = Number(t.trim()) || null
            break
          case 'medlineYear': {
            const y = t.trim().slice(0, 4)
            cur.year = /^\d{4}$/.test(y)
              ? Number(y)
              : null
            break
          }
          case 'abstract': {
            const seg = abLabel
              ? `${abLabel}: ${t}`
              : t
            abLabel = null
            if (seg.trim())
              cur.abstractParts.push(seg)
            break
          }
          case 'collectiveName':
            if (t.trim())
              cur.authors.push(t)
            break
          case 'lastName':
            lastName = t
            break
          case 'initials':
            initials = t
            break
          case 'doi':
            if (t.trim() && !cur.doi)
              cur.doi = t.trim()
            break
          case 'pmid':
            if (t.trim() && !cur.pmid)
              cur.pmid = t.trim()
            break
          case 'volume':
            if (t.trim() && !cur.volume)
              cur.volume = t.trim()
            break
          case 'issue':
            if (t.trim() && !cur.issue)
              cur.issue = t.trim()
            break
          case 'pages':
            if (t.trim() && !cur.pages)
              cur.pages = t.trim()
            break
        }
        void depth
      }
      if (name === 'Author' && inStack('AuthorList') && !inStack('ReferenceList')) {
        const full = `${lastName} ${initials}`.trim()
        if (full)
          cur.authors.push(full)
        lastName = ''
        initials = ''
      }
      if (name === 'PubmedArticle') {
        arts.push(cur)
        cur = {
          title: '',
          venue: '',
          year: null,
          volume: null,
          issue: null,
          pages: null,
          abstractParts: [],
          authors: [],
          doi: null,
          pmid: null,
        }
      }
      stack.pop()
    }
    else if (m[4] !== undefined) {
      if (cap)
        buf += m[4] // CDATA
    }
    else if (m[5] !== undefined) {
      if (cap)
        buf += decodeEntities(m[5])
    }
  }
  return arts
}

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
 * @returns PubMed 词项（如 ti:"foo bar"）。
 */
function fieldTerm(field: SearchField, text: string): string {
  const tag = FIELD_TAG[field] ?? ''
  return /\s/.test(text)
    ? `"${text}"${tag}`
    : `${text}${tag}`
}

/**
 * 组装 esearch term：词与 all 条件行、字段条件行按 op 连接，条件组加括号（与 arXiv 组装同构）。
 * @description 分类多选在 PubMed 无对应语法；不支持字段跳过；无任何条件时返回 null（由调用方以日期区间或报错兜底）。
 * @param query 关键词（可为空串）。
 * @param f 结构化筛选。
 * @param caps 源能力描述（字段执行方式）。
 * @returns PubMed 查询串；无词无条件返回 null。
 */
function buildTerm(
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
 * 日期值 → PubMed 日期（YYYY/MM/DD）。
 * @description 接受 YYYY / YYYY-MM / YYYY-MM-DD；缺省段按端点方向补极值（起始补 01/01、截止补该月末日）。
 * @param value 日期值（undefined = 该端不设界）。
 * @param isEnd true=截止端。
 * @returns 日期串；value 为空返回 null。
 */
function dateValue(value: string | undefined, isEnd: boolean): string | null {
  if (!value)
    return null
  const d = value.replace(/\D/g, '')
  const y = Number(d.slice(0, 4)) || (isEnd ? 9999 : 1)
  const m = Number(d.slice(4, 6)) || (isEnd ? 12 : 1)
  const dayMax = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const day = Number(d.slice(6, 8)) || (isEnd ? dayMax : 1)
  return `${String(y).padStart(4, '0')}/${String(m).padStart(2, '0')}/${String(day).padStart(2, '0')}`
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
    u.searchParams.set('email', 'paperbrain@example.com')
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
    const term = buildTerm(query, filters, caps)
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
    let v: Record<string, unknown>
    try {
      v = JSON.parse(r1.text) as Record<string, unknown>
    }
    catch {
      // 200 体可能是被代理/网关篡改的 HTML，报人话而非裸 SyntaxError
      throw new Error('PubMed 响应不是有效 JSON（可能被代理或网关拦截）')
    }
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
