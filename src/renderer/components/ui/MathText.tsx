import { cn } from '@renderer/lib/cn'
import katex from 'katex'
import React from 'react'

/* 把含 $...$ / $$...$$ / \(...\) / \[...\] 的文本按段渲染：公式交给 KaTeX，其余原样 */
const SPLIT = /(\$\$[\s\S]+?\$\$|\$[^$]+\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\))/

export interface MathTextProps {
  text?: string | null
  className?: string
}

export default function MathText({ text, className }: MathTextProps) {
  const raw = text == null
    ? ''
    : String(text)
  if (
    !raw.includes('$')
    && !raw.includes('\\(')
    && !raw.includes('\\[')
  ) {
    return <span className={className}>{raw}</span>
  }
  const parts = raw.split(SPLIT)
  const occurrences = new Map<string, number>()
  return (
    <span className={className}>
      {parts.map((seg) => {
        const occurrence = occurrences.get(seg) ?? 0
        occurrences.set(seg, occurrence + 1)
        const key = `${seg}:${occurrence}`
        if (!seg)
          return null
        const isBlock
          = (seg.startsWith('$$') && seg.endsWith('$$'))
            || (seg.startsWith('\\[') && seg.endsWith('\\]'))
        const isInline
          = !isBlock
            && ((seg.startsWith('\\(') && seg.endsWith('\\)'))
              || (seg.length >= 2 && seg.startsWith('$') && seg.endsWith('$')))
        if (isBlock || isInline) {
          const expr
            = seg[0] === '$' && seg[1] !== '$'
              ? seg.slice(1, -1)
              : seg.slice(2, -2)
          try {
            const html = katex.renderToString(expr, {
              throwOnError: false,
              displayMode: isBlock,
              strict: false,
              trust: false,
              output: 'htmlAndMathml',
            })
            return (
              <span
                key={key}
                className={cn(isBlock ? 'math-block' : 'math-inline')}
                // KaTeX 只生成受限公式标记，且 trust=false 禁止输入内容注入 HTML。
                // eslint-disable-next-line react/dom-no-dangerously-set-innerhtml
                dangerouslySetInnerHTML={{ __html: html }}
              />
            )
          }
          catch {
            return <span key={key}>{seg}</span>
          }
        }
        return <React.Fragment key={key}>{seg}</React.Fragment>
      })}
    </span>
  )
}
