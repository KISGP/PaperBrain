import { isLatexSourceFile } from './latexSources'

/**
 * @description 阅读窗附件扩展名分类唯一事实源：笔记、画布、白板、PDF 和 LaTeX 源码可进阅读窗，
 * 其余扩展名走系统默认程序。消费方：main 文本附件校验、renderer 附件点击分流
 * （检查器、列表行和阅读窗按扩展名选择附件视图）。
 * 笔记附件扩展名（小写、不带点）。
 */

export const NOTE_EXTS = ['md', 'markdown'] as const

/**
 * @description JSON Canvas 附件的扩展名，不含点。
 */
export const JSON_CANVAS_EXT = 'canvas'

/** 可新建的文本附件类型，按菜单顺序排列。 */
export const TEXT_ATTACHMENT_KINDS = ['note', 'canvas', 'whiteboard'] as const
export type TextAttachmentKind = typeof TEXT_ATTACHMENT_KINDS[number]

/**
 * @description 文本附件扩展名，包括笔记、画布和白板。
 */
export const TEXT_ATTACHMENT_EXTS = [...NOTE_EXTS, 'excalidraw', JSON_CANVAS_EXT] as const

/** 可在阅读窗打开的扩展名集合。 */
const READER_EXTS = ['pdf', ...TEXT_ATTACHMENT_EXTS] as const

/**
 * @description 按扩展名清单判断文件名是否命中（大小写不敏感）。
 * @param name 文件名。
 * @param exts 小写扩展名清单（不带点）。
 * @returns 命中任一扩展名时 true。
 */
function matchesExt(name: string, exts: readonly string[]): boolean {
  const n = name.toLowerCase()
  return exts.some(e => n.endsWith(`.${e}`))
}

/**
 * @description 判断附件是否为笔记（Markdown）文件。
 * @param name 文件名。
 * @returns 是笔记时 true。
 */
export function isNoteAttachment(name: string): boolean {
  return matchesExt(name, NOTE_EXTS)
}

/**
 * @description 判断附件是否为画布（excalidraw）文件。
 * @param name 文件名。
 * @returns 是画布时 true。
 */
export function isCanvasAttachment(name: string): boolean {
  return matchesExt(name, ['excalidraw'])
}

/**
 * @description 判断附件是否为 JSON Canvas 白板。
 * @param name 附件文件名。
 * @returns 是白板附件时为 true。
 */
export function isWhiteboardAttachment(name: string): boolean {
  return matchesExt(name, [JSON_CANVAS_EXT])
}

/**
 * @description 判断附件是否可用文本附件接口读写。
 */
export function isTextAttachment(name: string): boolean {
  return matchesExt(name, TEXT_ATTACHMENT_EXTS)
}

/**
 * @description 判断附件是否可在阅读窗打开。
 * @param name 文件名。
 * @returns 可进阅读窗时 true。
 */
export function opensInReader(name: string): boolean {
  return matchesExt(name, READER_EXTS) || isLatexSourceFile(name)
}
