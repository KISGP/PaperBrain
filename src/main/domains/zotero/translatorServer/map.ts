// Zotero item → PaperMeta：按论文类白名单校验后映射表单槽位；PDF 直链仅透传供下载，不落库。
import type { CaptureAttachment, PaperMeta } from '@shared/types'
import { normalizeDoi } from '@shared/arxiv/domain'

/**
 * @description Zotero creator 条目（单字段 name 或 first/last 二选一）。
 */
interface ZoteroCreator {
  creatorType?: string
  firstName?: string
  lastName?: string
  name?: string
}

/**
 * @description 可入库的文献类型；其余类型（网页、新闻、博客等）直接拒绝。
 */
const PAPER_ITEM_TYPES = new Set([
  'journalArticle',
  'conferencePaper',
  'preprint',
  'book',
  'bookSection',
  'report',
  'thesis',
])

/**
 * @description 取字符串字段并 trim（非字符串视为空）。
 */
function str(v: unknown): string {
  return typeof v === 'string'
    ? v.trim()
    : ''
}

/**
 * @description 解析 Zotero 日期字段（"2020" / "2020-05" / "2020-05-01"，可带尾随原文；0 视为缺项）。
 * @param date 原始日期字符串。
 * @returns 年 / 月 / 日（缺项为 null）。
 */
function parseDate(date: string): { year: number | null, month: number | null, day: number | null } {
  const m = /^(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?/.exec(date)
  if (!m)
    return { year: null, month: null, day: null }
  const year = Number(m[1])
  const month = m[2]
    ? Number(m[2])
    : 0
  const day = m[3]
    ? Number(m[3])
    : 0
  return {
    year: year > 0
      ? year
      : null,
    month: month >= 1 && month <= 12
      ? month
      : null,
    day: day >= 1 && day <= 31
      ? day
      : null,
  }
}

/**
 * @description creator → 展示名（单字段 name 优先，否则 first + last 拼接）。
 */
function creatorName(c: ZoteroCreator): string {
  const single = str(c.name)
  if (single)
    return single
  return [
    str(c.firstName),
    str(c.lastName),
  ].filter(Boolean).join(' ')
}

/**
 * @description 把翻译器产出的 Zotero item 映射为入库元数据。
 * @param item /web 返回的单条 Zotero item。
 * @param fallbackUrl 抓取时的页面链接（item 未带 url 时兜底）。
 * @returns PaperMeta 槽位字段 + pdfUrl（PDF 直链，仅本次下载用）+ attachments（附件清单，展示用）。
 * @throws 非论文类 itemType 或标题缺失时抛错。
 * @remarks 作者按 creatorType=author 优先、无作者型时取全部；venue 按出版类型字段逐级降级。
 */
export function mapZoteroItem(
  item: Record<string, unknown>,
  fallbackUrl: string,
): PaperMeta & { pdfUrl?: string, attachments?: CaptureAttachment[] } {
  const itemType = str(item.itemType)
  if (!PAPER_ITEM_TYPES.has(itemType)) {
    throw new Error(`该页面不是论文类文献（${itemType || '未知类型'}），暂不支持入库`)
  }

  const title = str(item.title)
  if (!title)
    throw new Error('该页面未解析出文献标题')

  const creators = Array.isArray(item.creators)
    ? (item.creators as ZoteroCreator[])
    : []
  const authorCreators = creators.filter(c => (c.creatorType ?? 'author') === 'author')
  const authors = (authorCreators.length ? authorCreators : creators).map(creatorName).filter(Boolean)

  const venue
    = str(item.publicationTitle)
      || str(item.proceedingsTitle)
      || str(item.conferenceName)
      || str(item.bookTitle)
      || str(item.university)
      || str(item.institution)
      || str(item.publisher)

  const abstract = str(item.abstractNote)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')

  const doiRaw = str(item.DOI)
  const doi = doiRaw
    ? normalizeDoi(doiRaw) || doiRaw
    : ''

  const attachments = Array.isArray(item.attachments)
    ? (item.attachments as Array<Record<string, unknown>>)
    : []
  const pdf
    = attachments.find(a => str(a.mimeType).toLowerCase() === 'application/pdf')
      ?? attachments.find(a => /\.pdf(?:\?|$)/i.test(str(a.url)))
  const pdfUrl = pdf
    ? str(pdf.url)
    : ''
  const attachmentList: CaptureAttachment[] = attachments
    .filter(a => str(a.url))
    .map(a => ({
      title: str(a.title),
      mimeType: str(a.mimeType),
    }))

  const date = parseDate(str(item.date))
  const meta: PaperMeta & { pdfUrl?: string, attachments?: CaptureAttachment[] } = {
    title,
    authors,
    year: date.year,
    month: date.month,
    day: date.day,
    venue: venue || undefined,
    abstract,
    doi: doi || undefined,
    // 抓取页给出的 url 按不可信输入处理：仅收 http(s)，否则回落捕获页地址
    url: /^https?:\/\//i.test(str(item.url))
      ? str(item.url)
      : fallbackUrl,
    volume: str(item.volume) || null,
    issue: str(item.issue) || null,
    pages: str(item.pages) || null,
  }
  if (pdfUrl)
    meta.pdfUrl = pdfUrl
  if (attachmentList.length)
    meta.attachments = attachmentList
  return meta
}
