// 开关：圆角轨道 + 白色滑块，选中轨道用主色。
import { cn } from '@/lib/cn'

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
        'relative h-[1.375rem] w-[2.375rem] flex-none rounded-full border-0 p-0 transition-colors',
        disabled ? 'cursor-default opacity-60' : 'cursor-pointer',
        checked ? 'bg-primary' : 'bg-chipbg',
      )}
    >
      <span
        className={cn(
          'absolute left-[0.125rem] top-[0.125rem] h-[1.125rem] w-[1.125rem] rounded-full bg-white shadow transition-[transform] duration-200 ease-out',
          checked ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  )
}
