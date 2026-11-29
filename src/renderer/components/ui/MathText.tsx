import katex from 'katex'
import React from 'react'
import { cn } from '@/lib/cn'

/* 把含 $...$ / $$...$$ / \(...\) / \[...\] 的文本按段渲染：公式交给 KaTeX，其余原样 */
const SPLIT = /(\$\$[\s\S]+?\$\$|\$[^$]+\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\))/g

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
  return (
    <span className={className}>
      {parts.map((seg, i) => {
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
                key={i}
                className={cn(isBlock ? 'math-block' : 'math-inline')}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            )
          }
          catch {
            return <span key={i}>{seg}</span>
          }
        }
        return <React.Fragment key={i}>{seg}</React.Fragment>
      })}
    </span>
  )
}
