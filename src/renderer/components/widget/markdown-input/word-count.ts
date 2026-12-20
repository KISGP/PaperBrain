/**
 * @description 按中文字符、连续字母、连续数字和标点统计正文，忽略空白。
 * @param text 编辑器提取的纯文本。
 * @returns 混合字数。
 */
export function countMarkdownWords(text: string): number {
  return text.match(/[\p{Script=Han}\p{P}\p{S}]|(?!\p{Script=Han})\p{L}(?:(?!\p{Script=Han})[\p{L}\p{M}])*|\p{N}+/gu)?.length ?? 0
}
