// 分段控件：等宽按钮组，宽度跟随外框。
import { useRef } from 'react'
import { cn } from '@/lib/cn'
import { useTabIndicator } from '@/lib/useTabIndicator'

interface SegmentedProps<T extends string | number> {
  /** 当前选中值 */
  value: T
  /** 分段项（label 显示文本 + value 取值） */
  options: ReadonlyArray<{ label: string, value: T }>
  /** 选中变化回调 */
  onChange: (value: T) => void
  /** 无可见文字，靠 aria-label 描述用途 */
  label: string
}

/**
 * @description 分段控件：等宽按钮组，轨道与字段同高同边框，选中项由滑动主色块填充；宽度跟随外框。
 */
export default function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: SegmentedProps<T>) {
  const listRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  useTabIndicator(listRef, cursorRef, value, label)

  return (
    <div
      ref={listRef}
      className="relative flex h-8 w-full gap-0.5 rounded-md border border-chipborder bg-panel p-0.5"
      role="group"
      aria-label={label}
    >
      <div
        ref={cursorRef}
        data-initialized={false}
        className="pointer-events-none absolute left-0 top-0 rounded bg-primary data-[initialized=true]:transition-[transform,width,height] data-[initialized=true]:duration-200 data-[initialized=true]:ease-out"
      />
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={String(opt.value)}
            type="button"
            data-tab-id={String(opt.value)}
            aria-pressed={active}
            className={cn(
              'relative h-full flex-1 cursor-pointer rounded border-0 text-base transition-colors',
              active
                ? 'font-medium text-primary-text'
                : 'bg-transparent text-muted hover:bg-hover hover:text-text',
            )}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
