/**
 * @description 将脚注标签净化为 Markdown 解析器与 HTML 锚点共用的格式。
 * @param label 原始脚注标签。
 * @returns 仅含 ASCII 字母、数字、下划线和连字符的标签，空字符串回退为 note。
 */
export function sanitizeFootnoteLabel(label: string): string {
  return label.replace(/[^\w-]/g, '-') || 'note'
}
