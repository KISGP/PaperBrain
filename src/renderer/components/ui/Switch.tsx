/**
 * @description 开关：圆角轨道 + 白色滑块，选中轨道用主色。
 */

import { cn } from '@renderer/lib/cn'
import { Switch as skin } from '@renderer/themes/parts/components'
import { useUiStyle } from '@renderer/themes/runtime'
import { Switch as GlassSwitch } from '@renderer/vendor/liquid-glass/controls/Switch'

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
 * @description 经典主题使用 38×22 轨道，玻璃主题以 22px 高度等比绘制轨道和滑块。
 */
export default function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  if (useUiStyle() === 'glass')
    return <GlassSwitch checked={checked} disabled={disabled} label={label} onChange={onChange} />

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
