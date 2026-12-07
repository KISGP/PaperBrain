/**
 * @description PubMed efetch 摘要 XML 解析：实体解码 + 栈式事件流状态机，随 efetch schema 演化（与检索源适配器分离）。
 */

export interface RawArticle {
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
export function parsePubmedXml(text: string): RawArticle[] {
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
