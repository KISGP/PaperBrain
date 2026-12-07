/**
 * @description 说明气泡：触发点旁的定位浮层；悬停或键盘聚焦显示，视口翻转 + 滚动跟随，portal 到 body。
 */

import type { ReactNode } from 'react'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { Info } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * @description 说明气泡：ⓘ 触发钮 + 定位气泡；水平夹在视口内，下方空间不足翻到上方。
 */
export default function InfoTip({ content }: { content: ReactNode }) {
  const triggerRef = useRef<HTMLSpanElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number, top: number } | null>(null)

  // 以触发点矩形定位浮层：优先下方，空间不足翻到上方；水平夹在视口内
  const place = useCallback(() => {
    const trigger = triggerRef.current
    const bubble = bubbleRef.current
    if (!trigger || !bubble)
      return
    const rect = trigger.getBoundingClientRect()
    const bubbleW = bubble.offsetWidth
    const bubbleH = bubble.offsetHeight
    const margin = 8
    const gap = 6
    let left = rect.left
    if (left + bubbleW > window.innerWidth - margin)
      left = window.innerWidth - margin - bubbleW
    if (left < margin)
      left = margin
    let top = rect.bottom + gap
    if (top + bubbleH > window.innerHeight - margin && rect.top - gap - bubbleH >= margin) {
      top = rect.top - gap - bubbleH
    }
    setPos({ left, top })
  }, [])

  useLayoutEffect(() => {
    if (open)
      place()
  }, [open, place])

  // 打开期间跟随滚动/尺寸变化重定位，Esc 关闭
  useEffect(() => {
    if (!open)
      return
    const reposition = () => place()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setOpen(false)
    }
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, place])

  return (
    <>
      <span
        ref={triggerRef}
        role="img"
        aria-label="说明"
        tabIndex={0}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className="inline-flex flex-none cursor-help items-center text-faint transition-colors outline-none hover:text-muted focus-visible:text-accent"
      >
        <Info size={14} strokeWidth={2} aria-hidden />
      </span>
      {open
        ? createPortal(
            <div
              ref={bubbleRef}
              role="tooltip"
              style={{
                zIndex: OVERLAY_Z.tooltip,
                left: pos?.left ?? 0,
                top: pos?.top ?? 0,
                visibility: pos ? 'visible' : 'hidden',
              }}
              className="pointer-events-none fixed w-max max-w-70 rounded-md bg-text px-2.5 py-2 text-sm leading-[1.55] font-normal text-panel shadow-lg"
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
