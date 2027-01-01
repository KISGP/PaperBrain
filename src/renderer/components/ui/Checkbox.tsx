import type React from 'react'
import { cn } from '@renderer/lib/cn'
import { Checkbox as skin } from '@renderer/themes/parts/components'
import { CheckboxCap } from '@renderer/vendor/liquid-glass/controls/Checkbox'
import { useGlassDevice } from '@renderer/vendor/liquid-glass/device'
import { Check } from 'lucide-react'
import { useState } from 'react'

export interface CheckboxProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> {
  /** 是否选中。 */
  checked: boolean
  /** 选中态变化回调，参数为新的布尔值。 */
  onChange: (checked: boolean) => void
}

/**
 * @description 统一风格复选框：原生 input 承载键盘与表单语义，`appearance-none` 后根据主题绘制选中标记。
 * @remarks 原生 input 与对勾用同一 grid 单元格叠放，外层不写 position，避免调用方传 `absolute` 时与内部 `relative` 冲突导致脱离网格。保留 Space 切换与 focus-visible 焦点环。
 */
export default function Checkbox({
  checked,
  onChange,
  disabled,
  className = '',
  ...rest
}: CheckboxProps): React.JSX.Element {
  const glass = useGlassDevice()
  const [pressed, setPressed] = useState(false)
  return (
    <span className={cn('inline-grid place-items-center', skin.label, className)}>
      <input
        {...rest}
        type="checkbox"
        onPointerDown={(event) => {
          if (glass)
            setPressed(true)
          rest.onPointerDown?.(event)
        }}
        onPointerUp={(event) => {
          setPressed(false)
          rest.onPointerUp?.(event)
        }}
        onPointerCancel={(event) => {
          setPressed(false)
          rest.onPointerCancel?.(event)
        }}
        onPointerLeave={(event) => {
          setPressed(false)
          rest.onPointerLeave?.(event)
        }}
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className={cn('peer col-start-1 row-start-1 size-full cursor-pointer appearance-none disabled:cursor-default', glass ? 'pb-glass-checkbox' : skin.input)}
      />
      {glass
        ? <CheckboxCap checked={checked} pressed={pressed} />
        : (
            <Check
              size={10}
              strokeWidth={3}
              aria-hidden="true"
              className={cn('pointer-events-none col-start-1 row-start-1', skin.Check)}
            />
          )}
    </span>
  )
}
