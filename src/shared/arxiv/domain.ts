/**
 * @description arXiv 域知识单点：ID 规范、URL 与文件名约定、sortBy API 映射。
 * 通用检索筛选契约（条件行/排序键/选项清单）在 src/shared/search/filters.ts。
 */

import type { SearchSort } from '@shared/search/filters'
import { sanitizeId } from '@shared/lib/sanitize'

/**
 * @description 归一化 arXiv ID：剥 abs URL / arXiv: 前缀与版本号。
 * @param raw 用户输入的原始 ID（裸 ID / abs 链接 / arXiv: 前缀均可，可带版本号）。
 * @returns 归一化后的无版本 ID（如 2401.12345）；形态不合法返回空串。
 */
export function normalizeArxivId(raw: string): string {
  const s = raw.trim().replace(/^https?:\/\/arxiv\.org\/abs\//i, '').replace(/^arxiv:/i, '')
  const m = s.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/)
  return m ? m[1] : ''
}

/**
 * @description 判定原始输入是否为合法 arXiv ID 形态（归一化的宽松前判）。
 * @param raw 用户输入的原始 ID。
 * @returns 归一化非空即为合法。
 */
export function isArxivId(raw: string): boolean {
  return normalizeArxivId(raw) !== ''
}

/**
 * @description 归一化 DOI：剥 doi.org / dx.doi.org 链接前缀与 doi: 前缀。
 * @param raw 用户输入的原始 DOI（裸 DOI / doi.org 链接均可）。
 * @returns 归一化 DOI（如 10.1000/journal.123）；形态不合法返回空串。
 */
export function normalizeDoi(raw: string): string {
  const s = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
  return /^10\.\d{4,9}\/\S+$/.test(s)
    ? s
    : ''
}

/**
 * @description 从文本中提取 arXiv ID（要求 arXiv: 前缀或时间戳行上下文）。
 * @param text 页面文本（PDF 首页等）。
 * @returns 无版本 ID；未命中返回 undefined。
 */
export function matchArxivIdInText(text: string): string | undefined {
  const m = text.match(/arxiv[:\s]*(\d{4}\.\d{4,5})(?:v\d+)?/i)
  return m ? m[1] : undefined
}

/**
 * @description 从 Atom feed 的 <id> URI 中提取无版本 arXiv ID。
 * @param uri 形如 http://arxiv.org/abs/2401.12345v2 的 URI。
 * @returns 无版本 ID；无 /abs/ 段返回 null。
 */
export function idFromAtomUri(uri: string): string | null {
  const pos = uri.indexOf('/abs/')
  if (pos < 0)
    return null
  return uri.slice(pos + 5).split('v')[0] || null
}

/**
 * @description 论文 abs 页 URL。
 */
export function absUrl(arxivId: string): string {
  return `https://arxiv.org/abs/${arxivId}`
}

/**
 * @description PDF 直链 URL。
 */
export function pdfUrl(arxivId: string): string {
  return `https://arxiv.org/pdf/${arxivId}.pdf`
}

/**
 * @description 该 arXiv ID 下载后的 PDF 文件名（如 2412.01496 → 2412_01496.pdf；与主进程附件夹命名同一安全串规则）。
 */
export function pdfNameForArxiv(id: string | null | undefined): string {
  return `${sanitizeId(String(id ?? ''))}.pdf`
}

/**
 * @description 从 arXiv 链接提取无版本 ID（abs/pdf 链接均支持；其他链接返回 null）。
 * @param url 原始链接。
 * @returns 形如 2412.01496 的 ID；无法提取时 null。
 */
export function arxivIdFromUrl(url: string): string | null {
  const m = /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?/i.exec(url)
  return m ? m[1] : null
}

/**
 * @description 排序键 → arXiv sortBy API 参数（sortOrder 固定 descending）。
 */
export const SORT_API_MAP: Record<SearchSort, string> = {
  relevance: 'relevance',
  submittedDesc: 'submittedDate',
  updatedDesc: 'lastUpdatedDate',
}
