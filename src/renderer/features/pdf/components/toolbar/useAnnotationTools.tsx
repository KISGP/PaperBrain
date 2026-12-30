import type React from 'react'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { useAnnotationTools as skin } from '@renderer/themes/parts/pdf'
import { menuItemCls } from '@renderer/themes/shared/menu'
import { type AnnotationKind } from '@shared/types'
import { Highlighter, Pen, Type, Underline } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PenMenu } from './PenMenu'
import { type PdfToolbarProps, TB } from './toolbar'

/**
 * @description 为工具栏和溢出菜单提供共用的批注操作。
 */
export function useAnnotationTools({ pageCount, annMode, setAnnMode, lastColor, penSettings, onPenSettingsChange, userColors, setMoreOpen }: Pick<PdfToolbarProps, 'pageCount' | 'annMode' | 'setAnnMode' | 'lastColor' | 'penSettings' | 'onPenSettingsChange' | 'userColors'> & { setMoreOpen: (open: boolean) => void }) {
  // 画笔设置面板：画笔激活时随激活弹出（面板外点击即收），与页面主题下拉同一套定位/关闭范式
  const [penPanelOpen, setPenPanelOpen] = useState(false)
  const penButtonRef = useRef<HTMLButtonElement>(null)
  /** 画笔设置面板定位：锚在画笔钮下方并 clamp 视口；画笔退出激活即随收 */
  const [penMenuPosition, setPenMenuPosition] = useState<{
    left: number
    top: number
  } | null>(null)
  const positionPenMenu = useCallback(() => {
    const trigger = penButtonRef.current
    if (!trigger)
      return
    const rect = trigger.getBoundingClientRect()
    setPenMenuPosition({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 244)),
      top: Math.min(rect.bottom + 4, window.innerHeight - 8),
    })
  }, [])
  const penActive = annMode === 'ink'
  useLayoutEffect(() => {
    if (penPanelOpen && penActive)
      positionPenMenu()
  }, [penPanelOpen, penActive, positionPenMenu])
  useEffect(() => {
    if (!penPanelOpen)
      return
    const reposition = () => positionPenMenu()
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [penPanelOpen, positionPenMenu])
  /** 连续标注模式工具（高亮/下划线/画笔共用一套渲染）：工具栏图标钮与菜单文字钮两态同源，改行为只改此处 */
  const annModeTool = (
    mode: AnnotationKind,
    Icon: typeof Highlighter,
    label: string,
  ): { toolbar: React.ReactElement, menu: React.ReactElement } => {
    const active = annMode === mode
    const toggle = () => {
      setPenPanelOpen(false)
      setAnnMode(m => (m === mode
        ? 'none'
        : mode))
    }
    const toolbar = (
      <Button
        variant="ghost"
        size="icon-sm"
        key={`tb-${mode}`}
        className={cn('flex-none', active && skin.activeTool)}
        style={active
          ? { color: lastColor }
          : undefined}
        aria-label={label}
        aria-pressed={active}
        title={active
          ? `${label}：选中文字直接创建（再点退出）`
          : `${label}：点击激活，选中文字直接创建`}
        onClick={toggle}
      >
        <Icon />
      </Button>
    )
    const menu = (
      <Button
        variant="ghost"
        key={`menu-${mode}`}
        type="button"
        className={menuItemCls(active)}
        style={active
          ? { color: lastColor }
          : undefined}
        aria-pressed={active}
        onClick={() => {
          toggle()
          setMoreOpen(false)
        }}
      >
        <Icon />
        {' '}
        {label}
      </Button>
    )
    return { toolbar, menu }
  }
  const highlightTool = annModeTool('highlight', Highlighter, '高亮连续标注')
  const underlineTool = annModeTool('underline', Underline, '下划线连续标注')
  const textActive = annMode === 'text'
  const toggleText = () => {
    setPenPanelOpen(false)
    setAnnMode(mode => (mode === 'text'
      ? 'none'
      : 'text'))
  }
  const textTool = {
    toolbar: (
      <Button
        variant="ghost"
        className={cn(TB, textActive && skin.activeTool)}
        style={textActive
          ? { color: lastColor }
          : undefined}
        aria-label={textActive ? '关闭文字标注' : '文字标注'}
        aria-pressed={textActive}
        title={textActive ? '文字标注：开启中（点击页面放置文本框，再点退出）' : '文字标注（点击激活，再点击页面放置文本框）'}
        disabled={!pageCount}
        onClick={toggleText}
      >
        <Type />
      </Button>
    ),
    menu: (
      <Button
        variant="ghost"
        type="button"
        className={menuItemCls(textActive)}
        aria-pressed={textActive}
        disabled={!pageCount}
        onClick={() => {
          toggleText()
          setMoreOpen(false)
        }}
      >
        <Type />
        {' '}
        文字标注
      </Button>
    ),
  }
  /** 画笔涂写：激活后页面区指针归画笔（拖动即出笔迹），滚轮/滚动条照常滚页；设置面板随激活弹出 */
  const togglePen = () => {
    const next = penActive ? 'none' : 'ink'
    setAnnMode(next)
    setPenPanelOpen(next === 'ink')
  }
  const penTool = {
    toolbar: (
      <>
        <Button
          variant="ghost"
          ref={penButtonRef}
          className={cn(TB, penActive && skin.activeTool)}
          style={penActive
            ? { color: penSettings.color }
            : undefined}
          aria-label={penActive ? '关闭画笔涂写' : '画笔涂写'}
          aria-pressed={penActive}
          aria-expanded={penActive}
          title={
            penActive
              ? '画笔涂写：开启中（点击关闭；按住拖动出笔迹，1 秒内连续笔画记为同一条批注）'
              : '画笔涂写（点击激活，按住拖动出笔迹；面板可调色/粗细/笔型参数）'
          }
          disabled={!pageCount}
          onClick={togglePen}
        >
          <Pen />
        </Button>
        {penActive
          && penPanelOpen
          && createPortal(
            <>
              <div
                className="fixed inset-0 z-40"
                onMouseDown={() => setPenPanelOpen(false)}
              />
              <div
                role="group"
                aria-label="画笔设置"
                className={cn('fixed z-50 w-60', skin.palette)}
                style={{ left: penMenuPosition?.left ?? 0, top: penMenuPosition?.top ?? 0 }}
              >
                <PenMenu penSettings={penSettings} onPenSettingsChange={onPenSettingsChange} userColors={userColors} close={() => setPenPanelOpen(false)} />
              </div>
            </>,
            document.body,
          )}
      </>
    ),
    menu: (
      <Button
        variant="ghost"
        type="button"
        className={menuItemCls(penActive)}
        style={penActive
          ? { color: penSettings.color }
          : undefined}
        aria-pressed={penActive}
        onClick={() => {
          togglePen()
          setMoreOpen(false)
        }}
      >
        <Pen />
        {' '}
        画笔涂写
      </Button>
    ),
  }

  return {
    highlightTool,
    underlineTool,
    textTool,
    penTool,
  }
}
