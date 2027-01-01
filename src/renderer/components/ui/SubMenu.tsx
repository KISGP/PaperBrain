import type * as ContextMenu from '@radix-ui/react-context-menu'
import { cn } from '@renderer/lib/cn'
import { Menu as skin } from '@renderer/themes/parts/components'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { ChevronRight } from 'lucide-react'
import { type MouseEventHandler, type ReactNode, useCallback, useRef, useState } from 'react'
import ScrollPane from './ScrollPane'

export type SubMenuPrimitives = Pick<typeof ContextMenu, 'Sub' | 'SubTrigger' | 'Portal' | 'SubContent'>

interface SubMenuProps {
  menu: SubMenuPrimitives
  label: string
  icon?: ReactNode
  trailing?: ReactNode
  active?: boolean
  accessibleLabel?: string
  panelClassName?: string
  /** 从父菜单外沿计算间距，避开滚动条。 */
  offsetFromPanel?: boolean
  onClick?: MouseEventHandler<HTMLDivElement>
  children: ReactNode
}

export default function SubMenu({ menu: Menu, label, icon, trailing, active = false, accessibleLabel, panelClassName, offsetFromPanel, onClick, children }: SubMenuProps) {
  const triggerRef = useRef<HTMLDivElement>(null)
  const [inset, setInset] = useState(0)
  const observePanel = useCallback((content: HTMLDivElement | null) => {
    const trigger = triggerRef.current
    const panel = trigger?.closest('[role="menu"]')
    if (!content || !trigger || !panel)
      return

    // Radix 以菜单项为锚点，碰撞翻转时两侧都要留出边框、内边距和滚动条。
    const measure = () => {
      const row = trigger.getBoundingClientRect()
      const bounds = panel.getBoundingClientRect()
      setInset(Math.max(0, row.left - bounds.left, bounds.right - row.right))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    observer.observe(trigger)
    return () => observer.disconnect()
  }, [])

  return (
    <Menu.Sub>
      <Menu.SubTrigger
        ref={triggerRef}
        className={cn(menuItemCls(active), skin.subTrigger)}
        textValue={label}
        aria-label={accessibleLabel}
        title={label}
        onClick={onClick}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {trailing}
        <ChevronRight size={14} aria-hidden="true" className="flex-none" />
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent
          ref={offsetFromPanel ? observePanel : undefined}
          className={cn(MENU_PANEL_CLS, panelClassName)}
          collisionPadding={8}
          sideOffset={4 + inset}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-(--radix-popper-available-height) overscroll-contain **:data-radix-scroll-area-viewport:max-h-(--radix-popper-available-height)">
            {children}
          </ScrollPane>
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  )
}
