/**
 * @description 聚合身份键：把各源标识归一为强键（DOI / arXiv / PMID）与弱键（标题）。
 * 强键优先匹配；标题仅在作者或年份可确认时参与合并。
 */

import { type SearchItem } from '@shared/search/net/types'

/**
 * @description 文本折叠：NFKC 归一、小写、连续空白归一。
 * @param raw 原始文本（任意类型按字符串处理）。
 * @returns 折叠后的文本。
 */
function foldText(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @description 去除尾随标点（DOI 常从正文或 URL 抄来，末尾带句号、括号、引号）。
 * @param s 已折叠文本。
 * @returns 去尾随标点后的文本。
 */
function stripTrailingPunctuation(s: string): string {
  return s.replace(/[.,;:)\]}"'’”]+$/g, '').trim()
}

/**
 * @description DOI 身份键：去空白、剥 doi.org / dx.doi.org / doi: 前缀，统一小写并清理尾随标点。
 * @param raw 原始 DOI（裸 DOI 或链接形态）。
 * @returns `doi:<规范值>`；形态不合法返回 null。
 */
export function doiKey(raw: unknown): string | null {
  let s = foldText(raw).replace(/\s+/g, '')
  s = s.replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '')
  s = stripTrailingPunctuation(s)
  if (!/^10\.\d{4,9}\/\S+$/.test(s))
    return null
  return `doi:${s}`
}

/**
 * @description arXiv 身份键：剥 abs / pdf 链接与 arXiv: 前缀，去版本号后缀。
 * @param raw 原始 arXiv ID（裸 ID、链接或带版本号）。
 * @returns `arxiv:<无版本 ID>`；空值返回 null。
 */
export function arxivKey(raw: unknown): string | null {
  let s = foldText(raw)
  s = s
    .replace(/^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\//, '')
    .replace(/^arxiv:\s*/, '')
    .replace(/\.pdf$/, '')
    .replace(/\/+$/, '')
    .replace(/v\d+$/, '')
  s = stripTrailingPunctuation(s)
  return s
    ? `arxiv:${s}`
    : null
}

/**
 * @description PMID 身份键：仅保留数字（兼容纯数字与 PubMed 链接形态）。
 * @param raw 原始 PMID。
 * @returns `pmid:<数字>`；无数字返回 null。
 */
export function pmidKey(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '')
  return digits
    ? `pmid:${digits}`
    : null
}

/**
 * @description 标题弱键：NFKC、小写、标点与符号替换为空格后折叠空白。
 * @param raw 原始标题。
 * @returns `title:<规范标题>`；空标题返回 null。
 */
export function titleKey(raw: unknown): string | null {
  const s = String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s
    ? `title:${s}`
    : null
}

/**
 * @description 第一作者的可比较词元（忽略单字母缩写，保留姓氏与名字片段）。
 * @param item 检索条目。
 * @returns 词元列表（小写、去标点、长度 ≥ 2）。
 */
export function firstAuthorTokens(item: SearchItem): string[] {
  const authors = Array.isArray(item.authors)
    ? item.authors
    : []
  const name = typeof authors[0] === 'string'
    ? authors[0]
    : ''
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2)
}

/**
 * @description 条目的出版年份。
 * @param item 检索条目。
 * @returns 有效年份；缺失返回 null。
 */
export function itemYear(item: SearchItem): number | null {
  return typeof item.year === 'number' && Number.isFinite(item.year)
    ? item.year
    : null
}

/**
 * @description 条目出版日期的可比较数值（YYYYMMDD；月日缺失按 01 补齐）。
 * @param item 检索条目。
 * @returns 日期数值；无年份返回 null。
 */
export function itemDateValue(item: SearchItem): number | null {
  const year = itemYear(item)
  if (year == null)
    return null
  const month = typeof item.month === 'number'
    ? item.month
    : 1
  const day = typeof item.day === 'number'
    ? item.day
    : 1
  return year * 10000 + month * 100 + day
}
