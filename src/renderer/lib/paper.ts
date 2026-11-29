import type { AttachmentMeta, Paper, PaperDetail } from '@shared/types'
// 论文展示工具：列表行投影、作者短名、链接、日期文本与默认附件判定（排序取值在 @shared/lib/paperOrder）。
import { normalizeAuthors } from '@shared/lib/paperOrder'

/**
 * @description 完整行（写命令返回，含摘要与附件）投影为列表行形态：剥掉两个重字段，
 *  保证列表窗口缓存不悄悄变厚。
 * @param d 完整行或列表行。
 * @returns 列表行。
 */
export function paperToListItem(d: PaperDetail | Paper): Paper {
  const rest = { ...d }
  delete rest.abstract
  delete rest.attachments
  return rest
}

/**
 * @description 第一作者显示名；无作者时返回空串。
 * @param p 论文行。
 * @returns 第一作者名。
 */
export function shortAuthors(p?: Paper | null): string {
  const a = normalizeAuthors(p?.authors)
  return a.length ? a[0] : ''
}

/**
 * @description 论文外链：优先 url，其次 doi.org 解析链接；都没有返回空串。
 * @param p 论文行。
 * @returns 外链地址。
 */
export function paperUrl(p?: Paper | null): string {
  if (!p)
    return ''
  return p.url || (p.doi
    ? `https://doi.org/${p.doi}`
    : '')
}

/**
 * @description 出版日期的显示文本：有月显月、有日显日（2017 / 2017/03 / 2017/03/05，与输入框同格式）；无年份返回空串。
 * @param p 论文行。
 * @returns 日期文本。
 */
export function dateTextOf(p: Paper | null | undefined): string {
  const y = p?.year
  if (typeof y !== 'number' || !Number.isFinite(y))
    return ''
  const m = p?.month
  const d = p?.day
  const mm = typeof m === 'number'
    ? String(m).padStart(2, '0')
    : null
  const dd = mm != null && typeof d === 'number'
    ? String(d).padStart(2, '0')
    : null
  return y + (mm != null
    ? `/${mm}`
    : '') + (dd != null
    ? `/${dd}`
    : '')
}

/**
 * @description 入库时间戳解析为毫秒：兼容毫秒数字符串与 ISO 字符串；无法解析返回 null。
 * @param createdAt 存储的入库时间戳。
 * @returns 毫秒值或 null。
 */
function addedAtMs(createdAt: string | null | undefined): number | null {
  if (!createdAt)
    return null
  const n = Number(createdAt)
  const ms = Number.isFinite(n) && n > 0
    ? n
    : Date.parse(createdAt)
  return Number.isFinite(ms)
    ? ms
    : null
}

/**
 * @description 添加日期的显示文本：入库时间戳格式化为 2026/11/22（本地时区，仅日期）；无法解析返回空串。
 * @param p 论文行。
 * @returns 日期文本。
 */
export function addedDateTextOf(p: Paper | null | undefined): string {
  const ms = addedAtMs(p?.createdAt)
  if (ms == null)
    return ''
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}/${mm}/${dd}`
}

/**
 * @description 该论文的主附件（任意 ext）；无主返回 null（供「默认打开」按主类型选择）。
 *  @param p 完整行（附件挂载在详情形态上；列表行不含附件）。
 * @returns 主附件或 null。
 */
export function mainAttachmentOf(p: PaperDetail | null | undefined): AttachmentMeta | null {
  return (p?.attachments ?? []).find(a => a.isMain === true) ?? null
}

/**
 * @description 缺省 PDF：主文件为 PDF 时优先取它，否则回退 ext='pdf' 的最早附件（打开阅读器等需 PDF 场景）。
 * @param p 完整行。
 * @returns PDF 附件或 null。
 */
export function defaultPdfOf(p: PaperDetail | null | undefined): AttachmentMeta | null {
  const atts = p?.attachments ?? []
  const mainPdf = atts.find(a => a.isMain === true && a.ext === 'pdf')
  if (!mainPdf) {
    const pdfs = atts.filter(a => a.ext === 'pdf')
    if (!pdfs.length)
      return null
    return pdfs.reduce((a, b) => (a.createdAt <= b.createdAt
      ? a
      : b))
  }
  return mainPdf
}
