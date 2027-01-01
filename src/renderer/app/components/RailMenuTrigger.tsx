import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import SubMenu from '@renderer/components/ui/SubMenu'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { useThemeLayout } from '@renderer/themes/layout'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { createContext, type ReactElement, type ReactNode, type RefObject, use, useCallback, useLayoutEffect, useRef, useState } from 'react'

// Radix 默认用表格测量内容，长标题会撑宽整列，导致条目无法触发省略号。
const railPanel = 'rail-menu relative max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-64 max-w-(--radix-dropdown-menu-content-available-width) [&_[data-radix-scroll-area-viewport]>div]:block!'

interface MenuProps {
  children: ReactElement
  collapsed: boolean
  onToggle: () => void
  renderMenu: (close: () => void) => ReactNode
}

// 只在同一侧栏内交接菜单，避免指针移动时重绘整个导航区。
type ActiveMenuRef = RefObject<(() => void) | null> | null
const ActiveMenuContext = createContext<ActiveMenuRef>(null)

export function RailMenuGroup({ children }: { children: ReactNode }) {
  const { instantRailMenuSwitch } = useThemeLayout()
  const activeRef = useRef<(() => void) | null>(null)
  return <ActiveMenuContext value={instantRailMenuSwitch ? activeRef : null}>{children}</ActiveMenuContext>
}

export default function RailMenuTrigger({ sideOpen, children, ...menu }: MenuProps & { sideOpen: boolean }) {
  const activeRef = use(ActiveMenuContext)
  const trigger = <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
  return sideOpen
    ? trigger
    : <CollapsedMenu key={activeRef ? 'group' : 'single'} activeRef={activeRef} {...menu}>{trigger}</CollapsedMenu>
}

function CollapsedMenu({ children, renderMenu, activeRef, collapsed, onToggle }: MenuProps & { activeRef: ActiveMenuRef }) {
  const { expandRailOnClick } = useThemeLayout()
  const setSideOpen = useUiStore(state => state.setSideOpen)
  const [open, setOpen] = useState(false)
  const timerRef = useRef(0)
  const keyboardRef = useRef(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const clear = useCallback(() => window.clearTimeout(timerRef.current), [])
  const handoff = useCallback(() => {
    // 交接时阻止旧菜单将焦点移回原按钮。
    keyboardRef.current = false
    clear()
    setOpen(false)
  }, [clear])
  const release = useCallback(() => {
    clear()
    if (activeRef?.current === handoff)
      activeRef.current = null
  }, [activeRef, clear, handoff])
  useLayoutEffect(() => release, [release])

  function close() {
    release()
    setOpen(false)
  }

  function show() {
    clear()
    if (activeRef && activeRef.current !== handoff) {
      activeRef.current?.()
      activeRef.current = handoff
    }
    setOpen(true)
  }

  // 快速往返时，下一次指针事件可能早于上一次打开状态的提交。
  const isActive = () => activeRef
    ? activeRef.current === handoff
    : open

  function leave() {
    clear()
    if (isActive() && !keyboardRef.current)
      timerRef.current = window.setTimeout(close, 180)
  }

  // 仅键盘打开时转移焦点，鼠标经过时保留输入框的编辑位置。
  const focus = {
    onOpenAutoFocus(event: Event) {
      if (!keyboardRef.current)
        event.preventDefault()
    },
    onCloseAutoFocus(event: Event) {
      if (!keyboardRef.current)
        event.preventDefault()
    },
  }

  return (
    <Menu.Root modal={false} open={open} onOpenChange={next => !next && close()}>
      <Menu.Trigger
        asChild
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse' || event.buttons)
            return
          clear()
          if (!isActive()) {
            keyboardRef.current = false
            if (activeRef?.current)
              show()
            else
              timerRef.current = window.setTimeout(show, 200)
          }
        }}
        onPointerLeave={leave}
        onPointerDown={(event) => {
          if (event.button === 0 && !event.ctrlKey) {
            event.preventDefault()
            clear()
            return
          }
          close()
        }}
        onClick={(event) => {
          if (expandRailOnClick) {
            keyboardRef.current = false
            close()
            if (collapsed)
              onToggle()
            setSideOpen(true)
            return
          }
          keyboardRef.current = event.detail === 0
          if (keyboardRef.current)
            menuRef.current?.focus()
          show()
        }}
        onContextMenu={close}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault()
            keyboardRef.current = true
            menuRef.current?.focus()
            show()
          }
          else if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) {
            event.preventDefault()
            event.target.click()
          }
        }}
      >
        {children}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          {...focus}
          ref={menuRef}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={8}
          className={cn(MENU_PANEL_CLS, railPanel)}
          onPointerEnter={clear}
          onPointerLeave={leave}
          onKeyDown={() => { keyboardRef.current = true }}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] overscroll-contain **:data-radix-scroll-area-viewport:max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))]">
            {open && renderMenu(close)}
          </ScrollPane>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

export function RailMenuItem({ label, active = false, count, icon, onSelect, children }: {
  label: string
  active?: boolean
  count?: number
  icon?: ReactNode
  onSelect?: (event: Event) => void
  children?: ReactNode
}) {
  const trailing = count != null && <span>{count}</span>
  if (!children) {
    return (
      <Menu.Item className={menuItemCls(active)} textValue={label} title={label} disabled={!onSelect} onSelect={onSelect}>
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {trailing}
      </Menu.Item>
    )
  }
  return (
    <SubMenu
      menu={Menu}
      label={label}
      active={active}
      icon={icon}
      trailing={trailing}
      panelClassName={railPanel}
      offsetFromPanel
      onClick={(event) => {
        event.preventDefault()
        onSelect?.(event.nativeEvent)
      }}
    >
      {children}
    </SubMenu>
  )
}
