/**
 * @description 可通过 LaTeX 工作区打开的源码扩展名，不含点。
 */
export const LATEX_SOURCE_EXTENSIONS = [
  'tex',
  'bib',
  'sty',
  'cls',
  'bst',
  'dtx',
  'ins',
  'ltx',
  'bbx',
  'cbx',
  'def',
  'cfg',
  'clo',
] as const

/**
 * @description 工作区路径检查确认文件缺失时返回的提示，供编辑器区分缺失与临时读取失败。
 * @param fileName 工作区内的相对路径。
 * @param label 文件用途。
 * @returns 不含本机绝对路径的错误消息。
 */
export function missingLatexFileMessage(fileName: string, label = 'LaTeX 文件'): string {
  return `${label}不存在：${fileName}`
}

/**
 * @description 判断文件名是否为 LaTeX 源码，扩展名匹配不区分大小写。
 * @param fileName 文件名或相对路径。
 * @returns 支持的 LaTeX 源码类型时为 true。
 */
export function isLatexSourceFile(fileName: string): boolean {
  const name = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0)
    return false
  const extension = name.slice(dot + 1).toLowerCase()
  return (LATEX_SOURCE_EXTENSIONS as readonly string[]).includes(extension)
}
