/**
 * @description 阅读窗工具栏：侧栏开关 / 翻页 / 缩放 / 批注 / PDF 页面主题等阅读工具。
 */

import type React from 'react'
import { Button, buttonVariants } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { PDF_THEMES, setPdfTheme, usePdfTheme } from '@renderer/lib/pdfTheme'
import { PEN_REF_PAGE_WIDTH, penOptionsOf, type PenSettings, penWidthFromSlider, penWidthToSlider, strokeD } from '@renderer/lib/penStroke'
import { MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { EXTRACT_MODEL_LABELS } from '@shared/extractModels'
import { type AnnColor } from '@shared/lib/annColors'
import { type AnnotationKind } from '@shared/types'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Flashlight,
  GalleryHorizontal,
  Highlighter,
  Lambda,
  Maximize2,
  MessagesSquare,
  Minus,
  MoreHorizontal,
  MoveHorizontal,
  MoveVertical,
  Palette,
  PanelLeft,
  PanelRight,
  Pen,
  Plus,
  Type,
  Underline,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

const TB = buttonVariants({ variant: 'ghost', size: 'icon-sm' })

/** 模型未装时禁用钮的提示尾缀（下载入口在设置页）。 */
const MODEL_DOWNLOAD_HINT = '，前往设置 → 检测与提取 → 模型下载'

/**
 * @description 画笔面板滑条行：0~100 整数拖动，onChange 回传 0~1 小数；
 *  细轨填充比例经 --pb-fill 随值更新（样式在 index.css .pen-range）。
 */
function PenSlider({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div className="flex items-center gap-2 px-1 py-0.5">
      <span className="w-9 flex-none text-xs text-muted">{label}</span>
      <input
        type="range"
        min={0}
        max={100}
        value={pct}
        aria-label={label}
        className="pen-range min-w-0 flex-1"
        style={{ '--pb-fill': `${pct}%` } as React.CSSProperties}
        onChange={e => onChange(Number(e.target.value) / 100)}
      />
    </div>
  )
}

/**
 * @description 面板预览样笔点列（224×48 正弦曲线，像素坐标，模块级固定）。
 */
const PEN_PREVIEW_PTS: number[][] = (() => {
  const pts: number[][] = []
  const n = 64
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push([10 + t * 204, 24 + Math.sin(t * Math.PI * 2) * 12 + Math.sin(t * 9) * 1.2, 0.5])
  }
  return pts
})()

/**
 * @description 溢出收缩阈值表：值 = 收起该工具所需的 hiddenToolCount 下限（1 起且不重复），
 *  顺序即工具栏 JSX 从右到左的收起序——增删/重排按钮只改本表，序数不再散落测量逻辑。
 */
const TOOL_HIDE_AT = {
  theme: 1,
  formula: 2,
  attachHit: 3,
  imagePreview: 4,
  laser: 5,
  pen: 6,
  text: 7,
  underline: 8,
  highlight: 9,
  annotations: 10,
  horizontal: 11,
  dual: 12,
} as const

/** 分组界工具：其收起/恢复同时增减一条分隔线的宽度（测量逻辑按此计价，替代魔法序数）。 */
const DIVIDER_BEFORE_KEYS: Array<keyof typeof TOOL_HIDE_AT> = ['annotations', 'horizontal']

export default function ReaderToolbar({
  sidebarOpen,
  onToggleSidebar,
  pageCount,
  page,
  goPage,
  scale,
  setScale,
  fitMode,
  setFitMode,
  onToggleFitWidth,
  fitDisabled,
  annotationsVisible,
  onToggleAnnotations,
  viewMode,
  onToggleDual,
  onToggleHorizontal,
  annMode,
  setAnnMode,
  lastColor,
  laserOn,
  onToggleLaser,
  penSettings,
  onPenSettingsChange,
  userColors,
  formulaPickEnabled,
  onToggleFormulaPick,
  attachHitEnabled,
  onToggleAttachHit,
  imagePreviewEnabled,
  onToggleImagePreview,
  layoutModelReady,
  formulaModelReady,
  rightPanelOpen,
  agentUndocked,
  onToggleRightPanel,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
  pageCount: number
  page: number
  goPage: (n: number) => void
  scale: number
  setScale: React.Dispatch<React.SetStateAction<number>>
  fitMode: 'none' | 'width' | 'height'
  setFitMode: React.Dispatch<React.SetStateAction<'none' | 'width' | 'height'>>
  onToggleFitWidth: () => void
  fitDisabled: boolean
  annotationsVisible: boolean
  onToggleAnnotations: () => void
  /** 视图形态：vertical=纵向单栏（默认）/ dual=纵向双栏 / horizontal=横向滚动 */
  viewMode: 'vertical' | 'dual' | 'horizontal'
  /** 切到纵向双栏（已处于双栏则切回纵向单栏） */
  onToggleDual: () => void
  /** 切到横向滚动（已处于横向则切回纵向单栏） */
  onToggleHorizontal: () => void
  annMode: AnnotationKind | 'none'
  setAnnMode: React.Dispatch<React.SetStateAction<AnnotationKind | 'none'>>
  /** 会话内记忆色（高亮/下划线共用一份；激活钮图标着色，重启回默认） */
  lastColor: string
  /** 激光笔指读态（会话内记忆，不持久化）：开启后页面区指针归激光笔，滚轮/滚动条照常滚页 */
  laserOn: boolean
  onToggleLaser: () => void
  /** 画笔设置（localStorage 持久化，跟随设备）：色/宽/笔型参数，面板调整即回写 */
  penSettings: PenSettings
  onPenSettingsChange: (patch: Partial<PenSettings>) => void
  /** 标注色板（settings.annotationColors；画笔色板行同源） */
  userColors: AnnColor[]
  /** 公式点击识别生效态（开关偏好 ∧ 版面/公式模型就绪）。 */
  formulaPickEnabled: boolean
  onToggleFormulaPick: () => void
  /** 「添加到聊天」区域入口生效态（开关偏好 ∧ 版面模型就绪；悬停高亮+右键菜单）。 */
  attachHitEnabled: boolean
  onToggleAttachHit: () => void
  /** 图表点击全屏预览生效态（开关偏好 ∧ 版面模型就绪）。 */
  imagePreviewEnabled: boolean
  onToggleImagePreview: () => void
  /** 版面检测模型是否已安装：未装时图表预览与添加到聊天区域入口禁用。 */
  layoutModelReady: boolean
  /** 公式识别模型是否已安装：未装时公式点击识别禁用。 */
  formulaModelReady: boolean
  rightPanelOpen: boolean
  /** 聊天弹在独立窗：开关显示激活态，点击=收回停靠 */
  agentUndocked?: boolean
  onToggleRightPanel: () => void
}) {
  // PDF 页面主题下拉：档位清单来自 pdfTheme 单一事实源，选择即持久化并广播跨窗同步
  const pdfTheme = usePdfTheme()
  const [themeOpen, setThemeOpen] = useState(false)
  // 画笔设置面板：画笔激活时随激活弹出（面板外点击即收），与页面主题下拉同一套定位/关闭范式
  const [penPanelOpen, setPenPanelOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [hiddenToolCount, setHiddenToolCount] = useState(0)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const themeButtonRef = useRef<HTMLButtonElement>(null)
  const themeMenuRef = useRef<HTMLDivElement>(null)
  const penButtonRef = useRef<HTMLButtonElement>(null)
  const spacerRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const dividerRef = useRef<HTMLDivElement>(null)
  const [themeMenuPosition, setThemeMenuPosition] = useState<{
    left: number
    top: number
  } | null>(null)
  /* 溢出收缩：工具按 TOOL_HIDE_AT 的阈值顺序逐一收入「更多」菜单，阈值序即 JSX 出现序；
     分组界（批注开关/视图形态前）收起时还需把分隔线宽度计入 */
  const hide = (k: keyof typeof TOOL_HIDE_AT) => hiddenToolCount >= TOOL_HIDE_AT[k]
  const hideTheme = hide('theme')
  const hideFormula = hide('formula')
  const hideAttachHit = hide('attachHit')
  const hideImagePreview = hide('imagePreview')
  const hideLaser = hide('laser')
  const hidePen = hide('pen')
  const hideText = hide('text')
  const hideUnderline = hide('underline')
  const hideHighlight = hide('highlight')
  const hideAnnotations = hide('annotations')
  const hideHorizontal = hide('horizontal')
  const hideDual = hide('dual')
  const hasHiddenViewMode = hideDual || hideHorizontal
  const hasHiddenModeTool
    = hideHighlight || hideUnderline || hideText || hidePen || hideLaser || hideFormula || hideAttachHit || hideImagePreview
  const hasVisibleViewMode = !hideDual || !hideHorizontal
  const hasVisibleReadingTool
    = !hideAnnotations
      || !hideHighlight
      || !hideUnderline
      || !hideText
      || !hidePen
      || !hideLaser
      || !hideFormula
      || !hideAttachHit
      || !hideImagePreview
      || !hideTheme
  const hasVisibleSecondary = hasVisibleViewMode || hasVisibleReadingTool
  /** 版面检测模型未装（检测框类工具禁用）。 */
  const layoutModelMissing = !layoutModelReady
  /** 版面检测与公式识别任一未装（公式点击识别禁用）。 */
  const formulaModelMissing = layoutModelMissing || !formulaModelReady
  const currentItem
    = PDF_THEMES.find(t => t.value === pdfTheme) ?? PDF_THEMES[0]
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
  /** 面板预览样笔：按当前设置真实重放（预览恒为速度模拟形态；落笔时按设备自动推导压感来源） */
  const penPreviewD = useMemo(
    () =>
      strokeD(
        PEN_PREVIEW_PTS,
        penSettings.width * PEN_REF_PAGE_WIDTH,
        penOptionsOf(penSettings, true),
        true,
      ),
    [penSettings],
  )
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
        className={cn('flex-none', active && 'bg-active')}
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
        className={cn(TB, textActive && 'bg-active')}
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
          className={cn(TB, penActive && 'bg-active')}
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
                className="fixed z-50 w-60 rounded-md border border-panel-border bg-panel p-2 shadow-pb-float"
                style={{ left: penMenuPosition?.left ?? 0, top: penMenuPosition?.top ?? 0 }}
              >
                <div className="flex flex-wrap items-center gap-1 px-1 pb-1.5">
                  {userColors.map(c => (
                    <Button
                      key={c.c}
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`画笔颜色 ${c.desc || c.c}`}
                      title={c.desc
                        ? `${c.c} · ${c.desc}`
                        : c.c}
                      className="size-5 rounded-full transition-transform duration-100 hover:scale-110 active:scale-95"
                      onClick={() => onPenSettingsChange({ color: c.c })}
                    >
                      <span
                        className={cn(
                          'size-5 rounded-full',
                          penSettings.color.toLowerCase() === c.c.toLowerCase()
                            ? 'ring-[1.5px] ring-text'
                            : 'ring-1 ring-black/10',
                        )}
                        style={{ background: c.c }}
                      />
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ml-auto size-5"
                    aria-label="关闭画笔设置"
                    title="关闭画笔设置"
                    onClick={() => setPenPanelOpen(false)}
                  >
                    <X size={14} />
                  </Button>
                </div>
                {/* 实时样笔预览：色/宽/笔型参数任何改动立即按真实参数重画（笔宽按 800px 基准页宽 1:1 展示） */}
                <div aria-hidden="true" className="mb-1.5 overflow-hidden rounded-md border border-hairline bg-panel-soft">
                  <svg width="100%" height="48" viewBox="0 0 224 48" preserveAspectRatio="none">
                    <path d={penPreviewD} fill={penSettings.color} />
                  </svg>
                </div>
                <PenSlider
                  label="粗细"
                  value={penWidthToSlider(penSettings.width)}
                  onChange={v => onPenSettingsChange({
                    width: penWidthFromSlider(v),
                  })}
                />
                <PenSlider
                  label="压感"
                  value={penSettings.thinning}
                  onChange={v => onPenSettingsChange({ thinning: v })}
                />
                <PenSlider
                  label="平滑"
                  value={penSettings.smoothing}
                  onChange={v => onPenSettingsChange({ smoothing: v })}
                />
                <PenSlider
                  label="跟手"
                  value={penSettings.streamline}
                  onChange={v => onPenSettingsChange({ streamline: v })}
                />
                <PenSlider
                  label="收尖"
                  value={penSettings.taper}
                  onChange={v => onPenSettingsChange({ taper: v })}
                />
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
  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar)
      return
    const container = toolbar.parentElement
    const measureWidth = () => {
      const toolbarGap
        = Number.parseFloat(getComputedStyle(toolbar).columnGap) || 0
      const containerGap = container
        ? Number.parseFloat(getComputedStyle(container).columnGap) || 0
        : 0
      const divider = dividerRef.current
      const dividerStyle = divider
        ? getComputedStyle(divider)
        : null
      const dividerWidth
        = divider && dividerStyle
          ? divider.getBoundingClientRect().width
          + (Number.parseFloat(dividerStyle.marginLeft) || 0)
          + (Number.parseFloat(dividerStyle.marginRight) || 0)
          + toolbarGap
          : 0
      const moreButtonWidth
        = moreButtonRef.current?.getBoundingClientRect().width ?? 28
      const toolbarButtonWidth
        = themeButtonRef.current?.getBoundingClientRect().width
          ?? moreButtonWidth
      const toolbarButtonCost = toolbarButtonWidth + toolbarGap
      const moreButtonCost = moreButtonWidth + containerGap
      const restoreReserve = 40
      let nextHiddenToolCount = hiddenToolCount

      const overflow = toolbar.scrollWidth - toolbar.clientWidth
      if (overflow > 0) {
        let remainingOverflow = overflow
        while (
          remainingOverflow > 0
          && nextHiddenToolCount < TOOL_HIDE_AT.annotations
        ) {
          const hiddenToolCost = toolbarButtonCost
          if (nextHiddenToolCount === 0) {
            remainingOverflow += moreButtonCost - hiddenToolCost
          }
          else {
            remainingOverflow -= hiddenToolCost
          }
          nextHiddenToolCount += 1
          if (
            DIVIDER_BEFORE_KEYS.some(k => TOOL_HIDE_AT[k] === nextHiddenToolCount)
          ) {
            remainingOverflow -= dividerWidth
          }
        }
      }
      else if (nextHiddenToolCount > 0) {
        let availableWidth = spacerRef.current?.clientWidth ?? 0
        while (nextHiddenToolCount > 1) {
          const restoredToolCost = toolbarButtonCost
          const restoresDivider = DIVIDER_BEFORE_KEYS.some(
            k => TOOL_HIDE_AT[k] === nextHiddenToolCount,
          )
          const dividerCost = restoresDivider ? dividerWidth : 0
          const restoreThreshold
            = Math.max(restoreReserve, moreButtonCost + restoredToolCost)
              + dividerCost
          if (availableWidth < restoreThreshold)
            break
          nextHiddenToolCount -= 1
          availableWidth -= restoredToolCost + dividerCost
        }
        const themeButtonCost = toolbarButtonCost - moreButtonCost
        if (
          nextHiddenToolCount === 1
          && availableWidth >= restoreReserve + Math.max(0, themeButtonCost)
        ) {
          nextHiddenToolCount = 0
        }
      }

      if (nextHiddenToolCount !== hiddenToolCount) {
        setHiddenToolCount(nextHiddenToolCount)
        setMoreOpen(false)
        setThemeOpen(false)
      }
    }
    const observer = new ResizeObserver(measureWidth)
    if (container)
      observer.observe(container)
    measureWidth()
    return () => observer.disconnect()
  }, [hiddenToolCount, pageCount])
  const moreMenu = hiddenToolCount > 0 && (
    <div className="relative flex-none">
      <Button
        variant="ghost"
        ref={moreButtonRef}
        className={cn(TB, moreOpen && 'bg-active text-text')}
        aria-label="更多阅读工具"
        aria-expanded={moreOpen}
        aria-controls="reader-toolbar-more-menu"
        title="更多阅读工具"
        onClick={() => setMoreOpen(open => !open)}
      >
        <MoreHorizontal />
      </Button>
      {moreOpen && (
        <>
          <div
            className="fixed inset-0 z-40"
            onMouseDown={() => setMoreOpen(false)}
          />
          <div
            id="reader-toolbar-more-menu"
            role="group"
            aria-label="更多阅读工具"
            className="absolute top-full right-0 z-50 mt-1 max-h-[calc(100vh-3rem)] w-60 overflow-y-auto rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
          >
            {hideDual && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(viewMode === 'dual')}
                aria-pressed={viewMode === 'dual'}
                disabled={!pageCount}
                onClick={() => {
                  onToggleDual()
                  setMoreOpen(false)
                }}
              >
                <BookOpen />
                {' '}
                双栏视图
              </Button>
            )}
            {hideHorizontal && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(viewMode === 'horizontal')}
                aria-pressed={viewMode === 'horizontal'}
                disabled={!pageCount}
                onClick={() => {
                  onToggleHorizontal()
                  setMoreOpen(false)
                }}
              >
                <GalleryHorizontal />
                {' '}
                横向滚动
              </Button>
            )}
            {hasHiddenViewMode && hideAnnotations && (
              <div className={MENU_SEPARATOR_CLS} />
            )}
            {hideAnnotations && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(annotationsVisible)}
                aria-pressed={annotationsVisible}
                onClick={() => {
                  onToggleAnnotations()
                  setMoreOpen(false)
                }}
              >
                {annotationsVisible
                  ? <Eye />
                  : <EyeOff />}
                {annotationsVisible ? '隐藏批注' : '显示批注'}
              </Button>
            )}
            {hideAnnotations && hasHiddenModeTool && (
              <div className={MENU_SEPARATOR_CLS} />
            )}
            {hideHighlight && highlightTool.menu}
            {hideUnderline && underlineTool.menu}
            {hideText && textTool.menu}
            {hidePen && penTool.menu}
            {hideLaser && (
              <Button
                variant="ghost"
                type="button"
                className={cn(menuItemCls(laserOn), laserOn && 'text-danger-text')}
                aria-pressed={laserOn}
                disabled={!pageCount}
                onClick={() => {
                  onToggleLaser()
                  setMoreOpen(false)
                }}
              >
                <Flashlight />
                {' '}
                激光笔指读
              </Button>
            )}
            {hideFormula && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(formulaPickEnabled)}
                aria-pressed={formulaPickEnabled}
                title={
                  formulaModelMissing
                    ? `公式点击识别：需要${EXTRACT_MODEL_LABELS.layout}和${EXTRACT_MODEL_LABELS.formula}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || formulaModelMissing}
                onClick={() => {
                  onToggleFormulaPick()
                  setMoreOpen(false)
                }}
              >
                <Lambda />
                {' '}
                公式点击识别
              </Button>
            )}
            {hideAttachHit && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(attachHitEnabled)}
                aria-pressed={attachHitEnabled}
                title={
                  layoutModelMissing
                    ? `添加到聊天：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || layoutModelMissing}
                onClick={() => {
                  onToggleAttachHit()
                  setMoreOpen(false)
                }}
              >
                <MessagesSquare />
                {' '}
                添加到聊天
              </Button>
            )}
            {hideImagePreview && (
              <Button
                variant="ghost"
                type="button"
                className={menuItemCls(imagePreviewEnabled)}
                aria-pressed={imagePreviewEnabled}
                title={
                  layoutModelMissing
                    ? `图表全屏预览：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || layoutModelMissing}
                onClick={() => {
                  onToggleImagePreview()
                  setMoreOpen(false)
                }}
              >
                <Maximize2 />
                {' '}
                图表全屏预览
              </Button>
            )}
            {hideTheme && hideFormula && (
              <div className={MENU_SEPARATOR_CLS} />
            )}
            {hideTheme && (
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
            )}
          </div>
        </>
      )}
    </div>
  )
  return (
    <div
      role="toolbar"
      aria-label="阅读工具"
      className="flex h-10 flex-none items-center gap-1 border-b border-hairline bg-panel px-2"
    >
      <div className="flex h-full flex-none items-center gap-1 whitespace-nowrap">
        {/* 侧边栏开关：位于工具区最左 */}
        <Button
          variant="ghost"
          className={cn(TB, sidebarOpen && 'bg-active text-text')}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-pressed={sidebarOpen}
          title={
            sidebarOpen
              ? '侧边栏：显示中（点击收起）'
              : '侧边栏：已收起（点击展开）'
          }
          disabled={!pageCount}
          onClick={onToggleSidebar}
        >
          <PanelLeft />
        </Button>
        <div ref={dividerRef} className="mx-2 h-5 w-px bg-hairline" />
        <div
          className="flex flex-none items-center gap-1 whitespace-nowrap"
          role="group"
          aria-label="分页"
        >
          <Button
            variant="ghost"
            className={TB}
            aria-label="上一页"
            onClick={() => goPage(page - 1)}
            disabled={!pageCount}
          >
            <ChevronLeft />
          </Button>
          <Input
            className="h-7 w-10 flex-none px-0 text-center text-sm"
            aria-label="当前页码"
            value={page}
            onChange={e => goPage(parseInt(e.target.value || '1', 10))}
          />
          <span className="flex-none text-sm whitespace-nowrap text-faint">
            /
            {' '}
            {pageCount || 0}
          </span>
          <Button
            variant="ghost"
            className={TB}
            aria-label="下一页"
            onClick={() => goPage(page + 1)}
            disabled={!pageCount}
          >
            <ChevronRight />
          </Button>
        </div>
        <div className="mx-2 h-5 w-px bg-hairline" />
        <div className="flex flex-none items-center gap-1">
          <Button
            variant="ghost"
            className={TB}
            aria-label="缩小"
            onClick={() => {
              setFitMode('none')
              setScale(s => Math.max(0.4, +(s - 0.2).toFixed(2)))
            }}
          >
            <Minus />
          </Button>
          <span className="w-10 flex-none text-center text-sm text-muted tabular-nums">
            {Math.round(scale * 100)}
            %
          </span>
          <Button
            variant="ghost"
            className={TB}
            aria-label="放大"
            onClick={() => {
              setFitMode('none')
              setScale(s => Math.min(4, +(s + 0.2).toFixed(2)))
            }}
          >
            <Plus />
          </Button>
          <Button
            variant="ghost"
            className={TB}
            aria-label="适应宽度"
            aria-pressed={fitMode === 'width'}
            title="适应宽度"
            disabled={fitDisabled}
            onClick={onToggleFitWidth}
          >
            <MoveHorizontal />
          </Button>
          <Button
            variant="ghost"
            className={TB}
            aria-label="适应高度"
            aria-pressed={fitMode === 'height'}
            title="适应高度"
            disabled={fitDisabled}
            onClick={() =>
              setFitMode(m => (m === 'height'
                ? 'none'
                : 'height'))}
          >
            <MoveVertical />
          </Button>
        </div>
      </div>
      {hasVisibleSecondary && <div className="mx-2 h-5 w-px bg-hairline" />}
      <div
        ref={toolbarRef}
        tabIndex={0}
        className="flex h-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden"
      >
        {/* 视图形态：纵向双栏 / 横向滚动（互斥，再点回纵向单栏；偏好不记忆，每次打开默认纵向单栏） */}
        {!hideDual && (
          <Button
            variant="ghost"
            className={cn(TB, viewMode === 'dual' && 'bg-active text-text')}
            aria-label="双栏视图"
            aria-pressed={viewMode === 'dual'}
            title="双栏视图（纵向滚动，1-2 / 3-4 配对）"
            disabled={!pageCount}
            onClick={onToggleDual}
          >
            <BookOpen />
          </Button>
        )}
        {!hideHorizontal && (
          <Button
            variant="ghost"
            className={cn(
              TB,
              viewMode === 'horizontal' && 'bg-active text-text',
            )}
            aria-label="横向滚动"
            aria-pressed={viewMode === 'horizontal'}
            title="横向滚动（单行排列，滚轮即横滚）"
            disabled={!pageCount}
            onClick={onToggleHorizontal}
          >
            <GalleryHorizontal />
          </Button>
        )}
        {hasVisibleViewMode && hasVisibleReadingTool && (
          <div className="mx-2 h-5 w-px bg-hairline" />
        )}
        {!hideAnnotations && (
          <Button
            variant="ghost"
            className={cn(TB, annotationsVisible && 'bg-active text-text')}
            aria-label={annotationsVisible ? '隐藏批注' : '显示批注'}
            aria-pressed={annotationsVisible}
            title={
              annotationsVisible
                ? '批注：显示中（点击隐藏）'
                : '批注：已隐藏（点击显示）'
            }
            onClick={onToggleAnnotations}
          >
            {annotationsVisible
              ? <Eye />
              : <EyeOff />}
          </Button>
        )}
        {/* 连续标注激活态：互斥、可全灭；会话内记忆。未激活时拖选弹创建浮条（随时可标注）。
      激活时图标着当前记忆色，拖选文字直接创建；再点已激活的模式可退出。 */}
        {!hideHighlight && highlightTool.toolbar}
        {!hideUnderline && underlineTool.toolbar}
        {!hideText && textTool.toolbar}
        {/* 画笔涂写：激活后页面区指针归画笔，按住拖动出笔迹并聚合落批注；线宽浮层锚在按钮下方 */}
        {!hidePen && penTool.toolbar}
        {/* 激光笔指读：按住拖动出渐隐轨迹，页面区指针归激光笔；滚轮/滚动条照常滚页 */}
        {!hideLaser && (
          <Button
            variant="ghost"
            className={cn(TB, laserOn && 'bg-active text-danger-text')}
            aria-label={laserOn ? '关闭激光笔指读' : '激光笔指读'}
            aria-pressed={laserOn}
            title={
              laserOn
                ? '激光笔指读：开启中（点击关闭；按住拖动出轨迹，滚轮/滚动条照常滚页）'
                : '激光笔指读（按住拖动出轨迹，滚轮/滚动条照常滚页）'
            }
            disabled={!pageCount}
            onClick={onToggleLaser}
          >
            <Flashlight />
          </Button>
        )}
        {!hideImagePreview && (
          <Button
            variant="ghost"
            className={cn(TB, imagePreviewEnabled && 'bg-active text-text')}
            aria-label={imagePreviewEnabled ? '关闭图表点击全屏预览' : '开启图表点击全屏预览'}
            aria-pressed={imagePreviewEnabled}
            title={
              layoutModelMissing
                ? `图表全屏预览：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                : imagePreviewEnabled
                  ? '图表全屏预览：开启（点击图表区域直开全屏；点击关闭）'
                  : '图表全屏预览：关闭（点击开启）'
            }
            disabled={!pageCount || layoutModelMissing}
            onClick={onToggleImagePreview}
          >
            <Maximize2 />
          </Button>
        )}
        {!hideAttachHit && (
          <Button
            variant="ghost"
            className={cn(TB, attachHitEnabled && 'bg-active text-text')}
            aria-label={attachHitEnabled ? '关闭添加到聊天区域入口' : '开启添加到聊天区域入口'}
            aria-pressed={attachHitEnabled}
            title={
              layoutModelMissing
                ? `添加到聊天：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                : attachHitEnabled
                  ? '添加到聊天：开启（悬停图表/公式区域出高亮，右键可添加到聊天；点击关闭）'
                  : '添加到聊天：关闭（点击开启）'
            }
            disabled={!pageCount || layoutModelMissing}
            onClick={onToggleAttachHit}
          >
            <MessagesSquare />
          </Button>
        )}
        {!hideFormula && (
          <Button
            variant="ghost"
            className={cn(TB, formulaPickEnabled && 'bg-active text-text')}
            aria-label={
              formulaPickEnabled ? '关闭公式点击识别' : '开启公式点击识别'
            }
            aria-pressed={formulaPickEnabled}
            title={
              formulaModelMissing
                ? `公式点击识别：需要${EXTRACT_MODEL_LABELS.layout}和${EXTRACT_MODEL_LABELS.formula}（未安装）${MODEL_DOWNLOAD_HINT}`
                : formulaPickEnabled
                  ? '公式点击识别：开启（点击关闭）'
                  : '公式点击识别：关闭（点击开启）'
            }
            disabled={!pageCount || formulaModelMissing}
            onClick={onToggleFormulaPick}
          >
            <Lambda />
          </Button>
        )}
        {!hideTheme && (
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
        )}
      </div>
      {moreMenu}
      <div ref={spacerRef} className="min-w-0 flex-1" />
      {/* 右侧面板开关：聊天弹在独立窗时点击收回停靠 */}
      <Button
        variant="ghost"
        className={cn(
          TB,
          (rightPanelOpen || agentUndocked) && 'bg-active text-text',
        )}
        aria-label={
          agentUndocked
            ? '收回 agent 聊天窗到停靠面板'
            : rightPanelOpen
              ? '收起右侧面板'
              : '展开右侧面板'
        }
        aria-pressed={rightPanelOpen || !!agentUndocked}
        title={
          agentUndocked
            ? 'Agent 聊天已弹出为独立窗口（点击收回停靠）'
            : rightPanelOpen
              ? '右侧面板：显示中（点击收起）'
              : '右侧面板：已收起（点击展开）'
        }
        onClick={onToggleRightPanel}
      >
        <PanelRight />
      </Button>
    </div>
  )
}
