import type React from 'react'
import { cn } from '@renderer/lib/cn'
import { PenSlider as skin } from '@renderer/themes/parts/pdf'

/**
 * @description 画笔面板滑条行：0~100 整数拖动，onChange 回传 0~1 小数；
 *  细轨填充比例经 --pb-fill 随值更新（样式在 index.css .pen-range）。
 */
export function PenSlider({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className={cn('flex items-center', skin.container)}>
      <span className={cn('w-9 flex-none', skin.secondary)}>{label}</span>
      <input
        type="range"
        min={0}
        max={100}
        value={pct}
        aria-label={label}
        className="pen-range min-w-0 flex-1"
        style={{ '--pb-fill': `${pct}%` } as React.CSSProperties}
        onChange={e => onChange(Number(e.target.value) / 100)}
      />
    </div>
  )
}
