/**
 * @description 配色方案下拉：预设与自定义方案同列表展示，底部提供新建入口，自定义项可进入编辑弹窗。
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Button } from '@renderer/components/ui/Button'
import { inputVariants } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { cn } from '@renderer/lib/cn'
import { ThemeSchemeSelect as skin } from '@renderer/themes/parts/settings'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { customSchemeRef, type CustomThemeScheme, isCustomSchemeRef, radixSchemeCore, schemeCoresOf, THEME_SCHEMES, type ThemeSchemeCore, type ThemeSchemeRef } from '@shared/lib/themeSchemes'
import { Check, ChevronDown, MoreHorizontal, Plus } from 'lucide-react'
import { useRef, useState } from 'react'

/** 方案四色在触发器与菜单条目中的展示顺序 */
const SWATCH_KEYS = ['bg', 'accent', 'text', 'panel'] as const

function Swatches({ colors, compact }: { colors: ThemeSchemeCore, compact?: boolean }) {
  return (
    <span className={cn('flex flex-none items-center', skin.label)} aria-hidden>
      {SWATCH_KEYS.map(key => (
        <span
          key={key}
          className={cn(skin.spanBorderChipborder, compact ? skin.label2 : skin.label3)}
          style={{ backgroundColor: colors[key] }}
        />
      ))}
    </span>
  )
}

export default function ThemeSchemeSelect({
  value,
  customs,
  onChange,
  onCreate,
  onEdit,
}: {
  /** 当前方案引用 */
  value: ThemeSchemeRef
  /** 自定义方案列表 */
  customs: readonly CustomThemeScheme[]
  /** 选择回调 */
  onChange: (value: ThemeSchemeRef) => void
  /** 新建自定义方案 */
  onCreate: () => void
  /** 编辑自定义方案 */
  onEdit: (scheme: CustomThemeScheme) => void
}) {
  const [open, setOpen] = useState(false)
  const manageRef = useRef<string | null>(null)
  const currentName = isCustomSchemeRef(value)
    ? (customs.find(scheme => customSchemeRef(scheme.id) === value)?.name
      ?? THEME_SCHEMES[0].name)
    : (THEME_SCHEMES.find(scheme => scheme.id === value)?.name ?? THEME_SCHEMES[0].name)

  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          className={cn(
            inputVariants({ size: 'field' }),
            'flex w-full cursor-pointer items-center justify-between',
            skin.ButtonFontNormal,
          )}
          aria-label="配色方案"
        >
          <Swatches colors={schemeCoresOf(value, customs).light} compact />
          <span className={cn('min-w-0 flex-1 text-left', skin.label4)}>{currentName}</span>
          <ChevronDown className={cn('flex-none', skin.ChevronDown)} />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className={cn(
            MENU_PANEL_CLS,
            'w-(--radix-dropdown-menu-trigger-width)',
          )}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-88 **:data-radix-scroll-area-viewport:max-h-88">
            {THEME_SCHEMES.map((scheme) => {
              const active = scheme.id === value
              return (
                <DropdownMenu.Item
                  key={scheme.id}
                  className={menuItemCls(active)}
                  onSelect={() => onChange(scheme.id)}
                >
                  <Swatches colors={scheme.light} />
                  <span className={cn('min-w-0 flex-1', skin.label4)}>{scheme.name}</span>
                  {active
                    ? <Check size={13} className={cn('flex-none', skin.Check)} />
                    : null}
                </DropdownMenu.Item>
              )
            })}
            <DropdownMenu.Separator className={MENU_SEPARATOR_CLS} />
            {customs.map((custom) => {
              const ref = customSchemeRef(custom.id)
              const active = ref === value
              return (
                <DropdownMenu.Item
                  key={custom.id}
                  className={cn(menuItemCls(active), skin.DropdownMenuItem)}
                  onSelect={() => {
                  /* 管理钮的点击优先在 onClick 处理；此处兜底打开编辑并拦掉选中 */
                    if (manageRef.current === custom.id) {
                      manageRef.current = null
                      setOpen(false)
                      onEdit(custom)
                      return
                    }
                    onChange(ref)
                  }}
                >
                  <Swatches
                    colors={radixSchemeCore(custom.neutral, custom.accent, 'light')}
                  />
                  <span className={cn('min-w-0 flex-1', skin.label4)}>{custom.name}</span>
                  {active
                    ? <Check size={13} className={cn('flex-none', skin.Check)} />
                    : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={cn('flex-none', skin.action)}
                    aria-label={`管理 ${custom.name}`}
                    title={`管理 ${custom.name}`}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      manageRef.current = custom.id
                    }}
                    onClick={(event) => {
                      event.stopPropagation()
                      setOpen(false)
                      onEdit(custom)
                      window.setTimeout(() => {
                        if (manageRef.current === custom.id)
                          manageRef.current = null
                      }, 0)
                    }}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenu.Item>
              )
            })}
            <DropdownMenu.Item className={menuItemCls(false)} onSelect={onCreate}>
              <Plus size={13} className={cn('flex-none', skin.Plus)} />
              <span className={cn('min-w-0 flex-1', skin.label4)}>新建自定义…</span>
            </DropdownMenu.Item>
          </ScrollPane>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
