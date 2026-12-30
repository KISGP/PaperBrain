/**
 * @description 检索结果条目摘要：两行截断 + 展开收起（动画经 max-height 直写，收起不走动画防跳位）。
 */

import type React from 'react'
import { Button } from '@renderer/components/ui/Button'
import MathText from '@renderer/components/ui/MathText'
import { cn } from '@renderer/lib/cn'
import { SearchAbstract as skin } from '@renderer/themes/parts/search'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

const ABSTRACT_BASE
  = `block max-h-[3.2em] cursor-auto select-text overflow-hidden ${skin.ABSTRACTBASE}`

/**
 * @description 结果条目摘要块：默认两行截断，溢出时显示展开/收起钮。
 * @param text 摘要原文（经 MathText 渲染）。
 */
export default function SearchAbstract({ text }: { text: string }) {
  const [exp, setExp] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const ref = useRef<HTMLParagraphElement | null>(null)

  useLayoutEffect(() => {
    if (exp)
      return
    const el = ref.current
    if (!el)
      return
    setOverflows(el.scrollHeight - el.clientHeight > 1)
  }, [text, exp])

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    const el = ref.current
    if (!exp) {
      if (el) {
        el.style.transition = 'max-height .28s cubic-bezier(0.16, 1, 0.3, 1)'
        el.style.maxHeight = `${el.scrollHeight}px`
      }
      setExp(true)
    }
    else {
      if (el) {
        el.style.transition = 'none'
        el.style.maxHeight = ''
      }
      setExp(false)
      requestAnimationFrame(() => {
        if (ref.current)
          ref.current.style.transition = ''
      })
    }
  }

  return (
    <div className={cn('relative', skin.pb1)}>
      <p ref={ref} className={cn(ABSTRACT_BASE, !exp && skin.description)}>
        <MathText text={text} />
      </p>
      {overflows
        ? (
            <Button
              variant="ghost"
              type="button"
              size="xs"
              className={cn('absolute right-0 bottom-0 h-[1.6em]', skin.action)}
              onClick={toggle}
            >
              {exp
                ? <ChevronUp />
                : <ChevronDown />}
              {exp ? '收起' : '展开'}
            </Button>
          )
        : null}
    </div>
  )
}
