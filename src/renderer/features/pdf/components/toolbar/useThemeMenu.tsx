import { Button } from '@renderer/components/ui/Button'
import { PDF_THEMES, setPdfTheme, usePdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { cn } from '@renderer/lib/cn'
import { menuItemCls } from '@renderer/styles/menu'
import { Palette } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { TB } from './toolbar'

/**
 * @description 同步工具栏和溢出菜单的 PDF 主题选项。
 */
export function useThemeMenu(setMoreOpen: (open: boolean) => void) {
  // PDF 页面主题下拉：档位清单来自 pdfTheme 单一事实源，选择即持久化并广播跨窗同步
  const pdfTheme = usePdfTheme()
  const [themeOpen, setThemeOpen] = useState(false)
  const themeButtonRef = useRef<HTMLButtonElement>(null)
  const themeMenuRef = useRef<HTMLDivElement>(null)
  const [themeMenuPosition, setThemeMenuPosition] = useState<{
    left: number
    top: number
  } | null>(null)
  const currentItem
    = PDF_THEMES.find(t => t.value === pdfTheme) ?? PDF_THEMES[0]
  /** PDF 页面主题档位选项钮：溢出菜单与顶栏 portal 两处共用，仅类名与收尾动作不同 */
  const themeOption = (
    theme: (typeof PDF_THEMES)[number],
    className: string,
    onSelect: () => void,
  ) => (
    <Button
      variant="ghost"
      key={theme.value}
      type="button"
      role="menuitemradio"
      aria-checked={theme.value === pdfTheme}
      className={className}
      onClick={onSelect}
    >
      <span
        className={cn(
          'size-3.5 flex-none rounded-full border border-panel-border',
          !theme.color && 'bg-white',
        )}
        style={theme.color
          ? { background: theme.color }
          : undefined}
      />
      {theme.label}
    </Button>
  )
  const positionThemeMenu = useCallback(() => {
    const trigger = themeButtonRef.current
    const menu = themeMenuRef.current
    if (!trigger || !menu)
      return
    const rect = trigger.getBoundingClientRect()
    const margin = 8
    const gap = 4
    const menuWidth = menu.offsetWidth
    const menuHeight = menu.offsetHeight
    let left = rect.left
    if (left + menuWidth > window.innerWidth - margin) {
      left = window.innerWidth - margin - menuWidth
    }
    left = Math.max(margin, left)
    let top = rect.bottom + gap
    if (top + menuHeight > window.innerHeight - margin) {
      top
        = rect.top - gap - menuHeight >= margin
          ? rect.top - gap - menuHeight
          : Math.max(margin, window.innerHeight - margin - menuHeight)
    }
    setThemeMenuPosition({ left, top })
  }, [])
  useLayoutEffect(() => {
    if (themeOpen)
      positionThemeMenu()
  }, [themeOpen, positionThemeMenu])
  useEffect(() => {
    if (!themeOpen)
      return
    const reposition = () => positionThemeMenu()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        setThemeOpen(false)
    }
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [themeOpen, positionThemeMenu])
  const themeButton = (
    <>
      <Button
        variant="ghost"
        ref={themeButtonRef}
        className={TB}
        aria-label="PDF 页面主题"
        aria-haspopup="menu"
        aria-expanded={themeOpen}
        title={`PDF 页面主题：${currentItem.label}（点击选择）`}
        onClick={() => setThemeOpen(open => !open)}
      >
        <Palette />
      </Button>
      {themeOpen
        && createPortal(
          <>
            <div
              className="fixed inset-0 z-40"
              onMouseDown={() => setThemeOpen(false)}
            />
            <div
              ref={themeMenuRef}
              role="menu"
              className="fixed z-50 w-34 rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
              style={{
                left: themeMenuPosition?.left ?? 0,
                top: themeMenuPosition?.top ?? 0,
                visibility: themeMenuPosition ? 'visible' : 'hidden',
              }}
            >
              {PDF_THEMES.map(theme =>
                themeOption(
                  theme,
                  cn(
                    'h-auto w-full justify-start gap-1.5 px-1.5 py-1 text-left text-sm',
                    theme.value === pdfTheme && 'bg-active text-text',
                  ),
                  () => {
                    void setPdfTheme(theme.value)
                    setThemeOpen(false)
                  },
                ),
              )}
            </div>
          </>,
          document.body,
        )}
    </>
  )
  const themeMenu = (
    <div role="group" aria-label="PDF 页面主题">
      <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted">
        <Palette size={15} />
        {' '}
        PDF 页面主题
      </div>
      {PDF_THEMES.map(theme =>
        themeOption(theme, menuItemCls(theme.value === pdfTheme), () => {
          void setPdfTheme(theme.value)
          setMoreOpen(false)
        }),
      )}
    </div>
  )

  return {
    themeButtonRef,
    setThemeOpen,
    themeButton,
    themeMenu,
  }
}
