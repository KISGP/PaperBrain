import type React from 'react'
import Tabs from '@renderer/components/ui/Tabs'
import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import { useAgentBridge } from '@renderer/features/agent/hooks/useAgentBridge'
import { applyChatAttachOp, emitChatAttach, waitForChatAttachments } from '@renderer/features/agent/lib/attachOps'
import { collectAnchoredPages } from '@renderer/features/agent/lib/pdfText'
import { type ChatSnapshot, defaultAgentIdOf, useAgentStore } from '@renderer/features/agent/store'
import SelectionTranslationPanel from '@renderer/features/annotations/components/SelectionTranslationPanel'
import useAnnotationCardLayouts from '@renderer/features/annotations/hooks/useAnnotationCardLayouts'
import useAnnotations from '@renderer/features/annotations/hooks/useAnnotations'
import { type AnnotationSpill, firstPageOf } from '@renderer/features/annotations/lib/annotationLayout'
import { sortAnnotationsByReadingOrder } from '@renderer/features/annotations/lib/readingOrder'
import FindBar from '@renderer/features/pdf/components/FindBar'
import PageView from '@renderer/features/pdf/components/PageView'
import { useFindSession } from '@renderer/features/pdf/hooks/useFindSession'
import usePdfDoc from '@renderer/features/pdf/hooks/usePdfDoc'
import { useViewport } from '@renderer/features/pdf/hooks/useViewport'
import { useReadingEvidence } from '@renderer/features/pdf/lib/readingEvidence'
import { ANN_GUTTER_WIDTH, PdfViewportEngine, type ViewMode } from '@renderer/features/pdf/lib/viewportEngine'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type OutlineNode } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import LaserPointer from '@renderer/features/reader/components/LaserPointer'
import PenLayer from '@renderer/features/reader/components/PenLayer'
import ReaderLoading from '@renderer/features/reader/components/ReaderLoading'
import ReaderToolbar from '@renderer/features/reader/components/ReaderToolbar'
import Sidebar, { type SidebarTab } from '@renderer/features/reader/components/Sidebar'
import { usePdfOpening } from '@renderer/features/reader/hooks/usePdfOpening'
import { readChatAttachPref, readFormulaPickPref, readImagePreviewPref, writeChatAttachPref, writeFormulaPickPref, writeImagePreviewPref } from '@renderer/features/reader/lib/hitToolPrefs'
import { startPanelResize, usePanelCollapse } from '@renderer/features/reader/lib/panelFx'
import { readPdfReadingState, writePdfReadingState } from '@renderer/features/reader/lib/pdfReadingState'
import { registerContextMenuItems } from '@renderer/lib/appContextMenu'
import { cn } from '@renderer/lib/cn'
import { pushEscHandler } from '@renderer/lib/escStack'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { pdfGapColor, usePdfTheme } from '@renderer/lib/pdfTheme'
import { loadPenSettings, type PenSettings, savePenSettings } from '@renderer/lib/penStroke'
import { paperDocKey } from '@shared/docKey'
import { type AnnColor, annColorsOf, DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import {
  type Annotation,
  type AnnotationKind,
  type AnnotationSegment,
  type ChatAttachTarget,
  type FormulaItem,
} from '@shared/types'
import { FileWarning } from 'lucide-react'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import toast from 'react-hot-toast'
import Zmage from 'react-zmage'

const AgentPanel = lazy(() => import('@renderer/features/agent/components/AgentPanel'))
const FormulaPanel = lazy(() => import('@renderer/features/reader/components/FormulaPanel'))

// 首次展开后保留面板实例，收起或切换标签时保留输入和滚动位置。
function RightPanelContent({ active, children }: { active: boolean, children: React.ReactNode }) {
  const [opened, setOpened] = useState(active)
  if (active && !opened)
    setOpened(true)
  if (!opened)
    return null
  return (
    <ErrorBoundary>
      <Suspense fallback={<ReaderLoading label="正在加载面板…" />}>
        {children}
      </Suspense>
    </ErrorBoundary>
  )
}

interface ActiveDoc {
  key: string
  kind: 'pdf'
  paperId: string
  fileName: string
  title: string
  /** PDF 文档 Worker 客户端（主线程不持有 pdf.js 文档） */
  client: PdfDocClient | null
  error?: string
}

const NO_FORMULAS: FormulaItem[] = []
const initializingAgentDocs = new Set<string>()

/**
 * @description 从当前选区锚点向上找页容器 data-page（选区引文的页码定位；页面外为 null）。
 */
function selectionPage(): number | null {
  const node = window.getSelection()?.anchorNode
  let el = node instanceof Element
    ? node
    : node?.parentElement
  while (el) {
    const dp = (el as HTMLElement).dataset?.page
    if (dp)
      return Number(dp)
    el = el.parentElement
  }
  return null
}

/**
 * @description PDF 阅读标签：页面渲染 + 批注 + 侧边栏 + 阅读进度采集。
 */
export default function ReaderPdf() {
  const { docInfo, client, pagesMeta, docError, pageSizes, measureOpeningPages } = usePdfDoc()
  // PDF 页面主题：页面间留白取档位的留白色（底色向白浅化变体/近黑/原浅灰）
  const pdfTheme = usePdfTheme()
  const [annotationsVisible, setAnnotationsVisible] = useState(true)
  const [cardDragPage, setCardDragPage] = useState<number | null>(null)
  const cardDragOwnsPointerRef = useRef(false)
  const onAnnotationCardDragChange = useCallback((page: number, dragging: boolean) => {
    if (dragging) {
      cardDragOwnsPointerRef.current = true
      setCardDragPage(page)
    }
    else {
      setCardDragPage(current => current === page
        ? null
        : current)
    }
  }, [])
  // 连续标注激活态（会话内记忆）：none=未激活（拖选弹创建浮条）；互斥、再点已激活的退出。
  // 记忆色由创建取色同步（工具栏激活时图标着该色），仅会话内沿用，重启回默认。
  const [readerToolMode, setReaderToolMode] = useState<AnnotationKind | 'laser' | 'none'>('none')
  const [lastCreatedInk, setLastCreatedInk] = useState<{ id: string, page: number } | null>(null)
  const annMode = readerToolMode === 'laser'
    ? 'none'
    : readerToolMode
  const laserOn = readerToolMode === 'laser'
  const setAnnMode = useCallback<React.Dispatch<React.SetStateAction<AnnotationKind | 'none'>>>(
    (action) => {
      setReaderToolMode((current) => {
        const currentAnnMode = current === 'laser'
          ? 'none'
          : current
        return typeof action === 'function'
          ? action(currentAnnMode)
          : action
      })
    },
    [],
  )
  const toggleLaser = useCallback(() => {
    setReaderToolMode((current) => {
      if (current === 'laser')
        return 'none'
      return 'laser'
    })
  }, [])
  // 浮条创建类型（会话内记忆，与激活态独立）：浮条弹出即沿用上次所用类型
  const [barKind, setBarKind] = useState<AnnotationKind>('highlight')
  // 会话内记忆色（高亮/下划线共用一份）：激活态直建取色与浮条选中环、工具栏激活钮着色共用
  const [lastColor, setLastColor] = useState<string>(DEFAULT_ANN_COLOR)
  // 标注色板的用户色（settings.annotationColors）：启动拉取 + 主窗改色广播同步
  const [userColors, setUserColors] = useState<AnnColor[]>([])
  // 新建高亮或下划线时是否自动打开批注卡。
  const [createAnnotationCardByDefault, setCreateAnnotationCardByDefault] = useState(true)
  // 统一侧边栏（缩略图｜标注，栏内 tab 切换）：按钮开关，默认收起；tab 会话内记忆
  const [sidebarPhase, setSidebarPhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const sidebarOpen = sidebarPhase === 'open'
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('thumbs')
  const [rightPanelTab, setRightPanelTab] = useState<'agent' | 'formula'>(
    'agent',
  )
  const rightPanelTabRef = useRef(rightPanelTab)
  rightPanelTabRef.current = rightPanelTab
  const [formulaItems, setFormulaItems] = useState<FormulaItem[]>([])
  const [formulaEditorLatex, setFormulaEditorLatex] = useState('')
  const [isMainPdf, setIsMainPdf] = useState(false)
  // 激光笔指读态（会话内记忆，不持久化）：工具栏开关；开启后页面区指针归激光笔，滚轮/滚动条照常滚页。
  // 与连续标注模式共用一个状态，页面区指针同一时刻只归一个工具。
  // 画笔设置（localStorage 持久化，跟随设备；损坏项逐键回落默认）：面板调整即回写
  const [penSettings, setPenSettings] = useState<PenSettings>(loadPenSettings)
  const patchPenSettings = useCallback((patch: Partial<PenSettings>) => {
    setPenSettings((prev) => {
      const next = {
        ...prev,
        ...patch,
      }
      savePenSettings(next)
      return next
    })
  }, [])
  // 公式点击识别开关（localStorage 持久化，跨会话记住），默认开启。
  const [formulaPickEnabled, setFormulaPickEnabled] = useState(readFormulaPickPref)
  // 「添加到聊天」区域入口开关（悬停高亮+右键菜单；localStorage 持久化），默认开启。
  const [attachHitEnabled, setAttachHitEnabled] = useState(readChatAttachPref)
  // 图表点击全屏预览开关（localStorage 持久化），默认开启。
  const [imagePreviewEnabled, setImagePreviewEnabled] = useState(readImagePreviewPref)
  const [formulaPickBusy, setFormulaPickBusy] = useState(false)
  const formulaPickSequenceRef = useRef(0)
  const activeFormulaPickRef = useRef<number | null>(null)
  const sidebarRef = useRef<HTMLDivElement>(null)
  // 侧栏手动调宽（拖右缘）：拖动期间冻结 fit 重算（调宽不改 PDF 大小）
  const [sidebarW, setSidebarW] = useState(220)
  const sidebarWRef = useRef(220)
  sidebarWRef.current = sidebarW
  const sidebarResizingRef = useRef(false)
  // 从标注列表跳转定位时的高亮闪烁提示（key 变化可对同一 id 重触发）
  const [flash, setFlash] = useState<{ id: string, key: number } | null>(null)
  /** PDF 内嵌大纲缓存：key = paperId::fileName，null = 已解析且无书签 */
  const [outlines, setOutlines] = useState<
    Record<string, OutlineNode[] | null>
  >({})
  const [outlineExtracting, setOutlineExtracting] = useState(false)
  const [outlineProgress, setOutlineProgress] = useState<{
    page: number
    totalPages: number
  } | null>(null)
  const [outlineError, setOutlineError] = useState<string | null>(null)
  // 色板用户色：启动拉取一次 + 监听主窗广播（色板）
  useEffect(() => {
    let cardDefaultChanged = false
    window.api
      .getConfig()
      .then((s) => {
        setUserColors(annColorsOf(s))
        if (!cardDefaultChanged) {
          setCreateAnnotationCardByDefault(typeof s.createAnnotationCardByDefault === 'boolean'
            ? s.createAnnotationCardByDefault
            : true)
        }
      })
      .catch(() => {
        /* ignore */
      })
    let un: (() => void) | undefined
    let unCardDefault: (() => void) | undefined
    void (() => {
      try {
        un = listen(
          'ann-colors-changed',
          (ev) => {
            setUserColors(
              annColorsOf({ annotationColors: ev.payload?.colors }),
            )
          },
        )
        unCardDefault = listen('annotation-card-default-changed', ({ payload }) => {
          if (typeof payload?.enabled !== 'boolean') {
            logger().error('[annotation-card-default-changed] 无效载荷')
            return
          }
          cardDefaultChanged = true
          setCreateAnnotationCardByDefault(payload.enabled)
        })
      }
      catch {
        /* ignore */
      }
    })()
    return () => {
      try {
        if (un)
          un()
        if (unCardDefault)
          unCardDefault()
      }
      catch {
        /* ignore */
      }
    }
  }, [])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | undefined
    void (() => {
      try {
        unlisten = listen(
          'outline-extract-progress',
          ({ payload }) => {
            if (
              payload?.paperId !== docInfo.paperId
              || payload.fileName !== docInfo.fileName
            ) {
              return
            }
            setOutlineProgress({
              page: payload.page,
              totalPages: payload.totalPages,
            })
          },
        )
        if (!alive)
          unlisten()
      }
      catch (e) {
        logger().warn(
          `大纲检测进度订阅失败: ${String((e as Error)?.message ?? e)}`,
        )
      }
    })()
    return () => {
      alive = false
      unlisten?.()
    }
  }, [docInfo.paperId, docInfo.fileName])

  /**
   * 拖拽侧栏右缘调宽：直接写 style.width（不走 gsap），期间冻结 applyFit。
   *  下限 230：标注操作条含计数的确认态在最窄档也要单行放得下；松手不触发 applyFit（PDF 尺寸只在显式 fit/缩放/窗口 resize 时变化）。
   */
  const startSidebarResize = (ev: React.PointerEvent) => {
    startPanelResize(ev, {
      resizeRef: sidebarResizingRef,
      widthRef: sidebarWRef,
      setWidth: setSidebarW,
      el: sidebarRef,
      min: 230,
      max: 400,
      dir: 1,
    })
  }

  const active: ActiveDoc = {
    key: paperDocKey(docInfo.paperId, docInfo.fileName),
    kind: 'pdf',
    paperId: docInfo.paperId,
    fileName: docInfo.fileName,
    title: docInfo.fileName.replace(/\.pdf$/i, ''),
    client,
    error: docError ?? undefined,
  }
  const {
    anns,
    loaded: annotationsLoaded,
    addAnnotation,
    updateAnnotation,
    deleteAnnotation,
    mergeAnnotations,
    deleteAnnotations,
  } = useAnnotations(active)
  const cardLayouts = useAnnotationCardLayouts(active)
  const { save } = cardLayouts
  const onSaveAnnotationCardOrder = useCallback(
    (...args: Parameters<typeof save>) => void save(...args),
    [save],
  )
  // 各页 gutter 溢出深度登记：下一页排布消费上一页条目作链式预留，跨页卡与本页首卡不再叠压
  const [gutterSpills, setGutterSpills] = useState<Map<number, AnnotationSpill>>(() => new Map())
  const onGutterSpillChange = useCallback((page: number, spill: AnnotationSpill | null) => {
    setGutterSpills((prev) => {
      if (!spill) {
        if (!prev.has(page))
          return prev
        const next = new Map(prev)
        next.delete(page)
        return next
      }
      const current = prev.get(page)
      if (current && current.left === spill.left && current.right === spill.right)
        return prev
      const next = new Map(prev)
      next.set(page, spill)
      return next
    })
  }, [])

  // 优先读取 PDF 内嵌大纲；没有时回退到按附件保存的生成大纲。
  useEffect(() => {
    const t = active
    if (!t?.client || !t.paperId || !t.fileName)
      return
    const okey = paperDocKey(t.paperId, t.fileName)
    if (outlines[okey] !== undefined)
      return
    let alive = true
    void (async () => {
      let nativeOutline: OutlineNode[] | null = null
      try {
        nativeOutline = await t.client!.outline()
      }
      catch {
        logger().warn(`读取 PDF 内嵌大纲失败: ${t.paperId} :: ${t.fileName}`)
      }
      if (nativeOutline?.length) {
        if (alive)
          setOutlines(m => ({ ...m, [okey]: nativeOutline }))
        return
      }
      try {
        const generated = await window.api.getAttachmentOutline(
          t.paperId,
          t.fileName,
        )
        if (alive)
          setOutlines(m => ({ ...m, [okey]: generated }))
      }
      catch (e) {
        logger().error(
          `读取已保存大纲失败: ${t.paperId} :: ${t.fileName}: ${String((e as Error)?.message ?? e)}`,
        )
        if (alive)
          setOutlines(m => ({ ...m, [okey]: null }))
      }
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react/exhaustive-deps
  }, [
    active?.client,
    active?.paperId,
    active?.fileName,
    outlines,
  ])

  const pageCount = pagesMeta?.numPages || 0
  const [selectionTranslation, setSelectionTranslation] = useState<{
    id: number
    text: string
    anchor: { x: number, top: number, bottom: number }
  } | null>(null)
  const [selectionTranslationPinned, setSelectionTranslationPinned]
    = useState(false)
  const selectionTranslationIdRef = useRef(0)
  const onTranslateSelection = useCallback(
    (text: string, anchor: { x: number, top: number, bottom: number }) => {
      selectionTranslationIdRef.current += 1
      setSelectionTranslation({
        id: selectionTranslationIdRef.current,
        text,
        anchor,
      })
    },
    [],
  )
  const onSelectionChange = useCallback(() => {
    if (!selectionTranslationPinned)
      setSelectionTranslation(null)
  }, [selectionTranslationPinned])
  const closeSelectionTranslation = useCallback(() => {
    setSelectionTranslation(null)
    setSelectionTranslationPinned(false)
  }, [])

  const engine = useMemo(() => new PdfViewportEngine(), [])
  const pagesRef = useRef<HTMLDivElement>(null)
  const initialPositionRef = useRef<{ page: number, ratioY?: number, verticalOffset?: number } | null>(null)
  const pendingPageRef = useRef<number | null>(null)
  const [positionReady, setPositionReady] = useState(false)
  const [opened, setOpened] = useState(false)
  const onOpened = useCallback(() => setOpened(true), [])
  const pageInfos = pagesMeta?.pages
  const annotations = anns[active.key]
  const gutterPages = useMemo(() => {
    const pages = new Set<number>()
    if (annotationsVisible) {
      for (const annotation of annotations ?? []) {
        if (annotation.kind === 'ink' || annotation.kind === 'text')
          continue
        const first = firstPageOf(annotation)
        if (first)
          pages.add(first)
      }
    }
    return pages
  }, [annotations, annotationsVisible])
  // 页尺寸与布局一起切换，更新前的页面仍可提供滚动锚点。
  const [displayPageInfos, setDisplayPageInfos] = useState(pageInfos)
  useEffect(() => () => engine.destroy(), [engine])
  useLayoutEffect(() => {
    if (!client || !pageCount || !pageInfos || !pageSizes.length)
      return
    const inputs = {
      pageSizes,
      pageCount,
      client,
      annotationsVisible,
      gutterPages,
    }
    if (initialPositionRef.current) {
      engine.setInputs(inputs)
      setDisplayPageInfos(pageInfos)
      return
    }

    const saved = readPdfReadingState(docInfo.paperId, docInfo.fileName)
    const queryPage = Number(new URLSearchParams(window.location.search).get('page'))
    const linkedPage = Number.isInteger(queryPage) && queryPage > 0
      ? queryPage
      : null
    const explicitPage = pendingPageRef.current ?? linkedPage
    pendingPageRef.current = null
    const initialPosition = {
      page: explicitPage ?? saved?.page ?? 1,
      ratioY: explicitPage == null
        ? saved?.ratioY
        : undefined,
    }
    initialPositionRef.current = initialPosition
    engine.setInputs(inputs, { ...initialPosition, scale: saved?.scale })
    setDisplayPageInfos(pageInfos)
  }, [
    engine,
    pageInfos,
    pageSizes,
    pageCount,
    client,
    annotationsVisible,
    gutterPages,
    docInfo.fileName,
    docInfo.paperId,
  ])

  const containerH = useViewport(engine, s => s.containerH)
  const page = useViewport(engine, s => s.page)
  const viewMode = useViewport(engine, s => s.viewMode)
  const layout = useViewport(engine, s => s.layout)
  const containerW = useViewport(engine, s => s.containerW)
  const renderPages = useViewport(engine, s => s.renderPages)

  const setScale = useCallback<React.Dispatch<React.SetStateAction<number>>>(
    v => engine.setScale(v),
    [engine],
  )
  const switchMode = useCallback(
    (m: ViewMode) => engine.setViewMode(m),
    [engine],
  )
  useLayoutEffect(() => {
    engine.applyMeasuredScroll(layout)
    if (opened || !layout.count || layout !== engine.store.getState().layout)
      return
    if (pendingPageRef.current !== null) {
      initialPositionRef.current = { page: pendingPageRef.current }
      pendingPageRef.current = null
    }
    const position = initialPositionRef.current
    if (!position)
      return
    if (position.ratioY === undefined)
      engine.goPage(position.page, 'instant')
    else engine.goToPos(position.page, position.ratioY, position.verticalOffset ?? 0, 'instant')
    if (!positionReady && layout === engine.store.getState().layout)
      setPositionReady(true)
  }, [engine, layout, opened, positionReady])

  const notifyCardLayout = usePdfOpening({
    engine,
    pagesRef,
    layout,
    positionReady,
    opened,
    onOpened,
    annotationsReady: !annotationsVisible || (annotationsLoaded
      && (cardLayouts.loaded || !anns[active.key]?.some(annotation => annotation.kind !== 'ink' && annotation.kind !== 'text'))),
    measuredPages: pagesMeta?.measuredPages,
    measureOpeningPages,
  })
  const goPage = useCallback(
    (n: number) => {
      if (!opened && positionReady)
        initialPositionRef.current = { page: n }
      engine.goPage(n, opened ? 'smooth' : 'instant')
    },
    [engine, opened, positionReady],
  )
  const goToPos = useCallback(
    (p: number, r: number) => {
      if (!opened && positionReady)
        initialPositionRef.current = { page: p, ratioY: r, verticalOffset: 80 }
      engine.goToPos(p, r, undefined, opened ? 'smooth' : 'instant')
    },
    [engine, opened, positionReady],
  )

  useEffect(() => {
    const unlisten = listen('reader-page-jump', ({ payload }) => {
      const target = Number(payload.page)
      if (!Number.isInteger(target) || target < 1)
        return
      if (positionReady)
        goPage(target)
      else pendingPageRef.current = target
    })
    return unlisten
  }, [goPage, positionReady])

  useEffect(() => {
    if (positionReady)
      window.api.emit('reader-page-ready', {})
  }, [positionReady])

  useEffect(() => {
    if (!opened || !docInfo.paperId || !docInfo.fileName)
      return
    const pages = pagesRef.current
    if (!pages)
      return

    let timer = 0
    const saveNow = () => {
      if (timer) {
        window.clearTimeout(timer)
        timer = 0
      }
      const position = engine.getReadingPosition()
      if (!position)
        return
      writePdfReadingState(docInfo.paperId, docInfo.fileName, {
        ...position,
        scale: engine.store.getState().scale,
      })
    }
    const scheduleSave = () => {
      if (timer)
        window.clearTimeout(timer)
      timer = window.setTimeout(saveNow, 250)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden')
        saveNow()
    }

    pages.addEventListener('scroll', scheduleSave, { passive: true })
    window.addEventListener('pagehide', saveNow)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const unsubscribe = engine.store.subscribe((next, prev) => {
      if (next.scale !== prev.scale)
        scheduleSave()
    })

    return () => {
      saveNow()
      pages.removeEventListener('scroll', scheduleSave)
      window.removeEventListener('pagehide', saveNow)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      unsubscribe()
    }
  }, [
    docInfo.fileName,
    docInfo.paperId,
    engine,
    opened,
  ])

  // pages 容器：本地 ref（getPageSurface / 横向可见页计算用）+ 引擎接管观测与监听
  const attachPages = useCallback(
    (el: HTMLDivElement | null) => {
      pagesRef.current = el
      engine.setContainer(el)
    },
    [engine],
  )

  /** 当前页基准尺寸（gutter 计算用） */
  const base = pageSizes[page - 1] ?? null

  /** 可见页集合（双栏=当前行左右两页；横向=与视口相交的页；单栏=当前页），阅读证据按集合累计停留 */
  const visiblePagesRef = useRef<number[]>([page])
  visiblePagesRef.current = useMemo(() => {
    if (!layout.count)
      return [page]
    if (viewMode === 'dual')
      return layout.row(page).pages
    if (viewMode === 'horizontal') {
      const el = pagesRef.current
      if (el)
        return layout.range(el.scrollLeft, el.clientWidth)
    }
    return [page]
  }, [viewMode, layout, page])

  // 阅读进度证据采集（1s 心跳 + 10s 批量上报；门控与评分在主进程）
  useReadingEvidence({
    paperId: opened
      ? docInfo.paperId
      : '',
    client,
    visiblePagesRef,
  })

  const goToAnnotation = useCallback(
    (a: Annotation) => {
      const segs = a.segments ?? []
      const pg = segs.length ? segs[0].page : a.page
      const qs = segs.find(s => s.page === pg)?.quads ?? []
      const minY = qs.length
        ? Math.min(...qs.map(q => q.y))
        : 0
      goToPos(pg, minY)
      setFlash({
        id: a.id,
        key: Date.now(),
      })
    },
    [goToPos],
  )

  const onJumpOutline = useCallback(
    (n: OutlineNode) => {
      if (n.page >= 1)
        goToPos(n.page, n.ratioY)
    },
    [goToPos],
  )

  // 闪烁提示 1.2s 后自动清除
  useEffect(() => {
    if (!flash)
      return
    const t = window.setTimeout(setFlash, 1200, null)
    return () => window.clearTimeout(t)
  }, [flash])

  // 侧边栏实际可见性：开关打开且当前文档可渲染（无文档时保持收起）
  const sidebarShown
    = sidebarOpen && !!active?.paperId && pageCount > 0 && pageSizes.length > 0

  // 侧边栏挤压式动效：与主界面检查器一致（gsap 宽度+透明度，内容定宽不被压扁）
  const finishSidebarClose = useCallback(() => {
    setSidebarPhase(phase => phase === 'closing'
      ? 'closed'
      : phase)
  }, [])
  usePanelCollapse(sidebarRef, sidebarShown, sidebarWRef, finishSidebarClose)

  // 批注 gutter 宽度：显隐只跟随批注开关，宽度恒定；侧边空间不足时页面与卡列溢出，由横向滚动消化
  const gutterWidth = annotationsVisible ? ANN_GUTTER_WIDTH : 0

  // 稳定回调（配合 PageView 的 React.memo，避免无关页重渲染）
  const pid = active?.paperId
  const fname = active?.fileName
  const formulaSourceKey = JSON.stringify([pid ?? null, fname ?? null])
  const [previousFormulaSourceKey, setPreviousFormulaSourceKey] = useState(formulaSourceKey)
  if (previousFormulaSourceKey !== formulaSourceKey) {
    setPreviousFormulaSourceKey(formulaSourceKey)
    setFormulaPickBusy(false)
    setFormulaItems([])
    setFormulaEditorLatex('')
    setIsMainPdf(false)
  }
  const docKey = active.key
  const docKeyRef = useRef(docKey)
  docKeyRef.current = docKey
  // 提取模型就绪态：默认视为可用（查询失败不惩罚，兜底交给主进程报错）；每次切换/重开
  // 标签查一次，不订阅下载事件——下载完模型后已开标签要重开才解锁
  const [layoutModelReady, setLayoutModelReady] = useState(true)
  const [formulaModelReady, setFormulaModelReady] = useState(true)
  useEffect(() => {
    window.api
      .extractModelsStatus()
      .then((s) => {
        setLayoutModelReady(s.models.layout.installed)
        setFormulaModelReady(s.models.formula.installed)
      })
      .catch(e =>
        logger().warn('模型状态查询失败:', e instanceof Error
          ? e.message
          : String(e)),
      )
  }, [docKey])
  // 模型未装时对应开关按关闭参与派生（命中层不生效、按钮不显示激活态）；开关偏好本身不动
  const formulaPickActive = formulaPickEnabled && layoutModelReady && formulaModelReady
  const attachHitActive = attachHitEnabled && layoutModelReady
  const imagePreviewActive = imagePreviewEnabled && layoutModelReady
  // hover 命中目标（自定义右键菜单 provider 就地取用；菜单与页面同 renderer，无需主进程中转）
  const attachTargetRef = useRef<ChatAttachTarget | null>(null)
  const onHoverAttachTarget = useCallback((target: ChatAttachTarget | null) => {
    attachTargetRef.current = target
  }, [])
  // 选区浮条/右键菜单「添加到聊天」生产端：归一发 op（主进程路由，undocked 落独立窗）
  const onAddSelectionToChat = useCallback(
    (text: string, page: number) => {
      const t = text.trim()
      if (!t || !pid || !fname)
        return
      const lines = t
        .split('\n')
        .map(l => `> ${l}`)
        .join('\n')
      void emitChatAttach(
        docKey,
        { type: 'citation', text: `> 引文（第 ${page} 页）：\n${lines}` },
        { paperId: pid, fileName: fname },
      )
    },
    [docKey, pid, fname],
  )
  const emitRegionAttach = useCallback(
    (t: ChatAttachTarget) => {
      if (!pid || !fname)
        return
      void emitChatAttach(docKey, { type: 'region', target: t }, { paperId: pid, fileName: fname })
    },
    [docKey, pid, fname],
  )
  // 自定义右键菜单追加项：选区（页面内）→引文；区域命中→截图；图表命中另有全屏预览
  const openImagePreview = useCallback(
    async (t: ChatAttachTarget) => {
      if (!pid || !fname)
        return
      try {
        const img = (await window.api.chatAttachImage(pid, fname, t.page, t.rect))
        Zmage.browsing({
          src: `data:${img.mimeType};base64,${img.data}`,
          alt: t.label,
          backdrop: 'rgba(0, 0, 0, 0.85)',
          zIndex: 200,
          controller: {
            color: '#f1f0ee',
            rotate: true,
            zoom: true,
            close: true,
            download: false,
          },
        })
      }
      catch (e) {
        toast.error(e instanceof Error
          ? e.message
          : String(e))
      }
    },
    [pid, fname],
  )
  const attachHitEnabledRef = useRef(attachHitEnabled)
  attachHitEnabledRef.current = attachHitEnabled
  const imagePreviewEnabledRef = useRef(imagePreviewEnabled)
  imagePreviewEnabledRef.current = imagePreviewEnabled
  const addSelectionRef = useRef(onAddSelectionToChat)
  addSelectionRef.current = onAddSelectionToChat
  const attachRequestRef = useRef(emitRegionAttach)
  attachRequestRef.current = emitRegionAttach
  const imagePreviewRef = useRef(openImagePreview)
  imagePreviewRef.current = openImagePreview
  useEffect(() => {
    const off = registerContextMenuItems(({ selectionText }) => {
      const sel = selectionText.trim()
      const page = sel
        ? selectionPage()
        : null
      if (sel && page != null) {
        return [
          {
            label: '添加到聊天',
            onSelect: () => addSelectionRef.current(sel, page),
          },
        ]
      }
      const t = attachTargetRef.current
      if (!t)
        return []
      const items = []
      if (attachHitEnabledRef.current) {
        items.push({
          label: '添加到聊天',
          onSelect: () => void attachRequestRef.current(t),
        })
      }
      if (t.kind !== 'formula' && imagePreviewEnabledRef.current) {
        items.push({
          label: '全屏预览',
          onSelect: () => void imagePreviewRef.current(t),
        })
      }
      return items
    })
    return off
  }, [])
  useEffect(() => {
    activeFormulaPickRef.current = null
    if (!pid || !fname)
      return
    let alive = true
    let mainPdf = false
    const refresh = async () => {
      if (!mainPdf)
        return
      try {
        const result = await window.api.listFormulas(pid)
        if (!alive)
          return
        const currentPdf = result.formulas.filter(
          formula => formula.pdfName === fname,
        )
        setFormulaItems(currentPdf)
      }
      catch (error) {
        logger().warn(
          '读取公式结果失败:',
          error instanceof Error
            ? error.message
            : String(error),
        )
        if (alive)
          setFormulaItems([])
      }
    }
    const loadMainPdf = async () => {
      try {
        const attachments = await window.api.listAttachments(pid)
        if (!alive)
          return
        mainPdf = attachments.files.some(
          file => file.fileName === fname && file.isMain === true,
        )
        setIsMainPdf(mainPdf)
        if (mainPdf)
          void refresh()
      }
      catch (error) {
        logger().warn(
          '读取 PDF 附件信息失败:',
          error instanceof Error
            ? error.message
            : String(error),
        )
      }
    }
    const unlisten = listen(
      'formulas-extracted',
      ({ payload }) => {
        if (payload.paperId === pid && payload.pdfName === fname)
          void refresh()
      },
    )
    void loadMainPdf()
    return () => {
      alive = false
      unlisten()
    }
  }, [pid, fname])
  const formulasByPage = useMemo(() => {
    const byPage = new Map<number, FormulaItem[]>()
    for (const formula of formulaItems) {
      if (
        formula.paperId !== pid
        || formula.pdfName !== fname
        || !formula.region
      ) {
        continue
      }
      const pageFormulas = byPage.get(formula.page) ?? []
      pageFormulas.push(formula)
      byPage.set(formula.page, pageFormulas)
    }
    return byPage
  }, [formulaItems, pid, fname])
  const onCreateCb = useCallback(
    async (seg: AnnotationSegment, color: string, kind: AnnotationKind) => {
      if (!pid || !fname)
        return null
      return addAnnotation(pid, fname, seg, color, kind)
    },
    [pid, fname, addAnnotation],
  )
  const onUpdateCb = useCallback(
    (id: string, patch: { comment?: string, color?: string, segments?: AnnotationSegment[] }) => {
      if (!pid || !fname)
        return Promise.resolve(false)
      return updateAnnotation(docKey, id, patch)
    },
    [pid, fname, docKey, updateAnnotation],
  )
  // 画笔聚合提交：不打聚焦提示（聚合频繁落卡，抢焦点会打断连续涂写）
  const onCreatePenCb = useCallback(
    async (seg: AnnotationSegment, color: string) => {
      if (!pid || !fname)
        return null
      return addAnnotation(pid, fname, seg, color, 'ink')
    },
    [pid, fname, addAnnotation],
  )
  const onInkCreatedCb = useCallback((annotation: Annotation) => {
    const page = annotation.segments?.[0]?.page
    if (typeof page === 'number' && Number.isFinite(page))
      setLastCreatedInk({ id: annotation.id, page })
  }, [])
  const onInkAutoSelectedCb = useCallback((id: string) => {
    setLastCreatedInk(current => current?.id === id
      ? null
      : current)
  }, [])
  // 标注列表：类型/样式 patch（改为高亮/下划线、下划线直线/波浪）
  const onUpdateMetaCb = useCallback(
    (id: string, patch: { kind?: string, style?: string | null }) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, patch)
    },
    [pid, fname, docKey, updateAnnotation],
  )
  // 创建取色（激活态直建/浮条点色）→ 更新会话内记忆色（工具栏激活钮着色与浮条选中环共用）
  const onPickColorCb = useCallback((color: string) => {
    setLastColor(color)
  }, [])
  const onDeleteCb = useCallback(
    (id: string) => {
      if (pid && fname)
        void deleteAnnotation(docKey, id)
    },
    [pid, fname, docKey, deleteAnnotation],
  )
  // 侧栏标注列表回调（稳定引用配合 AnnotationList 的 React.memo：几何状态更新不再波及列表）
  const onMergeCb = useCallback(
    (ids: string[]) => {
      if (pid && fname)
        void mergeAnnotations(pid, fname, ids)
    },
    [pid, fname, mergeAnnotations],
  )
  const onDeleteManyCb = useCallback(
    (ids: string[]) => {
      if (pid && fname)
        void deleteAnnotations(docKey, ids)
    },
    [pid, fname, docKey, deleteAnnotations],
  )
  const onUpdateColorCb = useCallback(
    (id: string, color: string) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, { color })
    },
    [pid, fname, docKey, updateAnnotation],
  )
  const onUpdateCommentCb = useCallback(
    (id: string, comment: string) => {
      if (pid && fname)
        void updateAnnotation(docKey, id, { comment })
    },
    [pid, fname, docKey, updateAnnotation],
  )
  const EMPTY_ANNS: Annotation[] = useMemo(() => [], [])
  const activeAnns = (pid && fname && anns[docKey]) || EMPTY_ANNS
  const annotationsByPage = useMemo(() => {
    const pages = new Map<number, Annotation[]>()
    for (const annotation of activeAnns) {
      // 跨页批注保留完整几何，同页多个片段只绘制一次。
      for (const { page } of annotation.segments ?? []) {
        const group = pages.get(page)
        if (!group)
          pages.set(page, [annotation])
        else if (group.at(-1) !== annotation)
          group.push(annotation)
      }
    }
    return pages
  }, [activeAnns])
  const verticalGutterWidth = viewMode !== 'horizontal' && gutterPages.size
    ? gutterWidth
    : 0
  const frame = layout.frame(containerW, containerH, verticalGutterWidth)
  const gutterInset = frame.inset
  const previousGutterInsetRef = useRef<number | null>(0)
  useLayoutEffect(() => {
    const el = pagesRef.current
    if (!el)
      return
    if (viewMode === 'horizontal') {
      previousGutterInsetRef.current = null
      return
    }
    const previous = previousGutterInsetRef.current
    previousGutterInsetRef.current = gutterInset
    if (previous !== gutterInset) {
      el.scrollLeft = previous === null
        ? gutterInset
        : el.scrollLeft + gutterInset - previous
    }
  }, [gutterInset, viewMode])
  useLayoutEffect(() => {
    engine.syncPageSlots(layout, verticalGutterWidth)
  }, [
    engine,
    layout,
    renderPages,
    verticalGutterWidth,
    containerH,
    containerW,
  ])
  // 侧栏标注列表只列文本批注：画笔笔迹纯页面涂鸦，不进列表（页面上右键改色/删除）
  const listAnns = useMemo(
    () => sortAnnotationsByReadingOrder(activeAnns.filter(a => a.kind !== 'ink')),
    [activeAnns],
  )
  // 当前文档的内嵌大纲（未解析完/无书签均为 null，侧栏显示空态）
  const outlineKey
    = active?.paperId && active?.fileName
      ? paperDocKey(active.paperId, active.fileName)
      : null
  const activeOutline = outlineKey
    ? (outlines[outlineKey] ?? null)
    : null
  const outlineLoading = Boolean(
    outlineKey && outlines[outlineKey] === undefined,
  )
  const extractOutline = useCallback(async () => {
    if (!pid || !fname || !outlineKey)
      return
    setOutlineExtracting(true)
    setOutlineProgress(null)
    setOutlineError(null)
    try {
      const generated = await window.api.extractOutline(pid, fname)
      setOutlines(m => ({ ...m, [outlineKey]: generated }))
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error(`提取大纲失败: ${pid} :: ${fname}: ${message}`)
      setOutlineError(message)
    }
    finally {
      setOutlineExtracting(false)
      setOutlineProgress(null)
    }
  }, [pid, fname, outlineKey])

  // agent 批注面板：开关状态（会话级 store）+ 事件桥；会话历史持久化于 chats.sqlite（chatId 键）
  const agentPanelOpen = useAgentStore(s => s.panelOpen)
  const setAgentPanelOpen = useAgentStore(s => s.setPanelOpen)
  const agentUndocked = useAgentStore(s => !!s.undockedDocs[docKey])
  const agentChatId = useAgentStore(s => s.activeByDoc[docKey]) ?? null
  const onFormulaClick = useCallback(
    (formula: FormulaItem) => {
      setFormulaEditorLatex(formula.latex)
      setRightPanelTab('formula')
      setAgentPanelOpen(true)
    },
    [setAgentPanelOpen],
  )
  const pickFormulaAt = useCallback(
    async (target: {
      page: number
      x: number
      y: number
      pageWidth: number
      pageHeight: number
    }) => {
      if (!pid || !fname || !isMainPdf || activeFormulaPickRef.current !== null)
        return
      const requestId = ++formulaPickSequenceRef.current
      activeFormulaPickRef.current = requestId
      setFormulaPickBusy(true)
      try {
        const formula = await window.api.extractFormulaAt(
          pid,
          fname,
          target.page,
          target.x,
          target.y,
          target.pageWidth,
          target.pageHeight,
        )
        if (
          !formula
          || activeFormulaPickRef.current !== requestId
          || docKeyRef.current !== docKey
        ) {
          return
        }
        setFormulaItems(current =>
          current.some(item => item.id === formula.id)
            ? current
            : [...current, formula],
        )
        onFormulaClick(formula)
      }
      catch (error) {
        if (
          activeFormulaPickRef.current === requestId
          && docKeyRef.current === docKey
        ) {
          const message = error instanceof Error
            ? error.message
            : String(error)
          logger().warn('按需识别公式失败:', message)
          toast.error(message)
        }
      }
      finally {
        if (activeFormulaPickRef.current === requestId) {
          activeFormulaPickRef.current = null
          setFormulaPickBusy(false)
        }
      }
    },
    [
      docKey,
      fname,
      isMainPdf,
      onFormulaClick,
      pid,
    ],
  )
  const onFormulaAtClick = useCallback(
    (target: Parameters<typeof pickFormulaAt>[0]) => void pickFormulaAt(target),
    [pickFormulaAt],
  )
  const onFigurePreview = useCallback(
    (target: ChatAttachTarget) => void openImagePreview(target),
    [openImagePreview],
  )
  // 在已渲染页的文本层中定位批注，未渲染时返回 null。
  const getPageSurface = useCallback((page: number) => {
    const root = pagesRef.current
    if (!root)
      return null
    const wrap = root.querySelector<HTMLElement>(`[data-page="${page}"]`)
    const container = wrap?.querySelector<HTMLElement>(':scope > .textLayer')
    if (!wrap || !container)
      return null
    return { wrap, container }
  }, [])

  // 查找会话（Ctrl+F）：浮条状态/渐进搜索/命中映射/滚动定位的单一归属；键位在下方统一接线
  const find = useFindSession({
    client,
    pageCount,
    page,
    renderPages,
    getPageSurface,
    goToPos,
  })
  const findOpenRef = useRef(false)
  findOpenRef.current = find.open
  const { openFind, closeFind, goNext: findNext, goPrev: findPrev } = find

  // 查找键位（浏览器同款）：Ctrl+F 唤出/回焦，F3·Shift+F3 上下命中（未开时唤出），Esc 关闭。
  // Esc 关闭经仲裁栈接入（见下）；焦点在输入框内时 Esc 语义归该输入框自身。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.code === 'KeyF' || e.key?.toLowerCase() === 'f')) {
        e.preventDefault()
        openFind()
        return
      }
      if (e.key === 'F3' && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        if (!findOpenRef.current)
          openFind()
        else if (e.shiftKey)
          findPrev()
        else findNext()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    openFind,
    findNext,
    findPrev,
  ])
  // 查找栏 Esc 关闭走仲裁栈:多浮层并存时仅栈顶消费;焦点在输入框内时 Esc 归输入框
  useEffect(() => {
    if (!find.open)
      return
    return pushEscHandler(() => {
      const ae = document.activeElement
      const inField
        = ae instanceof HTMLElement
          && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)
      if (!inField)
        closeFind()
    })
  }, [find.open, closeFind])

  // 桥内批注更新（稳定引用：几何状态高频重渲不得重建 agent 事件订阅）
  const bridgeUpdateAnnotation = useCallback(
    (id: string, patch: { comment?: string }) => {
      if (!pid || !fname)
        return Promise.resolve(false)
      return updateAnnotation(docKey, id, patch)
    },
    [pid, fname, docKey, updateAnnotation],
  )

  useAgentBridge({
    paperId: docInfo.paperId,
    fileName: docInfo.fileName,
    client,
    pageCount,
    addAnnotation,
    updateAnnotation: bridgeUpdateAnnotation,
    annotations: activeAnns,
    getPageSurface,
  })

  // 弹出态校准：本 view（重载/切换标签后）向主进程核对聊天是否弹在独立窗
  useEffect(() => {
    if (!docKey)
      return
    window.api
      .agentChatState(docKey)
      .then(r => useAgentStore.getState().setUndocked(docKey, r.undocked))
      .catch(e =>
        logger().warn(
          '[agent-chat] 状态校准失败:',
          e instanceof Error
            ? e.message
            : String(e),
        ),
      )
  }, [docKey])

  // 收回完成：独立窗快照写回 + 面板恢复展开
  useEffect(() => {
    if (!docKey)
      return
    const un = listen(
      'agent-chat-return',
      (e) => {
        if (e.payload?.docKey !== docKey)
          return
        const snapshot = e.payload.snapshot as ChatSnapshot
        const st = useAgentStore.getState()
        st.importSnapshot(docKey, snapshot)
        if (snapshot.conv.chatId) {
          void st.refreshSessionState(snapshot.conv.chatId, snapshot.pages)
        }
        st.setUndocked(docKey, false)
        if (e.payload.openPanel) {
          st.setPanelOpen(true)
          setRightPanelTab('agent')
        }
        else if (rightPanelTabRef.current === 'agent') {
          st.setPanelOpen(false)
        }
      },
    )
    const unClosed = listen('agent-chat-closed', (e) => {
      if (e.payload.docKey !== docKey)
        return
      useAgentStore.getState().setUndocked(docKey, false)
      if (e.payload.interrupted)
        toast.error('Agent 独立窗已失效，未回传的内容可能丢失')
    })
    const unAttach = listen('chat-attach-deliver', (e) => {
      if (e.payload.docKey === docKey)
        applyChatAttachOp(docKey, e.payload.op, { paperId: docInfo.paperId, fileName: docInfo.fileName })
    })
    return () => {
      un()
      unClosed()
      unAttach()
    }
  }, [docKey, docInfo.paperId, docInfo.fileName])

  // 弹出为独立聊天窗：全文锚点页文本随快照迁移；面板收起（会话流由独立窗承载，事件广播双端同享）。
  // 失败（锚点提取/主进程侧）恢复面板展开并报错，不静默悬在「收起但没弹出」的中间态
  const undockChat = useCallback(async () => {
    try {
      const st0 = useAgentStore.getState()
      if (!agentChatId || !st0.convs[agentChatId]) {
        toast.error('还没有可弹出的会话')
        return
      }
      const pages = client
        ? await collectAnchoredPages(client)
        : []
      await waitForChatAttachments(docKey)
      const snapshot = useAgentStore.getState().exportSnapshot(docKey, pages)
      if (!snapshot) {
        toast.error('还没有可弹出的会话')
        return
      }
      await window.api.agentChatUndock({
        docKey,
        title: docInfo.fileName.replace(/\.[^.]+$/, ''),
        snapshot,
      })
      const st = useAgentStore.getState()
      st.setUndocked(docKey, true)
      st.setPanelOpen(false)
    }
    catch (e) {
      toast.error(`弹出聊天窗失败：${String((e as Error)?.message ?? e)}`)
      useAgentStore.getState().setPanelOpen(true)
    }
  }, [
    agentChatId,
    client,
    docKey,
    docInfo.fileName,
  ])

  // agent 面板回调（稳定引用配合 AgentPanel 的 React.memo：几何状态更新不再波及聊天面板）
  const collectPages = useCallback(
    () => (client
      ? collectAnchoredPages(client)
      : Promise.resolve([])),
    [client],
  )
  const onAgentUndock = useCallback(() => void undockChat(), [undockChat])

  // 面板展开即恢复/建立会话：优先激活本论文最近一条库内会话（能力协商恢复原生上下文），
  // 无会话时按默认 agent 新建。client 未就绪不动作——空 pages 的会话会让全文锚点链路整体失效且无补取路径
  useEffect(() => {
    if (
      !agentPanelOpen
      || rightPanelTab !== 'agent'
      || agentUndocked
      || !client
      || initializingAgentDocs.has(docKey)
    ) {
      return
    }
    initializingAgentDocs.add(docKey)
    void (async () => {
      try {
        const st = useAgentStore.getState()
        if (!st.agentsLoaded)
          await st.loadAgents()
        const cur = useAgentStore.getState()
        const active = cur.activeByDoc[docKey]
        const conv = active ? cur.convs[active] : undefined
        if (conv && (conv.opened || conv.connecting || conv.connectError))
          return
        if (active) {
          await cur.selectSession(docKey, active, { pagesProvider: collectPages })
          return
        }

        const row = await window.api.chatSessionEnsure(
          docInfo.paperId,
          docInfo.fileName,
          defaultAgentIdOf(cur) ?? undefined,
        )
        const latest = useAgentStore.getState()
        if (row && !latest.activeByDoc[docKey])
          await latest.selectSession(docKey, row.id, { pagesProvider: collectPages })
      }
      catch (e) {
        const message = e instanceof Error
          ? e.message
          : String(e)
        toast.error(`会话初始化失败：${message}`)
      }
      finally {
        initializingAgentDocs.delete(docKey)
      }
    })()
  }, [
    agentPanelOpen,
    rightPanelTab,
    agentUndocked,
    agentChatId,
    docKey,
    docInfo.paperId,
    docInfo.fileName,
    client,
    collectPages,
  ])

  const agentPanelRef = useRef<HTMLDivElement>(null)
  // agent 面板手动调宽（拖左缘）：与左侧栏同模式——直接写 style.width 不走 gsap，期间冻结 gsap 动画
  const [agentW, setAgentW] = useState(340)
  const agentWRef = useRef(340)
  agentWRef.current = agentW
  const agentResizingRef = useRef(false)
  usePanelCollapse(agentPanelRef, agentPanelOpen, agentWRef)

  /**
   * 拖拽 agent 面板左缘调宽：面板贴右缘，向左拖变宽；期间直接写 style.width，松手不改 PDF fit。
   *  @remarks pointer capture 把 move/up 定向到把手元素本身，拖出窗口/元素销毁都不留全局监听。
   */
  const startAgentResize = (ev: React.PointerEvent) => {
    startPanelResize(ev, {
      resizeRef: agentResizingRef,
      widthRef: agentWRef,
      setWidth: setAgentW,
      el: agentPanelRef,
      min: 260,
      max: 520,
      dir: -1,
    })
  }

  const renderPage = (n: number, priority: boolean) => {
    if (!client || !displayPageInfos)
      return null
    const i = n - 1

    const findHits = find.hitsByPage.get(n) ?? null
    const findActive = find.activePage === n
      ? find.activeIndexInPage
      : -1

    const pendingLayout = cardLayouts.pending.get(`${active.key}::${n}`)
    // 纵向链式预留的上游页：单栏取上一页，双栏取同屏列上一页（行=1-2/3-4 配对）；横向单行无下游消费
    const spillFrom = viewMode === 'dual'
      ? n - 2
      : n - 1
    return (
      <PageView
        key={n}
        engine={engine}
        client={client}
        pageInfo={displayPageInfos[i]}
        pageNumber={n}
        scale={layout.scale}
        priority={priority}
        gutterWidth={gutterWidth}
        gutterSpillIn={viewMode === 'horizontal'
          ? null
          : gutterSpills.get(spillFrom) ?? null}
        onGutterSpillChange={onGutterSpillChange}
        annotationsVisible={annotationsVisible}
        annotations={annotationsByPage.get(n) ?? EMPTY_ANNS}
        lastCreatedInk={lastCreatedInk}
        onInkAutoSelected={onInkAutoSelectedCb}
        onOpeningCardLayout={notifyCardLayout}
        annotationCardOrder={pendingLayout !== undefined
          ? pendingLayout
          : cardLayouts.saved?.[n] ?? null}
        annotationCardDragEnabled={cardLayouts.saved !== undefined && pendingLayout === undefined}
        annotationCardDragging={cardDragPage !== null}
        annotationCardDragOwnsPointer={cardDragOwnsPointerRef}
        onAnnotationCardDragChange={onAnnotationCardDragChange}
        onSaveAnnotationCardOrder={onSaveAnnotationCardOrder}
        annMode={annMode}
        createAnnotationCardByDefault={createAnnotationCardByDefault}
        lastColor={lastColor}
        barKind={barKind}
        onBarKindChange={setBarKind}
        onPickColor={onPickColorCb}
        userColors={userColors}
        flashId={flash?.id}
        flashKey={flash?.key}
        onCreate={onCreateCb}
        onUpdate={onUpdateCb}
        onDelete={onDeleteCb}
        onJumpDest={goToPos}
        formulas={formulasByPage.get(n) ?? NO_FORMULAS}
        onHoverAttachTarget={onHoverAttachTarget}
        onAddSelectionToChat={onAddSelectionToChat}
        onTranslateSelection={onTranslateSelection}
        onSelectionChange={onSelectionChange}
        onFormulaClick={onFormulaClick}
        onFormulaAtClick={onFormulaAtClick}
        formulaPickEnabled={formulaPickActive}
        attachHitEnabled={attachHitActive}
        imagePreviewEnabled={imagePreviewActive}
        onFigurePreview={onFigurePreview}
        paperId={docInfo.paperId}
        fileName={docInfo.fileName}
        findHits={findHits}
        findActiveIndex={findActive}
      />
    )
  }

  /** 页面区主体（早退式条件链）：无文档 → 错误 → 未就绪加载 → 按视图形态铺页 */
  const renderPagesArea = () => {
    if (!active) {
      return (
        <div className="p-10 text-center text-base text-faint">
          从主窗口的附件列表点击 PDF 打开
        </div>
      )
    }
    if (active.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center">
          <FileWarning size={24} className="text-danger-text" />
          <div className="text-base text-text">无法打开此 PDF</div>
          <div className="max-w-xl text-sm wrap-break-word text-faint">
            {active.error}
          </div>
        </div>
      )
    }
    if (!client || !displayPageInfos || !layout.count)
      return null
    return (
      <div className="relative" style={{ width: frame.contentW, height: frame.contentH }}>
        {renderPages.map(n => (
          <div key={n} data-pdf-slot={n} className="absolute w-max origin-top-left" style={frame.position(n)}>
            {renderPage(n, viewMode === 'horizontal'
              ? Math.abs(n - page) <= 1
              : n === page)}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-win text-text"
      onPointerDownCapture={() => {
        // 拖动结束事件可能先于 mouseup，按 Esc 取消时也可能尚未松手。
        if (cardDragPage === null)
          cardDragOwnsPointerRef.current = false
      }}
    >
      <ReaderToolbar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarPhase((phase) => {
          if (phase !== 'open')
            return 'open'
          return sidebarShown ? 'closing' : 'closed'
        })}
        pageCount={pageCount}
        page={page}
        goPage={goPage}
        engine={engine}
        setScale={setScale}
        onFitWidth={() => engine.fitWidth()}
        onFitHeight={() => engine.fitHeight()}
        fitDisabled={!base}
        annotationsVisible={annotationsVisible}
        onToggleAnnotations={() => setAnnotationsVisible(v => !v)}
        viewMode={viewMode}
        onToggleDual={() =>
          switchMode(viewMode === 'dual'
            ? 'vertical'
            : 'dual')}
        onToggleHorizontal={() =>
          switchMode(viewMode === 'horizontal'
            ? 'vertical'
            : 'horizontal')}
        annMode={annMode}
        setAnnMode={setAnnMode}
        lastColor={lastColor}
        laserOn={laserOn}
        onToggleLaser={toggleLaser}
        penSettings={penSettings}
        onPenSettingsChange={patchPenSettings}
        userColors={userColors}
        formulaPickEnabled={formulaPickActive}
        onToggleFormulaPick={() =>
          setFormulaPickEnabled((v) => {
            writeFormulaPickPref(!v)
            return !v
          })}
        attachHitEnabled={attachHitActive}
        onToggleAttachHit={() =>
          setAttachHitEnabled((v) => {
            writeChatAttachPref(!v)
            return !v
          })}
        imagePreviewEnabled={imagePreviewActive}
        onToggleImagePreview={() =>
          setImagePreviewEnabled((v) => {
            writeImagePreviewPref(!v)
            return !v
          })}
        layoutModelReady={layoutModelReady}
        formulaModelReady={formulaModelReady}
        rightPanelOpen={agentPanelOpen}
        agentUndocked={agentUndocked}
        onToggleRightPanel={() => {
          // 聊天弹在独立窗时开关即收回（快照由独立窗按收回请求链回传）
          if (agentUndocked) {
            setRightPanelTab('agent')
            window.api
              .agentChatDock(docKey)
              .then((requested) => {
                if (!requested) {
                  const st = useAgentStore.getState()
                  st.setUndocked(docKey, false)
                  st.setPanelOpen(true)
                  setRightPanelTab('agent')
                }
              })
              .catch(e =>
                logger().warn(
                  '[agent-chat] 收回请求失败:',
                  e instanceof Error
                    ? e.message
                    : String(e),
                ),
              )
          }
          else {
            setAgentPanelOpen(!agentPanelOpen)
          }
        }}
      />

      {/* 页面区（可带左侧统一侧边栏：挤压式动效，同主界面检查器；右缘可拖拽调宽，调宽不改 PDF 大小） */}
      <div className="flex min-h-0 flex-1">
        <div
          ref={sidebarRef}
          className="relative h-full flex-none overflow-hidden"
          style={{ width: 0, opacity: 0 }}
          aria-hidden={!sidebarShown}
          inert={!sidebarShown}
        >
          {/* 拖拽调宽把手：贴侧栏右缘 5px，仅展开时可用（收起时被 overflow 裁掉） */}
          <div
            className="absolute top-0 right-0 z-40 h-full w-1.25 cursor-col-resize"
            onPointerDown={startSidebarResize}
          />
          {client
            && active?.paperId
            && pageCount > 0
            && pageSizes.length > 0
            ? (
                <div className="h-full" style={{ width: sidebarW }}>
                  <Sidebar
                    tab={sidebarTab}
                    onTab={setSidebarTab}
                    sidebarShown={sidebarShown}
                    mountThumbnails={sidebarPhase !== 'closed'}
                    client={client}
                    paperId={active.paperId}
                    pageSizes={pageSizes}
                    page={page}
                    onJumpPage={goPage}
                    annotations={listAnns}
                    userColors={userColors}
                    onJumpAnnotation={goToAnnotation}
                    onMerge={onMergeCb}
                    onDeleteMany={onDeleteManyCb}
                    onUpdateColor={onUpdateColorCb}
                    onUpdateMeta={onUpdateMetaCb}
                    onUpdateComment={onUpdateCommentCb}
                    outline={activeOutline}
                    outlineLoading={outlineLoading}
                    outlineExtracting={outlineExtracting}
                    outlineProgress={outlineProgress}
                    outlineError={outlineError}
                    onExtractOutline={() => void extractOutline()}
                    onJumpOutline={onJumpOutline}
                  />
                </div>
              )
            : null}
        </div>
        {/* 页面区定位壳：查找浮条锚定其右上角（不随页面滚动，尺寸随侧栏/面板挤压同步变化） */}
        <div className="relative min-h-0 min-w-0 flex-1">
          <div
            ref={attachPages}
            aria-busy={!opened && !active.error}
            className={cn('relative size-full overflow-auto', !opened && !active.error && 'invisible')}
            style={{
              overflowAnchor: 'none',
              background: pdfGapColor(pdfTheme),
            }}
          >
            {renderPagesArea()}
            {/* 激光笔指读层：纯视觉轨迹（pointer-events-none）+ 接管页面区指针（容器捕获监听），滚轮零干预 */}
            {laserOn
              ? <LaserPointer containerRef={pagesRef} />
              : null}
            {/* 画笔涂写层：同容器接管方式采集笔迹并聚合落批注；key=docKey 换文档即重挂冲刷未提交组 */}
            {client && annMode === 'ink'
              ? (
                  <PenLayer
                    key={docKey}
                    containerRef={pagesRef}
                    settings={penSettings}
                    annotations={activeAnns}
                    onCreate={onCreatePenCb}
                    onAnnotationCreated={onInkCreatedCb}
                  />
                )
              : null}
          </div>
          {!opened && !active.error && (
            <div className="absolute inset-0">
              <ReaderLoading label="正在加载 PDF…" />
            </div>
          )}
          {find.open && (
            <FindBar
              query={find.query}
              onQueryChange={find.setQuery}
              caseSensitive={find.caseSensitive}
              onToggleCase={() => find.setCaseSensitive(v => !v)}
              total={find.total}
              current={find.active}
              searching={find.searching}
              onNext={findNext}
              onPrev={findPrev}
              onClose={closeFind}
              focusEpoch={find.focusEpoch}
            />
          )}
        </div>
        {/* 右侧 Agent/公式面板；左缘可拖拽调宽 */}
        <div
          ref={agentPanelRef}
          className="relative h-full flex-none overflow-hidden border-l border-hairline"
          style={{ width: 0, opacity: 0 }}
          aria-hidden={!agentPanelOpen}
        >
          {/* 拖拽调宽把手：贴面板左缘 5px，仅展开时可用（收起时被 overflow 裁掉） */}
          <div
            className="absolute top-0 left-0 z-40 h-full w-1.25 cursor-col-resize"
            onPointerDown={startAgentResize}
          />
          <div className="flex h-full flex-col" style={{ width: agentW }}>
            <div className="flex flex-none items-end gap-1 border-b border-hairline bg-panel p-2">
              <Tabs
                items={[
                  { id: 'agent', label: 'Agent' },
                  {
                    id: 'formula',
                    label: formulaPickBusy ? '公式（识别中）' : '公式',
                  },
                ]}
                value={rightPanelTab}
                onChange={setRightPanelTab}
                label="右侧面板"
                className="border-0 bg-transparent p-0"
                cursorClassName="rounded-none bg-transparent shadow-none border-b-2 border-accent"
                itemClassName="px-2 pb-1.5 pt-1 text-sm leading-none"
              />
            </div>
            <div className="min-h-0 flex-1">
              <div className="h-full" hidden={rightPanelTab !== 'agent'}>
                <RightPanelContent active={agentPanelOpen && rightPanelTab === 'agent'}>
                  <AgentPanel
                    chatId={agentChatId}
                    paperId={docInfo.paperId}
                    fileName={docInfo.fileName}
                    pagesProvider={collectPages}
                    onUndock={onAgentUndock}
                  />
                </RightPanelContent>
              </div>
              <div className="h-full" hidden={rightPanelTab !== 'formula'}>
                <RightPanelContent active={agentPanelOpen && rightPanelTab === 'formula'}>
                  <FormulaPanel
                    latex={formulaEditorLatex}
                    onLatexChange={setFormulaEditorLatex}
                    formulaCount={formulaItems.length}
                    locatedCount={
                      formulaItems.filter(formula => formula.region).length
                    }
                    isMainPdf={isMainPdf}
                  />
                </RightPanelContent>
              </div>
            </div>
          </div>
        </div>
      </div>
      {selectionTranslation && (
        <SelectionTranslationPanel
          request={selectionTranslation}
          pinned={selectionTranslationPinned}
          onPinnedChange={setSelectionTranslationPinned}
          onClose={closeSelectionTranslation}
        />
      )}
    </div>
  )
}
