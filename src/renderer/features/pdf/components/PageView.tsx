import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import HighlightLayer from '@renderer/features/annotations/components/HighlightLayer'
import PageContextMenu from '@renderer/features/annotations/components/PageContextMenu'
import PageOverlayControls from '@renderer/features/annotations/components/PageOverlayControls'
import TextAnnotationLayer from '@renderer/features/annotations/components/TextAnnotationLayer'
import useAnnotationOverlay from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { type AnnotationSpill } from '@renderer/features/annotations/lib/annotationLayout'
import FindHighlightLayer from '@renderer/features/pdf/components/FindHighlightLayer'
import LinkPreview from '@renderer/features/pdf/components/LinkPreview'
import usePageLinks from '@renderer/features/pdf/hooks/usePageLinks'
import useTextLayer from '@renderer/features/pdf/hooks/useTextLayer'
import { usePageBitmapState } from '@renderer/features/pdf/hooks/useViewport'
import { buildPageHitRegions, hitRegionAt, kindRequested, type PageHitRegion, registerHitTool } from '@renderer/features/pdf/lib/pageHitRegions'
import { pdfBitmapStyle, pdfSurfaceColor, usePdfTheme } from '@renderer/features/pdf/lib/pdfTheme'
import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { cn } from '@renderer/lib/cn'
import { type Rect } from '@renderer/lib/pageGeometry'
import { PageView as skin } from '@renderer/themes/parts/pdf'
import { type AnnColor } from '@shared/lib/annColors'
import { type Annotation, type AnnotationCardOrder, type AnnotationKind, type AnnotationSegment, type AttachRegion, type ChatAttachTarget, type FormulaItem } from '@shared/types'
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const AnnotationGutter = lazy(() => import('@renderer/features/annotations/components/AnnotationGutter'))

/* ---- 命中工具注册（提取范围由工具自定，登记在本工具消费策略的宿主文件） ---- */
// 公式点击识别：公式区域（消费策略=点击开面板/按需识别+手型，见 handleWrapClick 与光标 effect）
const TOOL_FORMULA_PICK = 'formulaPick'
registerHitTool(TOOL_FORMULA_PICK, ['formula'])
// 添加到聊天：公式+图表区域（消费策略=悬停高亮+右键上报，见上报 effect）
const TOOL_CHAT_ATTACH = 'chatAttach'
registerHitTool(TOOL_CHAT_ATTACH, ['formula', 'figure', 'table'])
// 图表点击全屏预览：图表区域（消费策略=点击直开全屏+手型，见 handleWrapClick 与光标 effect）
const TOOL_IMAGE_PREVIEW = 'imagePreview'
registerHitTool(TOOL_IMAGE_PREVIEW, ['figure', 'table'])
const EMPTY_ATTACH_REGIONS: AttachRegion[] = []

function PageView({
  engine,
  client,
  pageInfo,
  pageNumber,
  scale,
  priority,
  gutterWidth,
  annotationsVisible,
  annotations,
  lastCreatedInk,
  onInkAutoSelected,
  onOpeningCardLayout,
  annotationCardOrder,
  gutterSpillIn,
  onGutterSpillChange,
  annotationCardDragEnabled,
  annotationCardDragging,
  annotationCardDragOwnsPointer,
  onAnnotationCardDragChange,
  onSaveAnnotationCardOrder,
  annMode,
  createAnnotationCardByDefault,
  lastColor,
  barKind,
  onBarKindChange,
  onPickColor,
  userColors,
  flashId,
  flashKey,
  onCreate,
  onUpdate,
  onDelete,
  onJumpDest,
  formulas,
  onHoverAttachTarget,
  onAddSelectionToChat,
  onTranslateSelection,
  onSelectionChange,
  onFormulaClick,
  onFormulaAtClick,
  formulaPickEnabled,
  attachHitEnabled,
  imagePreviewEnabled,
  onFigurePreview,
  paperId,
  fileName,
  findHits,
  findActiveIndex,
}: {
  /** 视口引擎：位图状态与表面元素（wrap/画布/文本层）transform 的唯一写手 */
  engine: PdfViewportEngine
  /** PDF 文档 Worker 客户端（渲染、取文、链接、引用） */
  client: PdfDocClient
  /** 该页 scale=1 的尺寸/旋转/rawDims（来自 worker 初始化） */
  pageInfo: PageInfo
  pageNumber: number
  /** settled scale：wrap 尺寸与批注/链接几何基准（桥接期间高亮按此落位，与桥接后的内容精确对齐） */
  scale: number
  /** 当前页优先（链接/文本层错峰加载的快通道）；横向模式传 |n-page|<=1，同屏可见页同为快通道 */
  priority?: boolean
  gutterWidth: number
  annotationsVisible: boolean
  annotations: Annotation[]
  /** 最近保存的笔迹标注：对应页面自动进入选中态。 */
  lastCreatedInk: { id: string, page: number } | null
  /** 笔迹进入选中态后消费自动选中请求。 */
  onInkAutoSelected: (id: string) => void
  onOpeningCardLayout?: () => void
  annotationCardOrder: AnnotationCardOrder | null
  /** 上一页 gutter 溢入本页页底的深度（跨页链式预留的输入；首页或横向模式为 null） */
  gutterSpillIn: AnnotationSpill | null
  /** 本页 gutter 溢出深度上报：宿主登记后转交下一页作链式预留；卸载清除传 null */
  onGutterSpillChange: (page: number, spill: AnnotationSpill | null) => void
  annotationCardDragEnabled: boolean
  annotationCardDragging: boolean
  annotationCardDragOwnsPointer: React.RefObject<boolean>
  onAnnotationCardDragChange: (page: number, dragging: boolean) => void
  onSaveAnnotationCardOrder: (page: number, expected: AnnotationCardOrder | null, order: AnnotationCardOrder | null) => void
  /** 标注工具激活态：highlight/underline 拖选直建；text 点击页面放置文本框；none=未激活。 */
  annMode: AnnotationKind | 'none'
  // 新建高亮或下划线时是否自动打开批注卡。
  createAnnotationCardByDefault: boolean
  /** 会话内记忆色（高亮/下划线共用一份；工具栏激活钮着色与浮条选中环共用，重启回默认） */
  lastColor: string
  /** 浮条创建类型（会话内记忆，与激活态独立）：浮条弹出即沿用上次所用类型 */
  barKind: AnnotationKind
  /** 浮条上切类型 → 回写会话记忆 */
  onBarKindChange: (kind: AnnotationKind) => void
  /** 创建取色 → 更新会话内记忆色 */
  onPickColor: (color: string) => void
  /** 标注色板（settings.annotationColors 读侧校验后；条目 desc 供色块悬停提示） */
  userColors: AnnColor[]
  /** 从标注列表跳转定位时闪烁提示的批注 id（flashKey 变化可重触发同一 id） */
  flashId?: string
  flashKey?: number
  onCreate: (
    segment: AnnotationSegment,
    color: string,
    kind: AnnotationKind,
  ) => Promise<Annotation | null>
  onUpdate: (
    id: string,
    patch: {
      comment?: string
      color?: string
      kind?: string
      style?: string | null
      segments?: AnnotationSegment[]
    },
  ) => void | Promise<boolean>
  onDelete: (id: string) => void
  /** PDF 内链跳转（引用/交叉引用点击）：复用 goToPos 的页内定位语义 */
  onJumpDest: (page: number, ratioY: number) => void
  /** 当前页可定位的展示公式结果。 */
  formulas: FormulaItem[]
  /** hover 命中的「添加到聊天」目标变化（null = 离开全部区域）。 */
  onHoverAttachTarget?: (target: ChatAttachTarget | null) => void
  /** 选区浮条「添加到聊天」：把选中文本以 markdown 引用块插入输入卡。 */
  onAddSelectionToChat?: (text: string, page: number) => void
  /** 划词翻译：把文本和页内锚点传给阅读标签级面板。 */
  onTranslateSelection: (
    text: string,
    anchor: { x: number, top: number, bottom: number },
  ) => void
  /** 页面选区交互后通知宿主关闭未固定译文面板。 */
  onSelectionChange: () => void
  /** 点击公式候选区域时通知阅读器打开公式面板。 */
  onFormulaClick: (formula: FormulaItem) => void
  /** 点击尚未识别的位置时按需识别该处展示公式。 */
  onFormulaAtClick: (target: {
    page: number
    x: number
    y: number
    pageWidth: number
    pageHeight: number
  }) => void
  formulaPickEnabled: boolean
  /** 「添加到聊天」区域入口开关（悬停高亮+右键菜单；注册表 chatAttach 的启用态）。 */
  attachHitEnabled: boolean
  /** 图表点击全屏预览开关（注册表 imagePreview 的启用态；命中经 onFigurePreview 上抛）。 */
  imagePreviewEnabled: boolean
  /** 图表区域点击直开全屏预览（宿主负责裁剪与 Zmage 弹层）。 */
  onFigurePreview?: (target: ChatAttachTarget) => void
  /** 引用条目查询用：论文 + 附件文件名（缺省则不查库，保持原裁图气泡） */
  paperId?: string
  fileName?: string
  /** 查找浮条：本页逐命中 quads（null = 无命中），坐标页尺寸归一化 */
  findHits?: Rect[][] | null
  /** 查找浮条：当前命中的页内序号（-1 = 当前命中不在本页） */
  findActiveIndex?: number
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textLayerRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState<PageHitRegion | null>(null)
  // PDF 页面主题：衬底色与位图呈现样式（multiply/invert），跨窗同步即时生效
  const pdfTheme = usePdfTheme()
  const { links, bubble, setBubble, hotspotRefs, activeHotspot, onWrapMouseMove, onWrapMouseDown, onWrapMouseLeave, onWrapClick, onBubbleEnter, onBubbleLeave, hideBubble } = usePageLinks({
    client,
    pageNumber,
    priority,
    onJumpDest,
    wrapRef,
    textLayerRef,
    paperId,
    fileName,
  })
  const updateOverlayAnnotation = useCallback(
    (id: string, patch: Parameters<typeof onUpdate>[1]) => {
      return onUpdate(id, patch)
    },
    [onUpdate],
  )
  const formulaPointAt = (e: React.MouseEvent<HTMLDivElement>) => {
    const bounds = wrapRef.current?.getBoundingClientRect()
    const pageW = pageInfo.width
    const pageH = pageInfo.height
    if (!bounds || bounds.width <= 0 || bounds.height <= 0 || pageW <= 0 || pageH <= 0)
      return null
    const x = (e.clientX - bounds.left) / bounds.width
    const y = (e.clientY - bounds.top) / bounds.height
    if (x < 0 || x > 1 || y < 0 || y > 1)
      return null
    return { x, y }
  }
  // 页缓存检测框合并区域懒取（直查毫秒级；文档切换随组件重挂重取）
  const [regionResult, setRegionResult] = useState<{
    paperId: string
    fileName: string
    pageNumber: number
    regions: AttachRegion[]
  } | null>(null)
  const regions = regionResult
    && regionResult.paperId === paperId
    && regionResult.fileName === fileName
    && regionResult.pageNumber === pageNumber
    ? regionResult.regions
    : EMPTY_ATTACH_REGIONS
  useEffect(() => {
    let alive = true
    if (!paperId || !fileName)
      return
    window.api
      .pageRegions(paperId, fileName, pageNumber)
      .then((r) => {
        if (alive) {
          setRegionResult({
            paperId,
            fileName,
            pageNumber,
            regions: r.regions,
          })
        }
      })
      .catch(() => {
        if (alive) {
          setRegionResult({
            paperId,
            fileName,
            pageNumber,
            regions: EMPTY_ATTACH_REGIONS,
          })
        }
      })
    return () => {
      alive = false
    }
  }, [paperId, fileName, pageNumber])
  // 命中表：检测区域 × 已识别公式合并成单一几何源（hover/点击/右键三消费方共用）
  const hitRegions = useMemo(() => buildPageHitRegions(regions, formulas), [regions, formulas])
  const attachTargetOf = (hit: PageHitRegion): ChatAttachTarget => ({
    kind: hit.kind,
    page: pageNumber,
    pageWidth: pageInfo.width,
    pageHeight: pageInfo.height,
    rect: hit.rect,
    label: hit.label,
  })
  // 区域类可见性=任一启用工具注册了该类（启用态按工具 id 接线；多工具注册同类天然去重）
  const enabledTools = useMemo(
    () =>
      new Map<string, boolean>([
        [TOOL_FORMULA_PICK, formulaPickEnabled],
        [TOOL_CHAT_ATTACH, attachHitEnabled],
        [TOOL_IMAGE_PREVIEW, imagePreviewEnabled],
      ]),
    [formulaPickEnabled, attachHitEnabled, imagePreviewEnabled],
  )
  const kindActive = (kind: PageHitRegion['kind']): boolean => kindRequested(kind, enabledTools)
  // hover 命中目标流转宿主（自定义右键菜单 provider 就地取用；各菜单项由 provider 按启用态自 gating）
  useEffect(() => {
    if (!onHoverAttachTarget)
      return
    onHoverAttachTarget(hovered
      ? attachTargetOf(hovered)
      : null)
    // eslint-disable-next-line react/exhaustive-deps
  }, [
    hovered,
    onHoverAttachTarget,
    pageNumber,
    pageInfo.width,
    pageInfo.height,
  ])
  // 光标反馈是点击策略的投影：公式且拾取开 / 图表且预览开=pointer（可点击），其余命中=default（仅右键入口）
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap)
      return
    const mode = annMode === 'text'
      ? 'text'
      : hovered
        ? (hovered.kind === 'formula' && formulaPickEnabled)
        || (hovered.kind !== 'formula' && imagePreviewEnabled)
            ? 'pointer'
            : 'default'
        : ''
    if (mode === (wrap.dataset.attachHover ?? ''))
      return
    if (annMode === 'text') {
      wrap.dataset.attachHover = 'text'
      wrap.style.cursor = 'text'
    }
    else if (hovered) {
      wrap.dataset.attachHover = mode
      wrap.style.cursor = mode
    }
    else {
      delete wrap.dataset.attachHover
      wrap.style.cursor = ''
    }
  }, [
    annMode,
    hovered,
    formulaPickEnabled,
    imagePreviewEnabled,
  ])
  const handleWrapMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    onWrapMouseMove(e)
    const point = formulaPointAt(e)
    if (!point)
      return
    const hit = hitRegionAt(hitRegions, point, pageInfo.width, pageInfo.height)
    const next = hit && kindActive(hit.kind)
      ? hit
      : null
    setHovered(cur => (cur === next
      ? cur
      : next))
  }
  const handleWrapMouseLeave = () => {
    onWrapMouseLeave()
    setHovered(null)
  }
  const handleWrapClick = (e: React.MouseEvent<HTMLDivElement>) => {
    onWrapClick(e)
    if (activeHotspot.current !== null)
      return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed)
      return
    const point = formulaPointAt(e)
    if (!point)
      return
    const hit = hitRegionAt(hitRegions, point, pageInfo.width, pageInfo.height)
    if (hit) {
      // 点击策略：公式且拾取开=已识别开面板/未识别按需识别；图表且预览开=直开全屏
      if (hit.kind === 'formula' && formulaPickEnabled) {
        if (hit.identified) {
          onFormulaClick(hit.identified)
        }
        else {
          onFormulaAtClick({
            page: pageNumber,
            x: point.x,
            y: point.y,
            pageWidth: pageInfo.width,
            pageHeight: pageInfo.height,
          })
        }
      }
      else if (hit.kind !== 'formula' && imagePreviewEnabled) {
        onFigurePreview?.(attachTargetOf(hit))
      }
      return
    }
    // 空白处点击按需识别（拾取开时保持原语义）
    if (!formulaPickEnabled)
      return
    onFormulaAtClick({
      page: pageNumber,
      x: point.x,
      y: point.y,
      pageWidth: pageInfo.width,
      pageHeight: pageInfo.height,
    })
  }
  // 位图状态经引擎按页订阅；渲染请求与上屏全部由引擎调度
  const bmp = usePageBitmapState(engine, pageNumber)
  const failed = bmp?.failed
  // settled 尺寸：wrap 与批注/链接几何基准（quads 归一化坐标以此为像素基，天然与桥接后的内容对齐）
  const size = {
    w: pageInfo.width * scale,
    h: pageInfo.height * scale,
  }
  const hoveredRegion = hovered?.rect ?? null
  const hoverBorderStyle
    = hoveredRegion && pageInfo.width > 0 && pageInfo.height > 0
      ? {
          left: (Math.max(0, Math.min(pageInfo.width, hoveredRegion.x1)) / pageInfo.width) * size.w,
          top: (Math.max(0, Math.min(pageInfo.height, hoveredRegion.y1)) / pageInfo.height) * size.h,
          width:
            (Math.max(0, Math.min(pageInfo.width, hoveredRegion.x2) - Math.max(0, hoveredRegion.x1))
              / pageInfo.width)
            * size.w,
          height:
            (Math.max(0, Math.min(pageInfo.height, hoveredRegion.y2) - Math.max(0, hoveredRegion.y1))
              / pageInfo.height)
            * size.h,
        }
      : null

  // 画布与文本层的变换由引擎写入，卸载时注销并取消在途渲染。
  useEffect(() => {
    const canvas = canvasRef.current
    const tl = textLayerRef.current
    if (!canvas || !tl)
      return
    engine.registerSurface(pageNumber, { canvas, textLayer: tl })
    return () => engine.unregisterSurface(pageNumber)
  }, [engine, pageNumber])
  useTextLayer({
    client,
    engine,
    pageInfo,
    pageNumber,
    scale,
    priority,
    textLayerRef,
  })
  const onCardDragChange = useCallback((dragging: boolean) => {
    onAnnotationCardDragChange(pageNumber, dragging)
  }, [onAnnotationCardDragChange, pageNumber])
  const ov = useAnnotationOverlay({
    pageNumber,
    wrapRef,
    textLayerRef,
    size,
    annotations,
    cardOrder: annotationCardOrder,
    spillIn: gutterSpillIn,
    onSpillChange: onGutterSpillChange,
    cardDragging: annotationCardDragging,
    showAnns: annotationsVisible,
    gutterWidth,
    annMode,
    createAnnotationCardByDefault,
    lastColor,
    barKind,
    onBarKindChange,
    onPickColor,
    userColors,
    onCreate,
    onUpdate: updateOverlayAnnotation,
    onDelete,
  })
  const setActiveAnnotationId = ov.setActiveId
  useEffect(() => {
    if (
      lastCreatedInk?.page === pageNumber
      && annotations.some(annotation => annotation.id === lastCreatedInk.id && annotation.kind === 'ink')
    ) {
      setActiveAnnotationId(lastCreatedInk.id)
      onInkAutoSelected(lastCreatedInk.id)
    }
  }, [
    annotations,
    lastCreatedInk,
    onInkAutoSelected,
    pageNumber,
    setActiveAnnotationId,
  ])
  // 批注栏加载失败时，首屏仍可在位图就绪后打开。
  const [gutterFailed, setGutterFailed] = useState(false)
  const cardsReady = gutterFailed || ov.cardsReady
  useLayoutEffect(() => onOpeningCardLayout?.(), [onOpeningCardLayout, cardsReady])
  // 页卸载即清除登记：虚拟化滚出窗口的页不再向下游供陈旧预留
  useEffect(() => () => onGutterSpillChange(pageNumber, null), [onGutterSpillChange, pageNumber])
  const linkOccurrences = new Map<string, number>()

  return (
    <div
      className="relative flex items-start"
      // 排版以纸张为对齐框，批注与连线仍使用含两侧轨道的局部坐标。
      style={{
        marginInline: ov.showGutters
          ? -gutterWidth
          : undefined,
      }}
    >
      {ov.showGutters && (
        <div aria-hidden="true" className="flex-none" style={{ width: gutterWidth }} />
      )}

      <div
        ref={wrapRef}
        data-page={pageNumber}
        data-cards-ready={cardsReady}
        style={{
          width: size.w || 600,
          height: size.h || 800,
          background: pdfSurfaceColor(pdfTheme),
        }}
        className={cn(
          'relative flex-none contain-layout',
          skin.container,
          ov.selBar && 'z-40',
        )}
        onMouseUp={(e) => {
          if (annotationCardDragOwnsPointer.current)
            return
          hideBubble()
          ov.onMouseUp(e)
          onSelectionChange()
        }}
        onMouseMove={handleWrapMouseMove}
        onMouseDown={onWrapMouseDown}
        onMouseLeave={handleWrapMouseLeave}
        onClick={handleWrapClick}
        onContextMenu={(e) => {
          // 右键瞬间补stash最新命中（快速右键与 hover 流转的竞态兜底，本地调用零成本），再走批注命中接管
          const point = formulaPointAt(e)
          const hit = point
            ? hitRegionAt(hitRegions, point, pageInfo.width, pageInfo.height)
            : null
          onHoverAttachTarget?.(hit && kindActive(hit.kind)
            ? attachTargetOf(hit)
            : null)
          ov.onPageContextMenu(e)
        }}
      >
        <canvas ref={canvasRef} className="block" style={pdfBitmapStyle(pdfTheme)} />
        {failed && (
          <div className={cn('absolute inset-0 z-10 flex items-center justify-center text-center', skin.divBgWhite)}>
            页面渲染失败：
            {failed}
          </div>
        )}
        <HighlightLayer ov={ov} size={size} pageNumber={pageNumber} flashId={flashId} flashKey={flashKey} />
        {/* 查找命中覆盖层（查找浮条开启时；与批注高亮同层的 z-0，不拦截指针） */}
        <FindHighlightLayer hits={findHits ?? null} activeIndex={findActiveIndex ?? -1} size={size} />
        {/* pdf.js 文本层（可选择） */}
        <div ref={textLayerRef} className="textLayer" />

        {hoverBorderStyle
          ? (
              <div
                aria-hidden="true"
                className={cn('pointer-events-none absolute z-30', skin.divBorder2)}
                style={hoverBorderStyle}
              />
            )
          : null}

        {/* PDF 链接与文本引用热点层（z-2，位于文本层之上、把手/浮条之下——把手覆盖处热点自然让位）。
            纯视觉 + 几何命中：热点 pointer-events:none（消除逐热点 DOM 命中测试开销），hover 淡底/pointer 光标/按下拦截
            由容器 mousemove 几何命中翻转到唯一活动热点实现（见 onWrapMouseMove）。 */}
        {links.map((lk, i) => {
          const identity = JSON.stringify([lk.rect, lk.url, lk.dest])
          const occurrence = linkOccurrences.get(identity) ?? 0
          linkOccurrences.set(identity, occurrence + 1)
          const sw = size.w || 600
          const sh = size.h || 800
          return (
            <div
              key={`${identity}-${occurrence}`}
              ref={(el) => {
                hotspotRefs.current[i] = el
              }}
              className={cn('pointer-events-none absolute z-2 cursor-pointer', skin.container2)}
              style={{
                left: lk.rect.x * sw,
                top: lk.rect.y * sh,
                width: lk.rect.w * sw,
                height: lk.rect.h * sh,
              }}
            />
          )
        })}

        <TextAnnotationLayer
          annotations={annotations}
          pageNumber={pageNumber}
          size={size}
          scale={scale}
          wrapRef={wrapRef}
          active={annMode === 'text'}
          visible={annotationsVisible}
          color={lastColor}
          colors={userColors}
          onCreate={(segment, color) => onCreate(segment, color, 'text')}
          onUpdate={onUpdate}
          onDelete={onDelete}
        />

        {/* 链接 hover 气泡：默认热点上方弹出（空间不足翻到下方），水平 clamp 页内；可停留可复制 */}
        {bubble
          && (() => {
            const sw = size.w || 600
            const sh = size.h || 800
            const BUBBLE_W = 300
            const bx = bubble.rect.x * sw
            const by = bubble.rect.y * sh
            const bw = bubble.rect.w * sw
            const bh = bubble.rect.h * sh
            let left = bx + bw / 2 - BUBBLE_W / 2
            left = Math.max(8, Math.min(left, sw - BUBBLE_W - 8))
            const above = by > 110
            const top = above
              ? by - 8
              : by + bh + 8
            return (
              <div
                data-link-preview="true"
                className="absolute z-40"
                style={{
                  left,
                  top,
                  width: BUBBLE_W,
                  transform: above ? 'translateY(-100%)' : undefined,
                }}
                onMouseUp={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
              >
                <LinkPreview
                  kind={bubble.kind}
                  page={bubble.page}
                  num={bubble.num}
                  lines={bubble.lines}
                  imgUrl={bubble.imgUrl}
                  markerRatio={bubble.markerRatio}
                  status={bubble.status}
                  onJump={
                    bubble.kind === 'dest' && bubble.page
                      ? () => {
                          onJumpDest(bubble.page!, bubble.ratioY ?? 0)
                          setBubble(null)
                        }
                      : undefined
                  }
                  onOpen={
                    bubble.kind === 'url' && bubble.url
                      ? () => {
                          void window.api.openExternal(bubble.url!)
                          setBubble(null)
                        }
                      : undefined
                  }
                  onEnter={onBubbleEnter}
                  onLeave={onBubbleLeave}
                />
              </div>
            )
          })()}

        <PageOverlayControls
          key={`${pageNumber}:${ov.activeId ?? ''}`}
          ov={ov}
          size={size}
          pageNumber={pageNumber}
          wrapRef={wrapRef}
          onAddSelectionToChat={onAddSelectionToChat}
          onTranslateSelection={onTranslateSelection}
        />
      </div>

      {ov.showGutters && (
        <>
          <div aria-hidden="true" className="flex-none" style={{ width: gutterWidth }} />
          <ErrorBoundary onError={() => setGutterFailed(true)}>
            <Suspense fallback={null}>
              <AnnotationGutter
                ov={ov}
                paperId={paperId ?? ''}
                width={gutterWidth}
                pageHeight={size.h || 800}
                focusAnnId={ov.commentComposerId ?? undefined}
                manual={annotationCardOrder}
                enabled={annotationCardDragEnabled}
                onDragChange={onCardDragChange}
                onSave={(expected, order) => onSaveAnnotationCardOrder(pageNumber, expected, order)}
              />
            </Suspense>
          </ErrorBoundary>
        </>
      )}

      {ov.conn && (
        <svg
          className="pointer-events-none absolute inset-0 z-20"
          width="100%"
          height="100%"
          style={{ overflow: 'visible' }}
        >
          {ov.conn}
        </svg>
      )}
      <PageContextMenu ov={ov} />
    </div>
  )
}

export default React.memo(PageView)
