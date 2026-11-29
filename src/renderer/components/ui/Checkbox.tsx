import type React from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/cn'

export interface CheckboxProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> {
  /** 是否选中。 */
  checked: boolean
  /** 选中态变化回调，参数为新的布尔值。 */
  onChange: (checked: boolean) => void
}

/**
 * @description 统一风格复选框：原生 input 承载键盘与表单语义，`appearance-none` 后自绘 14×14 圆角方块，选中填 accent 并叠白对勾。
 * @param checked 是否选中。
 * @param onChange 选中态变化回调，参数为新的布尔值。
 * @param className 作用于外层容器，用于定位等布局样式。
 * @remarks 原生 input 与对勾用同一 grid 单元格叠放，外层不写 position，避免调用方传 `absolute` 时与内部 `relative` 冲突导致脱离网格。保留 Space 切换与 focus-visible 焦点环。
 */
export default function Checkbox({
  checked,
  onChange,
  disabled,
  className = '',
  ...rest
}: CheckboxProps): React.JSX.Element {
  return (
    <span className={cn('inline-grid h-3.5 w-3.5 place-items-center', className)}>
      <input
        {...rest}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="peer col-start-1 row-start-1 h-full w-full cursor-pointer appearance-none rounded border border-panel-border bg-panel transition-colors checked:border-accent checked:bg-accent focus-visible:ring-2 focus-visible:ring-accent-line disabled:cursor-default disabled:opacity-50"
      />
      <Check
        size={10}
        strokeWidth={3}
        aria-hidden="true"
        className="pointer-events-none col-start-1 row-start-1 text-white opacity-0 peer-checked:opacity-100"
      />
    </span>
  )
}
