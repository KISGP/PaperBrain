import { isUiMotionReduced } from '@renderer/lib/motion'
import { type Spring, stepSpring } from '@renderer/vendor/liquid-glass/controls/glass/physics'
import { useLayoutEffect, useRef } from 'react'

export default function RailIndicator({ index }: { index: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const springRef = useRef<Spring | null>(null)

  useLayoutEffect(() => {
    const lens = ref.current
    const nav = lens?.parentElement
    const buttons = nav?.querySelectorAll<HTMLButtonElement>(':scope > button')
    const button = buttons?.[index]
    if (!lens || !nav || !buttons || !button)
      return

    // 与按钮共享滚动坐标。收起、重排或首次挂载时直接就位，连续切换保留速度。
    const style = lens.style
    const lastButton = buttons.item(buttons.length - 1)
    let target = button.offsetTop
    let limit = lastButton.offsetTop
    const state = springRef.current ??= { x: target, v: 0 }
    let frame = 0
    let last = performance.now()

    function draw() {
      const speed = Math.min(1, Math.abs(state.v) / 600)
      // 透镜在首尾回弹时不能扩大导航的可滚动范围。
      const y = Math.max(0, Math.min(state.x, limit))
      style.transformOrigin = `50% ${100 * y / Math.max(1, limit)}%`
      style.transform = `translateY(${y}px) scale(${1 + speed * 0.16}, ${1 + speed * 0.08})`
      style.opacity = String(1 - speed * 0.46)
    }

    function settle() {
      cancelAnimationFrame(frame)
      state.x = target
      state.v = 0
      draw()
    }

    function tick(now: number) {
      const dt = Math.max(0, now - last) / 1000
      last = now
      stepSpring(state, target, 18.2, 0.72, dt)
      if (isUiMotionReduced() || (Math.abs(state.x - target) < 0.1 && Math.abs(state.v) < 2)) {
        settle()
        return
      }
      draw()
      frame = requestAnimationFrame(tick)
    }

    tick(last)
    const observer = new ResizeObserver(() => {
      limit = lastButton.offsetTop
      const next = button.offsetTop
      if (next !== target) {
        target = next
        settle()
      }
    })
    observer.observe(button)
    observer.observe(nav)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [index])

  return <span ref={ref} aria-hidden="true" className="rail-indicator" />
}
