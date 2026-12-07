/**
 * @description RSS 拉取：经应用统一出口取 feed 文本并解析；整包下载 + 空闲超时 + 大小上限，支持进度回调、ETag/Last-Modified 协商缓存与添加校验用的预读截断。
 */

import type { ParsedFeed } from '@main/domains/rss/feedParser'
import { parseFeedText } from '@main/domains/rss/feedParser'
import { appFetch } from '@main/infra/proxy'
import { scopedUa } from '@shared/lib/userAgent'

/**
 * @description 请求 UA。
 */
const UA = scopedUa('rss')
/**
 * @description 空闲超时：连续该时长无新数据则中止（大源只要持续有数据就不判超时）。
 */
const IDLE_TIMEOUT_MS = 30_000
/**
 * @description 单次下载总时长上限。
 */
const MAX_TOTAL_MS = 10 * 60_000
/**
 * @description 单源内容大小上限（防失控）。
 */
const MAX_BYTES = 50 * 1024 * 1024

/**
 * @description 条目截断方案：条目闭合标签 + 文档收尾标签。
 */
interface TruncationPlan { entryClose: RegExp, closeSuffix: string }

/**
 * @description 依据 feed 根元素判断可否定向截断：Atom(`feed`) 与 RSS 2.0(`rss`+`channel`) 支持，其余（如 RDF）返回 null。
 * @param head 已读缓冲（需包含根元素起始）。
 * @returns 截断方案；不支持时返回 null。
 * @remarks 截断只能收在条目闭合边界，且须补齐根/频道收尾标签才能保持 XML 合法；根元素前允许 XML 声明、DOCTYPE 与注释。
 */
function planTruncation(head: string): TruncationPlan | null {
  let s = head.replace(/^\s+/, '')
  for (;;) {
    if (/^<\?/.test(s)) {
      const i = s.indexOf('?>')
      if (i < 0)
        return null
      s = s.slice(i + 2)
    }
    else if (s.startsWith('<!--')) {
      const i = s.indexOf('-->')
      if (i < 0)
        return null
      s = s.slice(i + 3)
    }
    else if (/^<!DOCTYPE/i.test(s)) {
      const i = s.indexOf('>')
      if (i < 0)
        return null
      s = s.slice(i + 1)
    }
    else {
      break
    }
    s = s.replace(/^\s+/, '')
  }
  const m = /<((?:[A-Z_][\w.-]*:)?(feed|rss|RDF))\b/i.exec(s)
  if (!m)
    return null
  const qname = m[1]
  const name = m[2].toLowerCase()
  if (name === 'feed') {
    return { entryClose: /<\/(?:[A-Z_][\w.-]*:)?entry\s*>/gi, closeSuffix: `</${qname}>` }
  }
  if (name === 'rss') {
    if (!/<(?:[A-Z_][\w.-]*:)?channel\b/i.test(head))
      return null
    return { entryClose: /<\/(?:[A-Z_][\w.-]*:)?item\s*>/gi, closeSuffix: `</channel></${qname}>` }
  }
  return null
}

/**
 * @description 在缓冲文本中数到第 limit 个条目闭合标签（CDATA 区间内的不计），返回其后一位的下标。
 * @param buf 已读文本。
 * @param re 条目闭合标签正则（带 g）。
 * @param limit 需要的条目数。
 * @returns 第 limit 个闭合标签之后的截断位置；不足则 null。
 */
function findEntryCut(buf: string, re: RegExp, limit: number): number | null {
  // CDATA 区间 [start, end)：正文数据里可能出现闭合标签字样，区内命中不计数，避免截进数据中间
  const ranges: Array<[number, number]> = []
  let from = 0
  for (;;) {
    const open = buf.indexOf('<![CDATA[', from)
    if (open < 0)
      break
    const close = buf.indexOf(']]>', open + 9)
    if (close < 0) {
      ranges.push([open, buf.length])
      break
    }
    ranges.push([open, close + 3])
    from = close + 3
  }
  re.lastIndex = 0
  let n = 0
  let ci = 0
  let m: RegExpExecArray | null
  for (;;) {
    m = re.exec(buf)
    if (m === null)
      break
    while (ci < ranges.length && ranges[ci][1] <= m.index) ci += 1
    const inside = ci < ranges.length && m.index >= ranges[ci][0]
    if (!inside) {
      n += 1
      if (n >= limit)
        return m.index + m[0].length
    }
    if (m.index === re.lastIndex)
      re.lastIndex += 1
  }
  return null
}

/**
 * @description 读 feed 响应体：缺省整包读取；给定 prefetchEntries 时按条目边界预读，读够即中止下载并补齐合法收尾。
 * @param res 响应（body 为可读流）。
 * @param opts.prefetchEntries 预读条目数上限（读够即断；缺省不截断，整包读取）。
 * @param opts.onProgress 已读字节数 / 总字节数（无 Content-Length 时总数为 null）回调。
 * @returns 供解析的 feed XML（可能为按条目截断的子集）。
 * @remarks 累计字节超过 MAX_BYTES 抛错；结构不支持或流提前结束时返回全文。
 */
async function readFeedText(
  res: Response,
  opts: { prefetchEntries?: number, onProgress?: (loaded: number, total: number | null) => void },
): Promise<string> {
  const cl = res.headers.get('content-length')
  const clNum = cl
    ? Number(cl)
    : NaN
  const total = Number.isFinite(clNum)
    ? clNum
    : null
  const body = res.body
  if (!body) {
    const text = await res.text()
    opts.onProgress?.(text.length, total)
    return text
  }
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  const prefetch = opts.prefetchEntries
  let buf = ''
  let loaded = 0
  let plan: TruncationPlan | null = null
  let planned = false
  try {
    for (;;) {
      const { done, value } = await reader.read() as { done: boolean, value?: Uint8Array }
      if (done || !value)
        break
      loaded += value.length
      if (loaded > MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`内容超过 ${Math.round(MAX_BYTES / 1024 / 1024)}MB 上限`)
      }
      buf += decoder.decode(value, { stream: true })
      opts.onProgress?.(loaded, total)
      if (prefetch !== undefined) {
        if (!planned && buf.length >= 512) {
          plan = planTruncation(buf)
          planned = true
        }
        if (plan) {
          const cut = findEntryCut(buf, plan.entryClose, prefetch)
          if (cut !== null) {
            await reader.cancel().catch(() => undefined)
            return buf.slice(0, cut) + plan.closeSuffix
          }
        }
      }
    }
    return buf + decoder.decode()
  }
  finally {
    try {
      reader.releaseLock()
    }
    catch {
      /* 已取消或已释放 */
    }
  }
}

/**
 * @description fetchFeed 结果：304 命中协商缓存时无内容；否则带解析结果与本次响应校验器。
 */
export type FetchedFeed
  = | { notModified: true }
    | { notModified: false, feed: ParsedFeed, etag: string | null, lastModified: string | null }

/**
 * @description 拉取并解析一个 feed：遵守应用级代理，空闲超时 + 大小上限兜底，下载过程中回调进度。
 *   传入 etag/lastModified 时发送协商缓存头，服务器返回 304 直接判定无更新。
 * @param url feed 地址（http(s)）。
 * @param opts.prefetchEntries 预读条目数上限（添加校验传 1，拿到首条即返回；缺省整包解析全部条目）。
 * @param opts.onProgress 下载进度回调（已读字节 / 总字节，无 Content-Length 时总数为 null）。
 * @param opts.etag 上次响应的 ETag（If-None-Match）。
 * @param opts.lastModified 上次响应的 Last-Modified（If-Modified-Since）。
 * @returns 304 命中返回 notModified；否则返回解析结果与本次响应校验器。
 * @remarks HTTP 非 2xx（304 除外）、超时、超大小上限或解析失败均抛错，由调用方转换为源级 lastError。
 */
export async function fetchFeed(
  url: string,
  opts?: {
    prefetchEntries?: number
    onProgress?: (loaded: number, total: number | null) => void
    etag?: string | null
    lastModified?: string | null
  },
): Promise<FetchedFeed> {
  const controller = new AbortController()
  const start = Date.now()
  let idle = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS)
  const onChunk = (loaded: number, total: number | null) => {
    clearTimeout(idle)
    if (Date.now() - start > MAX_TOTAL_MS) {
      controller.abort()
      return
    }
    idle = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS)
    opts?.onProgress?.(loaded, total)
  }
  try {
    const headers: Record<string, string> = { 'user-agent': UA }
    if (opts?.etag)
      headers['if-none-match'] = opts.etag
    if (opts?.lastModified)
      headers['if-modified-since'] = opts.lastModified
    const res = await appFetch(url, { headers, signal: controller.signal })
    if (res.status === 304)
      return { notModified: true }
    if (!res.ok)
      throw new Error(`HTTP ${res.status}`)
    const xml = await readFeedText(res, { prefetchEntries: opts?.prefetchEntries, onProgress: onChunk })
    const feed = await parseFeedText(xml)
    return {
      notModified: false,
      feed,
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
    }
  }
  catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      throw new Error('拉取超时（源较大或网络较慢）')
    }
    throw e
  }
  finally {
    clearTimeout(idle)
  }
}
