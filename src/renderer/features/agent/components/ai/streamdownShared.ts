/**
 * @description Streamdown 消息渲染共享装配：插件表与 \(…\) / \[…\] 定界符预处理，供 Response 与思考流共用。
 * remark-math 只认 $ / $$，\( \[ 必须在文本进入 Streamdown 前完成转换。
 */

import { mermaidDiagramPlugin } from '@renderer/features/agent/lib/mermaid'
import { cjk } from '@streamdown/cjk'
import { createMathPlugin } from '@streamdown/math'

/**
 * @description Streamdown 插件表：cjk 中文断行 + math + mermaid 图表；singleDollarTextMath 开启后单 $ 与预处理产物 $…$ 均可渲染。
 */
export const streamdownPlugins = {
  cjk,
  math: createMathPlugin({ singleDollarTextMath: true }),
  mermaid: mermaidDiagramPlugin,
}

/**
 * @description 消息内的块公式在列内滚动，公式本体保留完整宽度以便访问两端。
 */
export const streamdownLayoutClassName = 'min-w-0 max-w-full [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden [&_.katex-display>.katex]:w-max [&_.katex-display>.katex]:min-w-full'

/** i 前紧邻的连续反斜杠个数，用于转义奇偶判定。 */
function slashesBefore(text: string, index: number): number {
  let slashes = 0
  for (
    let cursor = index - 1;
    cursor >= 0 && text[cursor] === '\\';
    cursor -= 1
  )
    slashes += 1
  return slashes
}

/** i 是否处于行首（文档开头或紧跟换行）。 */
function atLineStart(text: string, i: number): boolean {
  return i === 0 || text[i - 1] === '\n'
}

/** i 起是否为围栏代码块开头（≤3 空格缩进 + ≥3 个 ` 或 ~），是则返回围栏字符与长度。 */
function fenceAt(text: string, i: number): { char: string, length: number } | null {
  if (!atLineStart(text, i))
    return null
  let cursor = i
  for (let indent = 0; text[cursor] === ' ' && indent < 3; indent += 1)
    cursor += 1
  const char = text[cursor]
  if (char !== '`' && char !== '~')
    return null
  let length = 0
  while (text[cursor + length] === char) length += 1
  return length >= 3
    ? { char, length }
    : null
}

/** 从围栏串首位置起返回围栏代码块的结束下标（收栏行末，不含换行）；未闭合则到文末。 */
function fenceEnd(text: string, start: number, char: string, length: number): number {
  const openLineEnd = text.indexOf('\n', start)
  if (openLineEnd === -1)
    return text.length
  let lineStart = openLineEnd + 1
  for (;;) {
    const lineEnd = text.indexOf('\n', lineStart)
    const lineEndPos = lineEnd === -1
      ? text.length
      : lineEnd
    let cursor = lineStart
    for (let indent = 0; text[cursor] === ' ' && indent < 3; indent += 1)
      cursor += 1
    let run = 0
    while (text[cursor + run] === char) run += 1
    if (run >= length && text.slice(cursor + run, lineEndPos).trim() === '') {
      return lineEndPos
    }
    if (lineEnd === -1)
      return text.length
    lineStart = lineEnd + 1
  }
}

/** 从 from 起找与 openLength 等长的反引号串起点（行内代码收尾），找不到返回 -1。 */
function inlineCodeEnd(text: string, from: number, openLength: number): number {
  for (let i = text.indexOf('`', from); i !== -1;) {
    let run = 0
    while (text[i + run] === '`') run += 1
    if (run === openLength)
      return i
    i = text.indexOf('`', i + run)
  }
  return -1
}

/** 从 from 起找首个未被转义（前置反斜杠为偶数）的 close 定界符起点，找不到返回 -1。 */
function findMathClose(text: string, from: number, close: string): number {
  for (
    let i = text.indexOf(close, from);
    i !== -1;
    i = text.indexOf(close, i + 1)
  ) {
    if (slashesBefore(text, i) % 2 === 0)
      return i
  }
  return -1
}

/**
 * @description 把成对的 \(…\) / \[…\] 定界符转换为 $…$ / $$…$$，使 remark-math 可解析。
 * @param text 原始 markdown 文本。
 * @returns 定界符归一后的文本；不含 \( 或 \[ 时原样返回。
 * @remarks 围栏代码块与行内代码内保持原样；开栏定界符前置反斜杠为奇数（被转义）时不转换；行内 \(…\) 内容含换行、块级 \[…\] 内容跨空行（跨正文段落）时不转换；内容空白或不成对时保持字面文本。
 */
export function normalizeMathDelimiters(text: string): string {
  if (!text.includes('\\(') && !text.includes('\\['))
    return text
  let out = ''
  let i = 0
  const length = text.length
  while (i < length) {
    const fence = fenceAt(text, i)
    if (fence) {
      const end = fenceEnd(text, i, fence.char, fence.length)
      out += text.slice(i, end)
      i = end
      continue
    }
    if (text[i] === '`') {
      let run = 0
      while (text[i + run] === '`') run += 1
      const close = inlineCodeEnd(text, i + run, run)
      const end = close === -1
        ? i + run
        : close + run
      out += text.slice(i, end)
      i = end
      continue
    }
    if (
      text[i] === '\\'
      && (text[i + 1] === '(' || text[i + 1] === '[')
      && slashesBefore(text, i) % 2 === 0
    ) {
      const display = text[i + 1] === '['
      const close = findMathClose(text, i + 2, display ? '\\]' : '\\)')
      if (close !== -1) {
        const content = text.slice(i + 2, close)
        // 块级内容跨空行意味着跨越正文段落（如正文里提及 \[ \] 语法），不转换防整段吞成公式
        const valid = display
          ? !content.includes('\n\n')
          : !content.includes('\n')
        if (content.trim() !== '' && valid) {
          out += display
            ? `$$${content}$$`
            : `$${content}$`
          i = close + 2
          continue
        }
      }
    }
    out += text[i]
    i += 1
  }
  return out
}
