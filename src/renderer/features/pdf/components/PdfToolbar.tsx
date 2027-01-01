import * as Menu from '@radix-ui/react-dropdown-menu'
import { Button } from '@renderer/components/ui/Button'
import ButtonGroup, { ToolbarBackdrop } from '@renderer/components/ui/ButtonGroup'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { cn } from '@renderer/lib/cn'
import { useThemeLayout } from '@renderer/themes/layout'
import { PdfToolbar as skin } from '@renderer/themes/parts/pdf'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { EXTRACT_MODEL_LABELS } from '@shared/extractModels'
import { BookOpen, Eye, EyeOff, Flashlight, GalleryHorizontal, Lambda, Maximize2, MessagesSquare, MoreHorizontal, PanelLeft, PanelRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { type PdfToolbarProps, TB } from './toolbar/toolbar'
import { useAnnotationTools } from './toolbar/useAnnotationTools'
import { useThemeMenu } from './toolbar/useThemeMenu'
import { ZoomControls } from './toolbar/ZoomControls'

/** 模型未装时禁用钮的提示尾缀（下载入口在设置页）。 */
const MODEL_DOWNLOAD_HINT = '，前往设置 → 检测与提取 → 模型下载'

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

export default function PdfToolbar({
  onInsetChange,
  sidebarOpen,
  onToggleSidebar,
  pageCount,
  page,
  goPage,
  engine,
  setScale,
  onFitWidth,
  onFitHeight,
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
}: PdfToolbarProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const [hiddenToolCount, setHiddenToolCount] = useState(0)
  const { toolbar: placement, collapseViewModes } = useThemeLayout().pdf
  const floating = placement === 'overlay'
  const rootRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!floating || !root)
      return
    const update = () => onInsetChange(root.offsetHeight + root.offsetTop + 12)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    // 标签栏覆盖状态只改变工具栏位置，不一定触发尺寸变化。
    const insetObserver = new MutationObserver(update)
    insetObserver.observe(document.documentElement, {
      attributeFilter: ['style'],
    })
    return () => {
      observer.disconnect()
      insetObserver.disconnect()
    }
  }, [floating, onInsetChange])
  const toolbarRef = useRef<HTMLDivElement>(null)

  const spacerRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const dividerRef = useRef<HTMLDivElement>(null)

  // 批注开关是最后收起的阅读工具，收起它时视图与阅读工具之间的分隔线一起消失。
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
  const { highlightTool, underlineTool, textTool, penTool } = useAnnotationTools({
    pageCount,
    annMode,
    setAnnMode,
    lastColor,
    penSettings,
    onPenSettingsChange,
    userColors,
  })
  const { themeButtonRef, setThemeOpen, themeButton, themeMenu } = useThemeMenu()
  useEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar)
      return
    const container = rootRef.current
    const measureWidth = () => {
      const toolbarGap
        = Number.parseFloat(getComputedStyle(toolbar).columnGap) || 0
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
      const toolbarButtonWidth
        = themeButtonRef.current?.getBoundingClientRect().width
          ?? toolbar.querySelector('button')?.getBoundingClientRect().width
          ?? moreButtonRef.current?.getBoundingClientRect().width
          ?? toolbar.offsetHeight
      const toolbarButtonCost = toolbarButtonWidth + toolbarGap
      const restoreReserve = 6
      let nextHiddenToolCount = hiddenToolCount

      const overflow = toolbar.scrollWidth - toolbar.clientWidth
      if (overflow > 0) {
        let remainingOverflow = overflow
        while (
          remainingOverflow > 0
          && nextHiddenToolCount < (collapseViewModes ? TOOL_HIDE_AT.dual : TOOL_HIDE_AT.annotations)
        ) {
          // 首个收起的按钮由同尺寸的「更多」替代，第二个起才释放空间。
          if (nextHiddenToolCount > 0)
            remainingOverflow -= toolbarButtonCost
          nextHiddenToolCount += 1
          if (nextHiddenToolCount === TOOL_HIDE_AT.annotations) {
            remainingOverflow -= dividerWidth
          }
        }
      }
      else if (nextHiddenToolCount > 0) {
        let availableWidth = spacerRef.current?.clientWidth ?? 0
        while (nextHiddenToolCount > 1) {
          const restoredToolCost = toolbarButtonCost
          const restoresDivider = nextHiddenToolCount === TOOL_HIDE_AT.annotations
          const dividerCost = restoresDivider ? dividerWidth : 0
          const restoreThreshold = restoreReserve + restoredToolCost + dividerCost
          if (availableWidth < restoreThreshold)
            break
          nextHiddenToolCount -= 1
          availableWidth -= restoredToolCost + dividerCost
        }
        if (nextHiddenToolCount === 1 && availableWidth >= restoreReserve) {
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
  }, [
    collapseViewModes,
    hiddenToolCount,
    pageCount,
    setThemeOpen,
    themeButtonRef,
  ])
  const moreMenu = hiddenToolCount > 0 && (
    <Menu.Root open={moreOpen} onOpenChange={setMoreOpen} modal={false}>
      <Menu.Trigger asChild>
        <Button
          ref={moreButtonRef}
          variant="ghost"
          className={cn(TB, moreOpen && skin.activeTool)}
          aria-label="更多阅读工具"
          title="更多阅读工具"
        >
          <MoreHorizontal />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          aria-label="更多阅读工具"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className={cn(MENU_PANEL_CLS, 'w-60', skin.moreMenu)}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-(--radix-dropdown-menu-content-available-height) **:data-radix-scroll-area-viewport:max-h-(--radix-dropdown-menu-content-available-height)">
            {hideDual && (
              <Menu.CheckboxItem
                className={menuItemCls(viewMode === 'dual')}
                checked={viewMode === 'dual'}
                disabled={!pageCount}
                onSelect={onToggleDual}
              >
                <BookOpen size={16} />
                {' '}
                双栏视图
              </Menu.CheckboxItem>
            )}
            {hideHorizontal && (
              <Menu.CheckboxItem
                className={menuItemCls(viewMode === 'horizontal')}
                checked={viewMode === 'horizontal'}
                disabled={!pageCount}
                onSelect={onToggleHorizontal}
              >
                <GalleryHorizontal size={16} />
                {' '}
                横向滚动
              </Menu.CheckboxItem>
            )}
            {hasHiddenViewMode && hideAnnotations && (
              <Menu.Separator className={MENU_SEPARATOR_CLS} />
            )}
            {hideAnnotations && (
              <Menu.CheckboxItem
                className={menuItemCls(annotationsVisible)}
                checked={annotationsVisible}
                onSelect={onToggleAnnotations}
              >
                {annotationsVisible
                  ? <Eye size={16} />
                  : <EyeOff size={16} />}
                {annotationsVisible ? '隐藏批注' : '显示批注'}
              </Menu.CheckboxItem>
            )}
            {hideAnnotations && hasHiddenModeTool && (
              <Menu.Separator className={MENU_SEPARATOR_CLS} />
            )}
            {hideHighlight && highlightTool.menu}
            {hideUnderline && underlineTool.menu}
            {hideText && textTool.menu}
            {hidePen && penTool.menu}
            {hideLaser && (
              <Menu.CheckboxItem
                className={cn(menuItemCls(laserOn), laserOn && skin.laser)}
                checked={laserOn}
                disabled={!pageCount}
                onSelect={onToggleLaser}
              >
                <Flashlight size={16} />
                {' '}
                激光笔指读
              </Menu.CheckboxItem>
            )}
            {hideFormula && (
              <Menu.CheckboxItem
                className={menuItemCls(formulaPickEnabled)}
                checked={formulaPickEnabled}
                title={
                  formulaModelMissing
                    ? `公式点击识别：需要${EXTRACT_MODEL_LABELS.layout}和${EXTRACT_MODEL_LABELS.formula}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || formulaModelMissing}
                onSelect={onToggleFormulaPick}
              >
                <Lambda size={16} />
                {' '}
                公式点击识别
              </Menu.CheckboxItem>
            )}
            {hideAttachHit && (
              <Menu.CheckboxItem
                className={menuItemCls(attachHitEnabled)}
                checked={attachHitEnabled}
                title={
                  layoutModelMissing
                    ? `添加到聊天：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || layoutModelMissing}
                onSelect={onToggleAttachHit}
              >
                <MessagesSquare size={16} />
                {' '}
                添加到聊天
              </Menu.CheckboxItem>
            )}
            {hideImagePreview && (
              <Menu.CheckboxItem
                className={menuItemCls(imagePreviewEnabled)}
                checked={imagePreviewEnabled}
                title={
                  layoutModelMissing
                    ? `图表全屏预览：需要${EXTRACT_MODEL_LABELS.layout}（未安装）${MODEL_DOWNLOAD_HINT}`
                    : undefined
                }
                disabled={!pageCount || layoutModelMissing}
                onSelect={onToggleImagePreview}
              >
                <Maximize2 size={16} />
                {' '}
                图表全屏预览
              </Menu.CheckboxItem>
            )}
            {hideTheme && hideFormula && (
              <Menu.Separator className={MENU_SEPARATOR_CLS} />
            )}
            {hideTheme && (
              themeMenu
            )}
          </ScrollPane>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label="阅读工具"
      className={cn('pdf-toolbar flex h-10 items-center', skin.pdfToolbar)}
    >
      <ButtonGroup size="lg" aria-label="PDF 导航与缩放" backdrop="reading" className="pdf-primary whitespace-nowrap">
        <div className="pdf-zoom button-group-row">
          {/* 侧边栏开关：位于工具区最左 */}
          <Button
            variant="ghost"
            className={cn(TB, sidebarOpen && skin.activeTool)}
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
          <div ref={dividerRef} className={cn('h-5 w-px', skin.divider)} />
          <ZoomControls
            pageCount={pageCount}
            page={page}
            goPage={goPage}
            engine={engine}
            setScale={setScale}
            onFitWidth={onFitWidth}
            onFitHeight={onFitHeight}
            fitDisabled={fitDisabled}
          />
        </div>
      </ButtonGroup>
      <div className={cn('pdf-divider h-5 w-px', skin.pdfDivider)} />
      <ButtonGroup size="lg" aria-label="阅读与标注" backdrop="reading" className="pdf-secondary relative min-w-0">
        <div
          ref={toolbarRef}
          hidden={!hasVisibleSecondary}
          tabIndex={0}
          className="button-group-row min-w-0 overflow-x-auto overflow-y-hidden"
        >
          {/* 视图形态：纵向双栏 / 横向滚动（互斥，再点回纵向单栏；偏好不记忆，每次打开默认纵向单栏） */}
          {!hideDual && (
            <Button
              variant="ghost"
              className={cn(TB, viewMode === 'dual' && skin.activeTool)}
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
                viewMode === 'horizontal' && skin.activeTool,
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
            <div className={cn('h-5 w-px', skin.divider)} />
          )}
          {!hideAnnotations && (
            <Button
              variant="ghost"
              className={cn(TB, annotationsVisible && skin.activeTool)}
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
              className={cn(TB, laserOn && skin.activeLaser)}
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
              className={cn(TB, imagePreviewEnabled && skin.activeTool)}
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
              className={cn(TB, attachHitEnabled && skin.activeTool)}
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
              className={cn(TB, formulaPickEnabled && skin.activeTool)}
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
          {!hideTheme && themeButton}
        </div>
        {moreMenu}
      </ButtonGroup>
      <div
        ref={spacerRef}
        className="pdf-spacer min-w-0 flex-1"
      />
      {/* 右侧面板开关：聊天弹在独立窗时点击收回停靠 */}
      <Button
        variant="ghost"
        className={cn(
          TB,
          'pdf-right-toggle',
          (rightPanelOpen || agentUndocked) && skin.activeTool,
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
        <ToolbarBackdrop reading />
        <PanelRight />
      </Button>
    </div>
  )
}
