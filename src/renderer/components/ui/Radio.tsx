import type React from 'react'
import { cn } from '@renderer/lib/cn'
import { Radio as skin } from '@renderer/themes/parts/components'

export interface RadioProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> {
  /** 是否选中。 */
  checked: boolean
  /** 选中态变化回调，参数为新的布尔值。 */
  onChange: (checked: boolean) => void
}

/**
 * @description 统一风格单选框：原生 input 承载键盘与表单语义，`appearance-none` 后自绘 14×14 圆形，选中填 accent 并叠白圆点。
 * @remarks 与 `ui/Checkbox` 同构：原生 input 与圆点用同一 grid 单元格叠放，外层不写 position，避免调用方传 `absolute` 时与内部样式冲突。
 */
export default function Radio({
  checked,
  onChange,
  disabled,
  className = '',
  ...rest
}: RadioProps): React.JSX.Element {
  return (
    <span className={cn(`inline-grid place-items-center ${skin.label}`, className)}>
      <input
        {...rest}
        type="radio"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className={cn('peer col-start-1 row-start-1 size-full cursor-pointer appearance-none disabled:cursor-default', skin.input)}
      />
      <span
        aria-hidden="true"
        className={cn('pointer-events-none col-start-1 row-start-1', skin.label2)}
      />
    </span>
  )
}
