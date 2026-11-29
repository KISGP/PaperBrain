import type { PaperMeta } from '@shared/types'
import { appFetch } from '../../../infra/proxy'

/**
 * @description OpenReview 论坛页或 PDF 页解析后的规范入口。
 */
export interface OpenReviewTarget {
  id: string
  url: string
}

/**
 * @description 从受支持的 OpenReview 链接提取 note ID，并生成规范论坛页链接。
 * @param rawUrl 用户输入的网页 URL。
 * @returns 支持的论坛页或 PDF 页目标；其他网站与路径返回 null。
 * @remarks OpenReview 域名下的受支持路径若缺少有效 id 会抛出输入错误。
 */
export function parseOpenReviewUrl(rawUrl: string): OpenReviewTarget | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  }
  catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host !== 'openreview.net' && host !== 'www.openreview.net')
    return null
  const path = url.pathname.replace(/\/+$/, '')
  if (path !== '/forum' && path !== '/pdf')
    return null
  const id = url.searchParams.get('id')?.trim() ?? ''
  if (!/^[\w-]+$/.test(id)) {
    throw new Error('OpenReview 链接缺少有效的 id 参数')
  }
  return {
    id,
    url: `https://openreview.net/forum?id=${encodeURIComponent(id)}`,
  }
}

/**
 * @description 通过 OpenReview API v2 读取公开 note，并映射为网页入库表单元数据。
 * @param target 已校验的 OpenReview note 目标。
 * @param signal 整次抓取的取消信号。
 * @returns 标题、摘要、作者、venue 和规范论坛页 URL。
 * @remarks 请求不携带账户凭据；API 挑战或匿名访问被拒绝时明确失败。
 */
export async function fetchOpenReviewMetadata(
  target: OpenReviewTarget,
  signal: AbortSignal,
): Promise<PaperMeta> {
  const response = await appFetch('https://api2.openreview.net/notes/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'accept': 'application/json' },
    body: JSON.stringify({
      ids: [target.id],
      source: 'forum',
    }),
    signal,
  })
  if (response.status === 403) {
    throw new Error('OpenReview API 拒绝匿名访问（HTTP 403），可能触发了验证')
  }
  if (response.status === 401) {
    throw new Error('OpenReview API 要求账户认证；当前请求未携带账户凭据')
  }
  if (!response.ok)
    throw new Error(`OpenReview API 请求失败（HTTP ${response.status}）`)

  let payload: unknown
  try {
    payload = JSON.parse(await response.text()) as unknown
  }
  catch {
    throw new Error('OpenReview API 未返回有效 JSON，可能触发了验证页面')
  }
  return mapOpenReviewResponse(payload, target)
}

/**
 * @description 解析对象值；非对象输入返回空对象。
 * @param value 未知输入。
 * @returns 可安全读取的字符串键对象。
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * @description 读取 OpenReview 内容字段的 value；兼容已展开的纯值。
 * @param content note 的 content 对象。
 * @param key 字段名。
 * @returns 字段值或 undefined。
 */
function contentValue(content: Record<string, unknown>, key: string): unknown {
  const raw = content[key]
  const field = asRecord(raw)
  return Object.hasOwn(field, 'value')
    ? field.value
    : raw
}

/**
 * @description 从未知值中提取非空字符串并折叠空白。
 * @param value 字段值。
 * @returns 清理后的字符串；非字符串或空字符串返回空值。
 */
function cleanText(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim()
    : ''
}

/**
 * @description 解析 BibTeX 单条记录中的简单字段值。
 * @param bibtex BibTeX 文本。
 * @returns 小写字段名到原始字段值的映射。
 * @remarks 支持 OpenReview 记录使用的花括号、引号和普通字面量字段。
 */
function parseBibtexFields(bibtex: string): Map<string, string> {
  const start = /@[\w-]+\s*([({])/.exec(bibtex)
  if (!start)
    return new Map()
  const close = start[1] === '{'
    ? '}'
    : ')'
  const openIndex = start.index + start[0].length - 1
  let index = openIndex + 1
  let depth = 0
  let quoted = false
  let comma = -1
  for (; index < bibtex.length; index += 1) {
    const char = bibtex[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '"' && depth === 0) {
      quoted = !quoted
    }
    else if (!quoted && char === '{') {
      depth += 1
    }
    else if (!quoted && char === '}') {
      depth = Math.max(0, depth - 1)
    }
    else if (!quoted && depth === 0 && char === ',') {
      comma = index
      break
    }
    if (!quoted && depth === 0 && char === close)
      return new Map()
  }
  if (comma < 0)
    return new Map()
  index = comma + 1
  const fields = new Map<string, string>()
  while (index < bibtex.length) {
    while (index < bibtex.length && /[\s,]/.test(bibtex[index])) index += 1
    if (index >= bibtex.length || bibtex[index] === close)
      break
    const keyStart = index
    while (index < bibtex.length && /[\w:-]/.test(bibtex[index]))
      index += 1
    const key = bibtex.slice(keyStart, index).toLowerCase()
    while (index < bibtex.length && /\s/.test(bibtex[index])) index += 1
    if (!key || bibtex[index] !== '=') {
      while (
        index < bibtex.length
        && bibtex[index] !== ','
        && bibtex[index] !== close
      ) {
        index += 1
      }
      continue
    }
    index += 1
    while (index < bibtex.length && /\s/.test(bibtex[index])) index += 1
    const opener = bibtex[index]
    let value = ''
    if (opener === '{' || opener === '"') {
      const valueStart = index + 1
      let nested = opener === '{'
        ? 1
        : 0
      index += 1
      while (index < bibtex.length) {
        const char = bibtex[index]
        if (char === '\\') {
          index += 2
          continue
        }
        if (opener === '{' && char === '{')
          nested += 1
        else if (opener === '{' && char === '}')
          nested -= 1
        else if (opener === '"' && char === '"')
          break
        if (opener === '{' && nested === 0)
          break
        index += 1
      }
      value = bibtex.slice(valueStart, index)
      index += 1
    }
    else {
      const valueStart = index
      while (
        index < bibtex.length
        && bibtex[index] !== ','
        && bibtex[index] !== close
      ) {
        index += 1
      }
      value = bibtex.slice(valueStart, index).trim()
    }
    fields.set(key, value)
    while (
      index < bibtex.length
      && bibtex[index] !== ','
      && bibtex[index] !== close
    ) {
      index += 1
    }
    if (bibtex[index] === ',')
      index += 1
  }
  return fields
}

/**
 * @description 清理 BibTeX 字面量中用于分组和转义的常见标记。
 * @param value BibTeX 字段值。
 * @returns 可展示的纯文本。
 */
function cleanBibtexText(value: string): string {
  return value
    .replace(/\\([#%&_{}])/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @description 按 BibTeX 的顶层 and 分隔符拆分作者，保留花括号内的 and。
 * @param value BibTeX author 字段。
 * @returns 清理后的作者名列表，匿名占位名会被移除。
 */
function parseBibtexAuthors(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '{') {
      depth += 1
    }
    else if (char === '}') {
      depth = Math.max(0, depth - 1)
    }
    else if (depth === 0 && /^\s+and\s+/i.test(value.slice(index))) {
      parts.push(value.slice(start, index))
      const separator = /^\s+and\s+/i.exec(value.slice(index))
      index += (separator?.[0].length ?? 0) - 1
      start = index + 1
    }
  }
  if (start < value.length)
    parts.push(value.slice(start))
  return parts
    .map(cleanBibtexText)
    .filter(name => name && name.toLowerCase() !== 'anonymous')
}

/**
 * @description 解析 OpenReview note 搜索结果并生成表单元数据。
 * @param payload API 返回的 JSON 值。
 * @param target 已校验的 OpenReview note 目标。
 * @returns 论文元数据。
 * @throws 搜索无匹配记录、记录 ID 不符或标题缺失时抛错。
 */
function mapOpenReviewResponse(
  payload: unknown,
  target: OpenReviewTarget,
): PaperMeta {
  const notes = asRecord(payload).notes
  if (!Array.isArray(notes))
    throw new TypeError('OpenReview API 响应缺少 note 列表')
  const noteRecords = notes.map(asRecord)
  const note = noteRecords.find(item => item.id === target.id)
  if (!note) {
    if (noteRecords.length)
      throw new Error('OpenReview API 返回的记录 ID 与链接不一致')
    throw new Error(
      'OpenReview API v2 未返回该记录，可能是旧版 API 记录或匿名不可见',
    )
  }

  const content = asRecord(note.content)
  const bibtex = cleanText(contentValue(content, '_bibtex'))
  const bibFields = parseBibtexFields(bibtex)
  const title
    = cleanText(contentValue(content, 'title'))
      || cleanBibtexText(bibFields.get('title') ?? '')
  if (!title)
    throw new Error('OpenReview 页面未解析出文献标题')

  const structuredAuthors = contentValue(content, 'authors')
  const authorValues = Array.isArray(structuredAuthors)
    ? structuredAuthors
    : typeof structuredAuthors === 'string'
      ? [structuredAuthors]
      : []
  const authors = authorValues
    .map(cleanText)
    .filter(name => name && name.toLowerCase() !== 'anonymous')
  const bibAuthors = authors.length
    ? []
    : parseBibtexAuthors(bibFields.get('author') ?? '')
  const abstract
    = cleanText(contentValue(content, 'abstract'))
      || cleanBibtexText(bibFields.get('abstract') ?? '')
  const venue
    = cleanText(contentValue(content, 'venue'))
      || cleanBibtexText(
        bibFields.get('booktitle') ?? bibFields.get('journal') ?? '',
      )
  const meta: PaperMeta = {
    title,
    abstract,
    authors: authors.length ? authors : bibAuthors,
    venue: venue || undefined,
    url: target.url,
  }

  return meta
}
