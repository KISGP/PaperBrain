import { logger } from '@renderer/lib/logger'
import { lazy, Suspense } from 'react'

const MathSegments = lazy(() => import('@renderer/components/ui/MathSegments').catch((error: unknown) => {
  logger().error('数学公式渲染模块加载失败：', error)
  return {
    default: function PlainText({ parts, className }: { parts: string[], className?: string }) {
      return <span className={className}>{parts.join('')}</span>
    },
  }
}))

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
  if (!SPLIT.test(raw))
    return <span className={className}>{raw}</span>
  return (
    <Suspense fallback={<span className={className}>{raw}</span>}>
      <MathSegments parts={raw.split(SPLIT)} className={className} />
    </Suspense>
  )
}
