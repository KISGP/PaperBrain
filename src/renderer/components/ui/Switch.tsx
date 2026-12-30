/**
 * @description 开关：圆角轨道 + 白色滑块，选中轨道用主色。
 */

import { cn } from '@renderer/lib/cn'
import { Switch as skin } from '@renderer/themes/parts/components'

interface SwitchProps {
  /** 开关状态 */
  checked: boolean
  /** 切换回调 */
  onChange: () => void
  /** 无可见文字，靠 aria-label 描述用途 */
  label: string
  /** 禁用时点击无效且降透明度 */
  disabled?: boolean
}

/**
 * @description 开关：22×38 圆角轨道 + 白色滑块，选中时轨道用主色；禁用态不可点且降透明度。
 */
export default function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        'relative h-5.5 w-9.5 flex-none',
        skin.button,
        disabled
          ? ['cursor-default', skin.button2]
          : 'cursor-pointer',
        checked ? skin.buttonBgPrimary : skin.chip,
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 left-0.5',
          skin.label,
          checked ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  )
}
