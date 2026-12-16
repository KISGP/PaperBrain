/**
 * @description 论文引用在 Markdown 中使用的片段前缀。
 */
const PAPER_REFERENCE_PREFIX = '#paperbrain-paper-'

/**
 * @description 论文引用卡片所需的本地信息。
 */
export interface PaperReferenceInfo {
  /** 当前论文标题。 */
  title: string
  /** 论文作者列表。 */
  authors: string[]
  /** 出版年份，未填写时为空。 */
  year: number | null
  /** 期刊或会议名称，未填写时为空。 */
  venue: string | null
  /** 可读取的 PDF 附件相对路径，无可用文件时为空。 */
  pdfFileName: string | null
}

/**
 * @description 判断引用目标是否为可安全写入 Markdown 的论文标识。
 * @param value 待校验的论文标识。
 */
export function isPaperReferenceId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,128}$/.test(value)
}

/**
 * @description 生成论文引用的 Markdown 链接目标。
 * @param paperId 已校验的论文标识。
 */
export function paperReferenceHref(paperId: string): string {
  if (!isPaperReferenceId(paperId))
    throw new Error('论文标识无效')
  return `${PAPER_REFERENCE_PREFIX}${paperId}`
}

/**
 * @description 从 Markdown 链接目标解析论文标识。
 * @param href 链接的原始目标。
 * @returns 非论文引用或标识无效时返回 null。
 */
export function paperIdFromReference(href: string | null): string | null {
  if (!href?.startsWith(PAPER_REFERENCE_PREFIX))
    return null
  const id = href.slice(PAPER_REFERENCE_PREFIX.length)
  return isPaperReferenceId(id)
    ? id
    : null
}
