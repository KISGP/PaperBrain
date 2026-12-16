import { type EditorState } from '@tiptap/pm/state'

/**
 * @description 光标前待替换的论文引用查询。
 */
export interface PaperReferenceSuggestion {
  from: number
  to: number
  query: string
}

/**
 * @description 从当前文本块读取光标前的论文查询。
 * @param state 编辑器当前状态。
 * @returns 无有效查询时返回 null。
 */
export function paperReferenceSuggestion(state: EditorState): PaperReferenceSuggestion | null {
  const { selection } = state
  const { $from } = selection
  if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code)
    return null
  if ($from.marks().some(mark => ['code', 'inlineCode', 'hyperlink'].includes(mark.type.name)))
    return null
  const text = $from.parent.textBetween(0, $from.parentOffset, '\n', '\0')
  const match = /@([^@\s\0]{0,120})$/u.exec(text)
  if (!match || (match.index > 0 && /[\w.%+-]/.test(text[match.index - 1])))
    return null
  return { from: $from.pos - match[0].length, to: $from.pos, query: match[1] }
}
