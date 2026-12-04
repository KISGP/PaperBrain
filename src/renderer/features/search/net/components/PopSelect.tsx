import type React from 'react'
import { Check, ChevronDown } from 'lucide-react'
// 域内单选下拉单点：触发钮 + 浮层选项列表 + 外点/Esc 关闭（高级面板字段/连接词/排序与搜索页源选择共用）。
import { useCallback, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { menuItemCls } from '@/styles/menu'
import { useDismiss } from '../hooks/useDismiss'

/**
 * @description 面板级下拉触发钮样式（CategoryPicker 等面板内下拉共用）。
 */
export const PANEL_BTN
  = 'flex h-8 cursor-pointer items-center gap-1 rounded-md border border-panel-border bg-panel px-2 text-base text-text hover:border-accent-line'

/**
 * @description 浮层容器样式（位置与投影固定，宽度由消费方附加）。
 */
export const POPOVER_CLS
  = 'absolute left-0 top-full z-40 mt-1 rounded-lg border border-panel-border bg-panel p-1 shadow-pb-float'

/**
 * @description 浮层选项行样式。
 */
export const OPTION_CLS = menuItemCls(false)

/**
 * @description 下拉选项。
 */
export interface PopSelectOption {
  /** 选中值 */
  v: string
  /** 显示名 */
  label: string
  /** 选项行前导标记（图标/图片节点）；缺省无 */
  mark?: React.ReactNode
}

/**
 * @description 单选下拉：触发钮 + 浮层选项列表，选中即收起，外点/Esc 关闭。
 */
export function PopSelect({
  ariaLabel,
  value,
  options,
  onChange,
  trigger,
  triggerTitle,
  popoverClassName,
}: {
  /** 无障碍标签（触发钮与浮层共用） */
  ariaLabel: string
  /** 当前选中值 */
  value: string
  /** 选项清单 */
  options: PopSelectOption[]
  /** 选中回调 */
  onChange: (v: string) => void
  /** 自定义触发钮渲染（缺省为面板文本钮 + chevron；入参 open/toggle 供 aria 展开态与开合） */
  trigger?: (open: boolean, toggle: () => void) => React.ReactNode
  /** 默认触发钮的悬浮提示（仅缺省触发钮生效） */
  triggerTitle?: string
  /** 浮层附加类（宽度等覆盖） */
  popoverClassName?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, ref, close)
  const cur = options.find(o => o.v === value)
  return (
    <div className="relative" ref={ref}>
      {trigger
        ? trigger(open, () => setOpen(v => !v))
        : (
            <Button
              variant="ghost"
              type="button"
              className={PANEL_BTN}
              aria-label={ariaLabel}
              aria-haspopup="listbox"
              aria-expanded={open ? 'true' : 'false'}
              title={triggerTitle}
              onClick={() => setOpen(v => !v)}
            >
              {cur?.mark}
              {cur?.label ?? value}
              <ChevronDown size={13} className="text-muted" />
            </Button>
          )}
      {open
        ? (
            <div className={cn(POPOVER_CLS, 'min-w-[8.25rem]', popoverClassName)} role="listbox" aria-label={ariaLabel}>
              {options.map((o) => {
                const on = o.v === value
                return (
                  <Button
                    variant="ghost"
                    key={o.v}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={cn(OPTION_CLS, on && 'bg-hover font-medium')}
                    onClick={() => {
                      onChange(o.v)
                      close()
                    }}
                  >
                    {o.mark
                      ? <span className="flex-none">{o.mark}</span>
                      : null}
                    <span className="flex-1">{o.label}</span>
                    {on
                      ? <Check size={13} className="text-primary" />
                      : null}
                  </Button>
                )
              })}
            </div>
          )
        : null}
    </div>
  )
}
