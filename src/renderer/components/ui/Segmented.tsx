import { cn } from '@renderer/lib/cn'
import { useTabIndicator } from '@renderer/lib/useTabIndicator'
import { Segmented as skin } from '@renderer/themes/parts/components'
import { useUiStyle } from '@renderer/themes/runtime'
import GlassLens from '@renderer/vendor/liquid-glass/glass-lens'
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
 * @description 等宽分段按钮组，玻璃主题下可拖动透镜，松开时提交选择。
 */
export default function Segmented<T extends string | number>(props: SegmentedProps<T>) {
  return useUiStyle() === 'glass'
    ? <GlassSegments {...props} />
    : <ClassicSegments {...props} />
}

function GlassSegments<T extends string | number>({ value, options, onChange, label, disabled }: SegmentedProps<T>) {
  const selected = options.findIndex(option => option.value === value)
  return (
    <div
      data-glass-host=""
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn('pb-segments relative flex h-(--control-height) w-full', skin.pbSegments, disabled && ['pointer-events-none', skin.container])}
    >
      <GlassLens value={value} orientation="horizontal" disabled={disabled} />
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={index === selected}
          tabIndex={index === Math.max(0, selected)
            ? 0
            : -1}
          disabled={disabled}
          className={cn('relative inline-flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center', skin.button)}
          onClick={() => {
            if (index !== selected)
              onChange(option.value)
          }}
          onKeyDown={(event) => {
            const { key } = event
            if (![
              'ArrowRight',
              'ArrowDown',
              'ArrowLeft',
              'ArrowUp',
              'Home',
              'End',
            ].includes(key)) {
              return
            }
            event.preventDefault()
            const delta = key === 'ArrowRight' || key === 'ArrowDown'
              ? 1
              : -1
            let next = (index + delta + options.length) % options.length
            if (key === 'Home')
              next = 0
            if (key === 'End')
              next = options.length - 1
            const button = event.currentTarget.parentElement?.querySelectorAll('button')[next]
            button?.focus()
            button?.click()
          }}
        >
          {index === selected && <span aria-hidden data-glass-highlight="" className={cn('absolute inset-0', skin.container2)} />}
          <span className="relative z-20">{option.label}</span>
        </button>
      ))}
    </div>
  )
}

function ClassicSegments<T extends string | number>({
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
