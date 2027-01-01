import * as Menu from '@radix-ui/react-dropdown-menu'
import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import SubMenu from '@renderer/components/ui/SubMenu'
import { PDF_THEMES, type PdfThemeItem, setPdfTheme, usePdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { cn } from '@renderer/lib/cn'
import { useThemeMenu as skin } from '@renderer/themes/parts/pdf'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { Check, Palette } from 'lucide-react'
import { useRef, useState } from 'react'
import { TB } from './toolbar'

function ThemeSwatch({ theme }: { theme: PdfThemeItem }) {
  return (
    <span
      aria-hidden="true"
      className={cn('flex-none', skin.swatch, !theme.color && skin.paper)}
      style={{ backgroundColor: theme.color }}
    />
  )
}

/**
 * @description 工具栏和「更多」子菜单共用页面主题选项。
 */
export function useThemeMenu() {
  const pdfTheme = usePdfTheme()
  const [themeOpen, setThemeOpen] = useState(false)
  const themeButtonRef = useRef<HTMLButtonElement>(null)
  const current = PDF_THEMES.find(theme => theme.value === pdfTheme) ?? PDF_THEMES[0]
  const panel = cn(MENU_PANEL_CLS)
  const options = (
    <Menu.RadioGroup value={current.value} aria-label="PDF 页面主题">
      {PDF_THEMES.map(theme => (
        <Menu.RadioItem
          key={theme.value}
          value={theme.value}
          className={menuItemCls(theme.value === current.value)}
          onSelect={() => void setPdfTheme(theme.value)}
        >
          <ThemeSwatch theme={theme} />
          <span className="flex-1">{theme.label}</span>
          <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  )
  const themeButton = (
    <Menu.Root open={themeOpen} onOpenChange={setThemeOpen} modal={false}>
      <Menu.Trigger asChild>
        <Button
          variant="ghost"
          ref={themeButtonRef}
          className={TB}
          aria-label="PDF 页面主题"
          title={`PDF 页面主题：${current.label}（点击选择）`}
        >
          <Palette />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className={panel} align="start" collisionPadding={8} sideOffset={4}>
          <Surface variant="menu" />
          <ScrollPane className="max-h-(--radix-dropdown-menu-content-available-height) **:data-radix-scroll-area-viewport:max-h-(--radix-dropdown-menu-content-available-height)">
            {options}
          </ScrollPane>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
  const themeMenu = (
    <SubMenu
      menu={Menu}
      label="PDF 页面主题"
      accessibleLabel={`PDF 页面主题，当前为${current.label}`}
      icon={<Palette size={16} />}
      trailing={<ThemeSwatch theme={current} />}
    >
      {options}
    </SubMenu>
  )

  return {
    themeButtonRef,
    setThemeOpen,
    themeButton,
    themeMenu,
  }
}
