import { type PdfMeta } from '@renderer/features/add/lib/pdfMeta'
import { absUrl } from '@shared/arxiv/domain'
import { type PaperFormState } from '@shared/lib/paperForm'
import { type PaperMeta } from '@shared/types'
// 添加论文表单的数据模型：单文件表单 / 链接预览 / 批量队列行三处共用；字段集与表单→载荷转换见 shared paperForm。

/**
 * @description 添加页表单字段集（shared PaperFormState 的本域别名）。
 */
export type FormState = PaperFormState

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
 * @description 表单日期三段的显示文本；全空返回空字符串。
 * @param form 表单状态。
 * @returns 形如 2025-03-14 的日期文本。
 */
export function formDateText(form: Pick<FormState, 'year' | 'month' | 'day'>): string {
  return [form.year, form.month, form.day].filter(Boolean).join('-')
}
