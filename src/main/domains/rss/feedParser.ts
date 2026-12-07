/**
 * @description RSS/Atom 解析：包 rss-parser，归一化为内部条目结构。
 */

import Parser from 'rss-parser'

/**
 * @description 归一化后的单条 feed 条目（入库前的中间结构）。
 */
export interface ParsedFeedItem {
  /** 源内稳定标识（item.guid ?? id ?? url ?? 标题+发布时间哈希） */
  guid: string
  title: string
  authors: string[]
  /** 纯文本摘要（HTML 已剥离） */
  summary: string
  url: string
  /** 发布时间（毫秒时间戳字符串；无则 null） */
  publishedAt: string | null
}

/**
 * @description 归一化后的 feed 结果。
 */
export interface ParsedFeed {
  title: string
  items: ParsedFeedItem[]
}

/**
 * @description 自定义字段：非标准 `<authors>`（IEEE 等用分号分隔），另收 Atom 的 id/author。
 */
interface CustomItem { authors?: unknown, id?: string, author?: string }
type CustomFeed = Record<string, unknown>

/**
 * @description 声明抓取 `<authors>` 自定义标签（keepArray 保证多值/单值都归一），其余标准字段交给 rss-parser 默认映射。
 */
const parser = new Parser<CustomFeed, CustomItem>({
  customFields: {
    item: [
      [
        'authors',
        'authors',
        { keepArray: true },
      ],
    ],
  },
})

/**
 * @description 常见命名实体（键小写归一）；未收录实体原样保留。
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
  times: '×',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  plusmn: '±',
}

/**
 * @description 单遍解码 HTML 实体：数字/十六进制实体转码点，命名实体查表（键小写归一）。
 * @remarks 单遍替换保证 `&amp;lt;` 只解一层得 `&lt;`，不产生二次解码；越界或未知实体原样保留。
 */
function decodeEntities(input: string): string {
  return input.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]*));/g, (m, hex, dec, name) => {
    if (hex !== undefined || dec !== undefined) {
      const cp = Number.parseInt(String(hex ?? dec), hex !== undefined
        ? 16
        : 10)
      return cp > 0 && cp <= 0x10FFFF
        ? String.fromCodePoint(cp)
        : m
    }
    return NAMED_ENTITIES[String(name).toLowerCase()] ?? m
  })
}

/**
 * @description 剥离 HTML 标签、解码实体并折叠空白，得到纯文本摘要。
 */
function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @description djb2 字符串哈希（guid 兜底用的稳定短标识）。
 */
function hash(input: string): string {
  let h = 5381
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

/**
 * @description 视作无效文本的占位值（如 IEEE 部分条目的 description 直接写 "null"）。
 */
function isPlaceholder(input: string): boolean {
  const s = input.trim().toLowerCase()
  return s === '' || s === 'null' || s === 'undefined'
}

/**
 * @description 把作者原值归一为名字数组：兼容字符串、数组、xml2js 的 `{_}` 文本节点，按分号拆分并过滤占位值。
 * @param raw 作者原值（来自自定义 `<authors>` 或 creator/author）。
 * @returns 去空白后的作者名数组。
 */
function toAuthors(raw: unknown): string[] {
  const out: string[] = []
  const push = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const part of v.split(';')) {
        const name = part.trim()
        if (name && !isPlaceholder(name))
          out.push(name)
      }
    }
    else if (Array.isArray(v)) {
      for (const x of v) push(x)
    }
    else if (v && typeof v === 'object') {
      const text = (v as { _?: unknown })._
      if (typeof text === 'string')
        push(text)
    }
  }
  push(raw)
  return out
}

/**
 * @description 解析 feed 文本并归一化条目：标题去空白、摘要剥 HTML、作者取名字、发布时间转毫秒串；无标题条目跳过。
 * @param xml feed 原文（RSS/Atom）。
 * @returns 归一化 feed（title 可能为空串）。
 * @remarks 解析失败由 rss-parser 抛出，本函数透传；非标准 `<authors>` 经 customFields 抓取，标准作者为空时回退。
 */
export async function parseFeedText(xml: string): Promise<ParsedFeed> {
  const feed = await parser.parseString(xml)
  const items: ParsedFeedItem[] = []
  for (const it of feed.items) {
    const title = (it.title ?? '').replace(/\s+/g, ' ').trim()
    if (!title)
      continue
    const url = (it.link ?? '').trim()
    const summaryText = stripHtml(it.contentSnippet ?? it.content ?? it.summary ?? '')
    const summary = isPlaceholder(summaryText)
      ? ''
      : summaryText
    let authors = toAuthors(it.authors)
    if (authors.length === 0)
      authors = toAuthors(it.creator ?? it.author ?? '')
    const published = it.isoDate
      ? new Date(it.isoDate)
      : it.pubDate
        ? new Date(it.pubDate)
        : null
    const publishedAt = published && !Number.isNaN(published.getTime())
      ? String(published.getTime())
      : null
    const guid = it.guid || it.id || url || hash(`${title}|${publishedAt ?? ''}`)
    items.push({
      guid,
      title,
      authors,
      summary,
      url,
      publishedAt,
    })
  }
  return {
    title: (feed.title ?? '').trim(),
    items,
  }
}
