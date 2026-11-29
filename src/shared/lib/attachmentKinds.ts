// 附件扩展名分类唯一事实源：笔记（Markdown）/画布（excalidraw）/PDF/LaTeX 源码可进阅读窗，
// 其余扩展名走系统打开。消费方：main 附件入库与命名、renderer 附件点击分流
// （检查器/列表行/阅读窗按扩展名选编辑器）。

/** 笔记附件扩展名（小写、不带点）。 */
export const NOTE_EXTS = ['md', 'markdown'] as const

/** 文本附件扩展名：笔记 + 画布（excalidraw 官方 JSON 格式）。 */
export const TEXT_ATTACHMENT_EXTS = [...NOTE_EXTS, 'excalidraw'] as const

/** 可登记为附件的扩展名白名单（小写、不带点）。 */
export const ATTACH_EXTS: readonly string[] = [
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'csv',
  'txt',
  'md',
  'markdown',
  'tex',
  'epub',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'avif',
  'excalidraw',
  'mp4',
  'mov',
  'webm',
  'mkv',
]

/** 可在阅读窗打开的扩展名集合。 */
const READER_EXTS = ['pdf', ...TEXT_ATTACHMENT_EXTS, 'tex'] as const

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
 * @description 判断附件是否可在阅读窗打开（笔记/画布/PDF 之外走系统打开）。
 * @param name 文件名。
 * @returns 可进阅读窗时 true。
 */
export function opensInReader(name: string): boolean {
  return matchesExt(name, READER_EXTS)
}
