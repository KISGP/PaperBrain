/**
 * @description 页签：胶囊轨道 + 滑动指示条，内置 roving tabindex 方向键导航；面板由消费方自渲染。
 */

import { cn } from '@renderer/lib/cn'
import { useTabIndicator } from '@renderer/lib/useTabIndicator'
import { Segmented as segments, Tabs as skin } from '@renderer/themes/parts/components'
import { useUiStyle } from '@renderer/themes/runtime'
import GlassLens from '@renderer/vendor/liquid-glass/glass-lens'
import { type KeyboardEvent, type ReactNode, useRef } from 'react'

interface TabsItem<T extends string> {
  // 选项标识
  id: T
  // 显示内容
  label: ReactNode
}

interface TabsProps<T extends string> {
  // 选项清单
  items: ReadonlyArray<TabsItem<T>>
  // 当前选中项 id
  value: T
  // 选中变化回调
  onChange: (id: T) => void
  // 无可见文字，靠 aria-label 描述用途
  label: string
  // 轨道类名覆盖（如 reader 文字页签去轨道底色）
  className?: string
  // 指示条类名覆盖（如改为下划线形态）；经 twMerge 与胶囊基类按序合并
  cursorClassName?: string
  // 文字项类名覆盖（尺寸/内边距）
  itemClassName?: string
}

// 指示条基类：胶囊色块（浅色胶囊压在灰轨道上）；过渡三属性全部以 data-initialized 门控，
// 首挂/重挂定位不播动画（重挂续接由 useTabIndicator 按 cacheKey 处理）
const CURSOR_BASE
  = `pointer-events-none absolute left-0 top-0 ${skin.CURSORBASE}`

/**
 * @description 受控页签头：胶囊轨道 + 滑动指示条，含方向键/Home/End 键位导航与 tablist/tab 语义；不渲染面板，面板显隐与 aria-controls 由消费方自理。
 */
export default function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  className,
  cursorClassName,
  itemClassName,
}: TabsProps<T>) {
  const glass = useUiStyle() === 'glass'
  const listRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  useTabIndicator(listRef, cursorRef, glass ? undefined : value, label)

  const onKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    let nextIndex: number
    switch (event.key) {
      case 'ArrowLeft':
        nextIndex = (index + items.length - 1) % items.length
        break
      case 'ArrowRight':
        nextIndex = (index + 1) % items.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = items.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    const next = items[nextIndex].id
    onChange(next)
    listRef.current
      ?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(next)}"]`)
      ?.focus()
  }

  return (
    <div
      ref={listRef}
      data-glass-host={glass ? '' : undefined}
      role="tablist"
      aria-label={label}
      className={cn(
        'pb-segments relative inline-flex flex-none items-stretch',
        glass && segments.pbSegments,
        skin.pbSegments,
        className,
      )}
    >
      {glass
        ? <GlassLens value={value} orientation="horizontal" />
        : (
            <div
              ref={cursorRef}
              data-initialized={false}
              className={cn(CURSOR_BASE, cursorClassName)}
            />
          )}
      {items.map(({ id, label: itemLabel }, index) => {
        const active = value === id
        return (
          <button
            key={id}
            type="button"
            data-tab-id={id}
            role="tab"
            aria-selected={active}
            tabIndex={active
              ? 0
              : -1}
            onKeyDown={event => onKeyDown(event, index)}
            onClick={() => onChange(id)}
            className={cn(
              'relative cursor-pointer',
              glass && ['inline-flex h-full items-center justify-center', segments.button],
              skin.button,
              active ? skin.button2 : skin.secondary,
              itemClassName,
            )}
          >
            {glass && active && <span aria-hidden data-glass-highlight="" className={cn('pointer-events-none absolute inset-0', segments.container2, cursorClassName)} />}
            {glass
              ? <span className="relative z-20">{itemLabel}</span>
              : itemLabel}
          </button>
        )
      })}
    </div>
  )
}
