import { gridAnchor, type GridLayout, gridRange, gridScrollTop } from '@renderer/lib/gridLayout'
import { onUsedRootFontSizeChange, usedRootFontSize } from '@renderer/lib/rootFontSize'
import { type ReactNode, type Ref, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export interface VirtualGridHandle {
  columns: number
  scrollToIndex: (index: number, align: 'start' | 'end' | 'auto') => void
}

interface VirtualGridProps {
  ref?: Ref<VirtualGridHandle>
  viewport: HTMLDivElement
  count: number
  measure: (width: number, rem: number) => GridLayout
  preferredIndex?: number
  itemKey?: (index: number) => string
  onRange?: (start: number, last: number) => void
  children: (index: number) => ReactNode
}

/**
 * @description 独占滚动视口的等高网格。可见卡片同层排列，换列不会改变卡片的父节点。
 * @remarks 行高和总高度直接同步到布局，只有列数或渲染区间改变时才更新组件。
 */
export default function VirtualGrid({ ref, viewport, count, measure, preferredIndex, itemKey, onRange, children }: VirtualGridProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const layoutRef = useRef<GridLayout | null>(null)
  const [range, setRange] = useState({ start: 0, end: 0, columns: 1 })
  const preferred = useEffectEvent(() => {
    const active = viewport.ownerDocument.activeElement
    if (active && bodyRef.current?.contains(active)) {
      const cell = active.closest<HTMLElement>('[data-grid-index]')
      if (cell)
        return Number(cell.dataset.gridIndex)
    }
    return preferredIndex
  })

  useLayoutEffect(() => {
    const body = bodyRef.current!
    let previous: ReturnType<typeof gridRange> | undefined
    let anchor: ReturnType<typeof gridAnchor> | undefined
    let lastTop = -1
    let lastHeight = 0
    let lastPreferred: number | undefined
    const paint = (layout: GridLayout, top: number, height: number, sync: boolean) => {
      const next = gridRange(layout, count, top, height)
      if (previous && previous.columns === next.columns && previous.start === next.start && previous.end === next.end)
        return
      previous = next
      if (sync) {
        // 换列与滚动补偿必须在同一次绘制前生效，否则深处的旧行会短暂出现在视口内。
        // eslint-disable-next-line react/dom-no-flush-sync
        flushSync(() => setRange(next))
      }
      else {
        setRange(next)
      }
    }
    const resize = (sync: boolean) => {
      const width = viewport.clientWidth
      const height = viewport.clientHeight
      if (!width || !height)
        return
      const before = layoutRef.current
      const next = measure(width, usedRootFontSize())
      const top = viewport.scrollTop
      const index = preferred()
      if (before && (!anchor || Math.abs(top - lastTop) > 0.5 || index !== lastPreferred)) {
        anchor = gridAnchor(before, top, lastHeight, index)
        lastPreferred = index
      }
      const size = Math.ceil(count / next.columns) * next.rowHeight + 2 * next.insetY
      const target = anchor && anchor.index < count
        ? gridScrollTop(next, anchor, height)
        : top
      const to = Math.min(Math.max(0, target), Math.max(0, size - height))
      layoutRef.current = next
      if (before?.columns !== next.columns || before.rowHeight !== next.rowHeight || before.insetY !== next.insetY) {
        body.style.height = `${size}px`
        body.style.setProperty('--grid-row', `${next.rowHeight}px`)
      }
      if (before?.gap !== next.gap || before.insetX !== next.insetX || before.insetY !== next.insetY) {
        body.style.setProperty('--grid-x', `${next.insetX}px`)
        body.style.setProperty('--grid-y', `${next.insetY}px`)
        body.style.setProperty('--grid-gap', `${next.gap}px`)
      }
      if (Math.abs(to - top) > 0.5)
        viewport.scrollTop = to
      lastTop = to
      lastHeight = height
      paint(next, to, height, sync)
    }
    const scroll = () => {
      if (layoutRef.current)
        paint(layoutRef.current, viewport.scrollTop, viewport.clientHeight, false)
    }
    const update = () => resize(true)
    const observer = new ResizeObserver(update)
    observer.observe(viewport)
    const unsubscribe = onUsedRootFontSizeChange(update)
    viewport.addEventListener('scroll', scroll, { passive: true })
    resize(false)
    return () => {
      observer.disconnect()
      unsubscribe()
      viewport.removeEventListener('scroll', scroll)
      layoutRef.current = null
    }
  }, [count, measure, viewport])

  useLayoutEffect(() => {
    if (range.start < range.end)
      onRange?.(range.start, range.end - 1)
  }, [range, onRange])

  useImperativeHandle(ref, () => ({
    columns: range.columns,
    scrollToIndex(index, align) {
      const layout = layoutRef.current
      if (!layout || index < 0 || index >= count)
        return
      const top = Math.floor(index / layout.columns) * layout.rowHeight
      const bottom = top + layout.rowHeight + 2 * layout.insetY
      if (align === 'start' || (align === 'auto' && (top < viewport.scrollTop || bottom - top > viewport.clientHeight)))
        viewport.scrollTop = top
      else if (align === 'end' || bottom > viewport.scrollTop + viewport.clientHeight)
        viewport.scrollTop = bottom - viewport.clientHeight
    },
  }), [count, range.columns, viewport])

  const { start, end, columns } = range
  return (
    <div ref={bodyRef} className="relative overflow-clip [overflow-anchor:none]">
      <ul
        className="absolute grid items-start"
        style={{
          insetInline: 'var(--grid-x)',
          top: `calc(var(--grid-y) + ${start / columns} * var(--grid-row))`,
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridAutoRows: 'var(--grid-row)',
          columnGap: 'var(--grid-gap)',
        }}
      >
        {Array.from({ length: Math.min(count, end) - start }, (_, offset) => {
          const index = start + offset
          return (
            <li
              key={itemKey?.(index) ?? index}
              data-grid-index={index}
              aria-posinset={index + 1}
              aria-setsize={count}
              className="min-w-0"
            >
              {children(index)}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
