import { cn } from '@renderer/lib/cn'
import { useTabIndicator } from '@renderer/lib/useTabIndicator'
import { Segmented as skin } from '@renderer/themes/parts/components'
import { useRef } from 'react'

interface SegmentedProps<T extends string | number> {
  /** 当前选中值 */
  value: T
  /** 分段项（label 显示文本 + value 取值） */
  options: ReadonlyArray<{ label: string, value: T }>
  /** 选中变化回调 */
  onChange: (value: T) => void
  /** 无可见文字，靠 aria-label 描述用途 */
  label: string
  /** 禁用交互；整体降透明度并阻止切换。 */
  disabled?: boolean
}

/**
 * @description 分段控件：等宽按钮组，轨道与字段同高同边框，选中项由滑动主色块填充；宽度跟随外框。
 */
export default function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  disabled = false,
}: SegmentedProps<T>) {
  const listRef = useRef<HTMLDivElement>(null)
  const cursorRef = useRef<HTMLDivElement>(null)
  useTabIndicator(listRef, cursorRef, value, label)

  return (
    <div
      ref={listRef}
      className={cn(
        'pb-segments relative flex h-(--control-height) w-full',
        skin.pbSegments,
        disabled && ['pointer-events-none', skin.container],
      )}
      role="group"
      aria-label={label}
      aria-disabled={disabled || undefined}
    >
      <div
        ref={cursorRef}
        data-initialized={false}
        className={cn('pointer-events-none absolute top-0 left-0', skin.container2)}
      />
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={String(opt.value)}
            type="button"
            data-tab-id={String(opt.value)}
            aria-pressed={active}
            disabled={disabled}
            className={cn(
              'relative h-full flex-1 cursor-pointer',
              skin.button,
              active
                ? skin.label
                : skin.buttonBgTransparent,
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
