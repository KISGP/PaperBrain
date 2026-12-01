import type { PaperMeta } from '@shared/types'
import type { PdfMeta } from './pdfMeta'
import { absUrl } from '@shared/arxiv/domain'
// 添加论文表单的数据模型：单文件表单 / 链接预览 / 批量队列行三处共用。
import { normalizeAuthors } from '@shared/lib/paperOrder'

/**
 * @description 表单字段集（authors 为逗号分隔原文，提交时拆分；year/month/day 为 PartialDateInput 字符串；volume/issue/pages 由链接拉取静默预填，表单不渲染）。
 */
export interface FormState {
  title: string
  authors: string
  year: string
  month: string
  day: string
  venue: string
  doi: string
  url: string
  abstract: string
  comment: string
  volume: string
  issue: string
  pages: string
}

export const EMPTY_FORM: FormState = {
  title: '',
  authors: '',
  year: '',
  month: '',
  day: '',
  venue: '',
  doi: '',
  url: '',
  abstract: '',
  comment: '',
  volume: '',
  issue: '',
  pages: '',
}

/**
 * @description 只填空字段合并（预填共用规则）：空值跳过，已填字段一律不动。
 * @param cur 当前论文表单。
 * @param patch 待预填字段，空串视为无值。
 * @returns filled 为本次实际填入的字段（供「已自动提取」标记）。
 */
export function mergeEmpty(
  cur: FormState,
  patch: Partial<FormState>,
): { next: FormState, filled: Array<keyof FormState> } {
  const next = { ...cur }
  const filled: Array<keyof FormState> = []
  for (const key of Object.keys(patch) as Array<keyof FormState>) {
    const v = patch[key]
    if (v && !cur[key].trim()) {
      next[key] = v
      filled.push(key)
    }
  }
  return { next, filled }
}

/**
 * @description 在线元数据（链接拉取）→ 表单预填字段。
 */
export function patchFromMeta(meta: PaperMeta): Partial<FormState> {
  return {
    title: meta.title ?? '',
    authors: (meta.authors ?? []).join(', '),
    year: meta.year != null
      ? String(meta.year)
      : '',
    month: meta.month != null
      ? String(meta.month).padStart(2, '0')
      : '',
    day: meta.day != null
      ? String(meta.day).padStart(2, '0')
      : '',
    venue: meta.venue ?? '',
    abstract: meta.abstract ?? '',
    doi: meta.doi ?? '',
    url: meta.url ?? '',
    comment: meta.comment ?? '',
    volume: meta.volume ?? '',
    issue: meta.issue ?? '',
    pages: meta.pages ?? '',
  }
}

/**
 * @description 本地 PDF 提取 → 表单预填字段。
 */
export function patchFromPdfMeta(meta: PdfMeta): Partial<FormState> {
  return {
    title: meta.title ?? '',
    authors: meta.authors ?? '',
    doi: meta.doi ?? '',
    url: meta.arxivId
      ? absUrl(meta.arxivId)
      : '',
  }
}

/**
 * @description 表单 → add_paper 载荷：title 保留必填原文，作者拆分为数组，日期缺项置 null，其余空串置 null；卷期页为链接拉取的静默预填，不经表单 UI。
 */
export function buildPayload(f: FormState): Record<string, unknown> {
  const year = Number(f.year)
  const month = Number(f.month)
  const day = Number(f.day)
  const hasMonth = f.month !== '' && month >= 1 && month <= 12
  return {
    title: f.title.trim(),
    authors: normalizeAuthors(f.authors),
    year: Number.isFinite(year) && year > 0
      ? year
      : null,
    month: hasMonth ? month : null,
    day: hasMonth && f.day !== '' && day >= 1 && day <= 31
      ? day
      : null,
    venue: f.venue.trim() || null,
    abstract: f.abstract.trim() || null,
    doi: f.doi.trim() || null,
    volume: f.volume.trim() || null,
    issue: f.issue.trim() || null,
    pages: f.pages.trim() || null,
    url: f.url.trim() || null,
    comment: f.comment.trim() || null,
  }
}
