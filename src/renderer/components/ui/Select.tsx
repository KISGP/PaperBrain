// 通用受控下拉选择器：Radix dropdown-menu 自绘浮层。
// 触发器与输入框同款（h-8 边框、整宽），浮层宽度跟随触发器，选中项右侧打勾。
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown } from 'lucide-react'

const ITEM
  = 'relative flex cursor-pointer select-none items-center gap-2 rounded px-2 py-1.5 text-sm text-text outline-none data-[highlighted]:bg-hover'
const TRIGGER
  = 'flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-chipborder bg-panel px-2.5 text-base text-text transition-colors hover:border-accent-line disabled:cursor-not-allowed disabled:opacity-60'

export interface SelectOption { value: string, label: string }

export default function Select({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: {
  /** 当前选中值 */
  value: string
  /** 可选项列表 */
  options: ReadonlyArray<SelectOption>
  /** 选中回调 */
  onChange: (value: string) => void
  /** 触发器的无障碍名 */
  ariaLabel?: string
  /** 禁用态 */
  disabled?: boolean
}) {
  const current = options.find(o => o.value === value)?.label ?? value

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        <button type="button" className={TRIGGER} aria-label={ariaLabel}>
          <span className="min-w-0 flex-1 truncate text-left">{current}</span>
          <ChevronDown size={13} className="flex-none text-muted" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 max-h-[20rem] w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float"
        >
          {options.map(o => (
            <DropdownMenu.Item
              key={o.value}
              className={ITEM}
              onSelect={() => onChange(o.value)}
            >
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {value === o.value && <Check size={13} className="flex-none text-accent" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
