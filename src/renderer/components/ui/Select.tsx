/**
 * @description 通用受控下拉选择器：Radix dropdown-menu 自绘浮层。
 * 触发器与输入框同款（h-8 边框、整宽），浮层宽度跟随触发器，选中项右侧打勾；
 * 选项可带前导标记，触发器可整体换成消费方自己的钮（aria 与开合由 Radix 组合接管）。
 */

import type * as React from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { inputVariants } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { Select as skin } from '@renderer/themes/parts/components'
import Surface from '@renderer/themes/Surface'
import { Check, ChevronDown } from 'lucide-react'
import ScrollPane from './ScrollPane'

const ITEM
  = `relative flex cursor-pointer select-none items-center ${skin.ITEM}`
const TRIGGER
  = cn(
    inputVariants({ size: 'field' }),
    'flex cursor-pointer items-center justify-between',
    skin.TRIGGER,
  )

export interface SelectOption {
  value: string
  label: string
  /** 选项行前导标记（图标/图片节点）；缺省无 */
  mark?: React.ReactNode
}

export default function Select({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  trigger,
  triggerClassName,
  contentClassName,
}: {
  /** 当前选中值 */
  value: string
  /** 可选项列表 */
  options: ReadonlyArray<SelectOption>
  /** 选中回调 */
  onChange: (value: string) => void
  /** 触发器的无障碍名（缺省触发钮与浮层共用） */
  ariaLabel?: string
  /** 禁用态 */
  disabled?: boolean
  /** 自定义触发钮节点（Radix asChild 组合，aria-haspopup/展开态/开合自动接管）；缺省为输入框同款文本钮 */
  trigger?: React.ReactNode
  /** 缺省触发钮附加类（宽度等覆盖） */
  triggerClassName?: string
  /** 浮层附加类（宽度等覆盖默认跟随触发器宽） */
  contentClassName?: string
}) {
  const current = options.find(o => o.value === value)?.label ?? value

  return (
    <DropdownMenu.Root>
      {trigger
        ? (
            <DropdownMenu.Trigger asChild disabled={disabled} aria-label={ariaLabel}>
              {trigger}
            </DropdownMenu.Trigger>
          )
        : (
            <DropdownMenu.Trigger asChild disabled={disabled}>
              <button type="button" className={cn(TRIGGER, triggerClassName)} aria-label={ariaLabel}>
                <span className={cn('min-w-0 flex-1 text-left', skin.label)}>{current}</span>
                <ChevronDown size={13} className={cn('flex-none', skin.ChevronDown)} />
              </button>
            </DropdownMenu.Trigger>
          )}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className={cn('pb-menu z-50 w-(--radix-dropdown-menu-trigger-width)', skin.DropdownMenuContent, contentClassName)}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-80 **:data-radix-scroll-area-viewport:max-h-80">
            {options.map(o => (
              <DropdownMenu.Item
                key={o.value}
                className={ITEM}
                onSelect={() => onChange(o.value)}
              >
                {o.mark
                  ? <span className="flex-none">{o.mark}</span>
                  : null}
                <span className={cn('min-w-0 flex-1', skin.label)}>{o.label}</span>
                {value === o.value && <Check size={13} className={cn('flex-none', skin.Check)} />}
              </DropdownMenu.Item>
            ))}
          </ScrollPane>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
