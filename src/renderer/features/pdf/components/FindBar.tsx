/**
 * @description 查找浮条：输入即搜 + 计数 + 上下命中 + 大小写开关；键位与浏览器一致
 * （Enter/Shift+Enter 上下命中、Esc 关闭；Ctrl+F/F3 全局键位由宿主 PdfReader 处理）。
 */

import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { Spinner } from '@renderer/components/ui/Spinner'
import { cn } from '@renderer/lib/cn'
import { isImeComposing } from '@renderer/lib/imeGuard'
import { FindBar as skin } from '@renderer/themes/parts/pdf'
import Surface from '@renderer/themes/Surface'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useRef } from 'react'

/**
 * @description 查找浮条（页面区右上角固定浮层，滚动不随页面走）。
 * @remarks 按钮一律 onMouseDown preventDefault，点击后焦点保持在输入框（浏览器同款）。
 */
export default function FindBar({
  top,
  onHeight,
  query,
  onQueryChange,
  caseSensitive,
  onToggleCase,
  total,
  current,
  searching,
  onNext,
  onPrev,
  onClose,
  focusEpoch,
}: {
  /** 工具栏占用的顶部空间。 */
  top: number
  /** 上报定位时需要避开的高度。 */
  onHeight: (height: number) => void
  /** 搜索词（受控；输入即搜由宿主防抖触发） */
  query: string
  onQueryChange: (v: string) => void
  /** 区分大小写开关状态 */
  caseSensitive: boolean
  onToggleCase: () => void
  /** 命中总数（渐进搜索时逐步增长） */
  total: number
  /** 当前命中下标（0 基；total=0 时显示 0/0） */
  current: number
  /** 渐进搜索进行中（计数旁显示加载指示） */
  searching: boolean
  onNext: () => void
  onPrev: () => void
  onClose: () => void
  /** 大于 0 时聚焦输入框并全选（Ctrl+F 重复唤出回焦用） */
  focusEpoch: number
}) {
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = barRef.current
    if (!bar || !top)
      return
    const observer = new ResizeObserver(() => onHeight(bar.offsetHeight + 8))
    observer.observe(bar)
    return () => {
      observer.disconnect()
      onHeight(0)
    }
  }, [top, onHeight])
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusEpoch > 0) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [focusEpoch])
  const stop = (e: React.MouseEvent): void => e.preventDefault()
  return (
    <div ref={barRef} style={{ top: top || undefined }} className={cn('canvas-tools absolute top-3 right-4 z-40 w-80 max-w-[calc(100%-2rem)]', skin.container)}>
      <Surface variant="readingPanel" />
      <div className={cn('flex items-center', skin.container2)}>
        <Input
          ref={inputRef}
          value={query}
          autoFocus
          onChange={e => onQueryChange(e.target.value)}
          placeholder="查找…"
          className="h-7 min-w-0 flex-1"
          onKeyDown={(e) => {
            if (isImeComposing(e))
              return
            if (e.key === 'Enter') {
              e.preventDefault()
              if (e.shiftKey)
                onPrev()
              else onNext()
            }
            else if (e.key === 'Escape') {
              // 输入框内 Esc 直接关栏并阻断冒泡,避免仲裁栈二次消费
              e.preventDefault()
              e.stopPropagation()
              onClose()
            }
          }}
        />
        <span className={cn('flex-none', skin.hint)}>
          {total > 0
            ? `${current + 1}/${total}`
            : '0/0'}
        </span>
        {searching
          ? <Spinner className={cn('flex-none', skin.Spinner)} />
          : null}
        <Button variant="ghost" size="icon-sm" title="上一个（Shift+Enter）" aria-label="上一个" onMouseDown={stop} onClick={onPrev}>
          <ChevronUp />
        </Button>
        <Button variant="ghost" size="icon-sm" title="下一个（Enter）" aria-label="下一个" onMouseDown={stop} onClick={onNext}>
          <ChevronDown />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title="区分大小写"
          aria-label="区分大小写"
          aria-pressed={caseSensitive}
          onMouseDown={stop}
          onClick={onToggleCase}
          className={cn(caseSensitive && skin.action)}
        >
          <span className={skin.label}>Aa</span>
        </Button>
        <Button variant="ghost" size="icon-sm" title="关闭（Esc）" aria-label="关闭查找" onMouseDown={stop} onClick={onClose}>
          <X />
        </Button>
      </div>
    </div>
  )
}
