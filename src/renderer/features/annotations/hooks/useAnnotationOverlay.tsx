/**
 * @description 页内批注上屏编排 hook：单页批注的状态与交互中枢——选区创建、卡片列避让重排、命中钉住、
 * 页内右键菜单、把手拖动与高亮几何；由 pdf/PageView 编排进页面表面，呈现交给本域组件。
 */

import useEdgeDrag from '@renderer/features/annotations/hooks/useEdgeDrag'
import { ANNOTATION_CARD_GAP, type AnnotationSpill, firstPageOf, layoutAnnotationCards, quadsForOf } from '@renderer/features/annotations/lib/annotationLayout'
import { buildSelectionQuads, type Rect, type SelBar } from '@renderer/lib/pageGeometry'
import { inkHitAt } from '@renderer/lib/penStroke'
import { type AnnColor } from '@shared/lib/annColors'
import { type Annotation, type AnnotationCardOrder, type AnnotationKind, type AnnotationSegment } from '@shared/types'
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

/**
 * @description 选区文本规范化：PDF 跨行句子整理为连续可粘贴文本——行尾连字符先接回整词。
 *              剩余换行按 CJK 感知拼接，两侧均为中日韩字符直接相接，否则并入单个空格。
 * @param text 选区原文（各行文本首尾相接，行间无分隔符）。
 * @returns 拼接后的单行文本；公式、表格等结构化文本会被错误拍平（规范化的固有代价）。
 */
function normalizeSelectionText(text: string): string {
  return text
    // 西文断字接回（knowl-\nedge → knowledge）
    .replace(/(\p{L})-\n(?=\p{L})/gu, '$1')
    // 中日韩字符间的换行（含段落连换行）直接拼接，不插空格
    .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\n+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, '')
    .replace(/\n+/g, ' ')
}

/**
 * @description 编排 PDF 单页的批注交互、卡片排布与原文连线。
 */
export default function useAnnotationOverlay(opts: {
  pageNumber: number
  wrapRef: RefObject<HTMLDivElement | null>
  textLayerRef: RefObject<HTMLDivElement | null>
  /** 该页当前渲染尺寸（几何换算、卡片与连线定位的基准） */
  size: { w: number, h: number }
  annotations: Annotation[]
  cardOrder: AnnotationCardOrder | null
  /** 上一页 gutter 溢入本页页底的深度（跨页链式预留的输入；首页或无上游页为 null） */
  spillIn: AnnotationSpill | null
  /** 本页 gutter 溢出深度上报：宿主登记后转交下一页作链式预留 */
  onSpillChange: (page: number, spill: AnnotationSpill) => void
  cardDragging: boolean
  showAnns: boolean
  gutterWidth: number
  annMode: AnnotationKind | 'none'
  // 新建高亮或下划线时是否自动打开批注卡。
  createAnnotationCardByDefault: boolean
  // 会话内记忆色（高亮/下划线共用一份）：激活态直建取色与浮条选中环共用
  lastColor: string
  barKind: AnnotationKind
  onBarKindChange: (kind: AnnotationKind) => void
  // 创建取色 → 更新会话内记忆色
  onPickColor: (color: string) => void
  userColors: AnnColor[]
  onCreate: (segment: AnnotationSegment, color: string, kind: AnnotationKind) => Promise<Annotation | null>
  onUpdate: (id: string, patch: { comment?: string, color?: string, kind?: string, style?: string | null, segments?: AnnotationSegment[] }) => void | Promise<boolean>
  onDelete: (id: string) => void
}) {
  const {
    pageNumber,
    wrapRef,
    textLayerRef,
    size,
    annotations,
    cardOrder,
    spillIn,
    onSpillChange,
    cardDragging,
    showAnns,
    gutterWidth,
    annMode,
    createAnnotationCardByDefault,
    lastColor,
    barKind,
    onBarKindChange,
    onPickColor,
    userColors,
    onCreate,
    onUpdate,
    onDelete,
  } = opts
  const cardElementsRef = useRef(new Map<string, HTMLDivElement>())
  const cardObserverRef = useRef<ResizeObserver | null>(null)
  const registerCard = useCallback((id: string, element: HTMLDivElement | null) => {
    const previous = cardElementsRef.current.get(id)
    if (previous === element)
      return
    if (previous) {
      cardObserverRef.current?.unobserve(previous)
      cardElementsRef.current.delete(id)
    }
    if (element) {
      cardElementsRef.current.set(id, element)
      cardObserverRef.current?.observe(element, { box: 'border-box' })
    }
  }, [])

  const [selBar, setSelBar] = useState<SelBar | null>(null)
  const [commentComposerId, setCommentComposerId] = useState<string | null>(null)
  /** 点击高亮后的钉住态：把手常驻显示，不随卡片悬停消失；点空白处取消 */
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [inkMovePreview, setInkMovePreview] = useState<{ id: string, segments: AnnotationSegment[] } | null>(null)
  const [heights, setHeights] = useState(() => new Map<string, number>())
  const [previousCardDragging, setPreviousCardDragging] = useState(cardDragging)
  if (previousCardDragging !== cardDragging) {
    setPreviousCardDragging(cardDragging)
    if (cardDragging)
      setActiveId(null)
  }
  const visibleActiveId = cardDragging ? null : activeId

  const quadsFor = (a: Annotation) => quadsForOf(a, pageNumber)

  // 边缘拖动：批注交互 hook，依赖页面表面的 wrap/textLayer refs
  const updateEdgeAnnotation = useCallback(
    (id: string, patch: Parameters<typeof onUpdate>[1]) => {
      void onUpdate(id, patch)
    },
    [onUpdate],
  )
  const { dragQuads, startHandleDrag } = useEdgeDrag({
    wrapRef,
    textLayerRef,
    pageNumber,
    onUpdate: updateEdgeAnnotation,
  })

  const pageAnns = useMemo(() => annotations.filter(a => quadsForOf(a, pageNumber).length > 0), [annotations, pageNumber])
  const H = size.h || 0
  /** 页内高亮右键菜单状态：命中的批注 + 菜单锚点（视口坐标，portal 渲染避免被裁剪） */
  const [pageMenu, setPageMenu] = useState<{ a: Annotation, cx: number, cy: number } | null>(null)

  /**
   * 归一化坐标命中的最上层批注（绘制序越后越靠上；容差 0.4% 页宽便于点边缘细下划线；
      ink 批注走笔画点距判定而非包围盒）
   */
  const hitAnn = (nx: number, ny: number): Annotation | null => {
    const sw = size.w || 600
    const sh = size.h || 800
    for (let i = pageAnns.length - 1; i >= 0; i--) {
      const a = pageAnns[i]
      if (a.kind === 'ink') {
        if (inkHitAt(a, pageNumber, nx * sw, ny * sh, sw, sh))
          return a
        continue
      }
      for (const q of quadsFor(a)) {
        if (nx >= q.x - 0.004 && nx <= q.x + q.w + 0.004 && ny >= q.y - 0.004 && ny <= q.y + q.h + 0.004)
          return a
      }
    }
    return null
  }

  /**
   * @description 页面右键：命中高亮 → 接管出删除/改色菜单；未命中放行原生菜单（复制等）。
      批注隐藏态标记不可见，一律放行原生菜单并清掉残留菜单状态。
   */
  const onPageContextMenu = (ev: ReactMouseEvent) => {
    const wrap = wrapRef.current
    if (!wrap || !showAnns) {
      setPageMenu(null)
      return
    }
    const r = wrap.getBoundingClientRect()
    const hit = hitAnn((ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height)
    if (!hit) {
      setPageMenu(null)
      return
    }
    ev.preventDefault()
    ev.stopPropagation()
    setActiveId(hit.id)
    setPageMenu({ a: hit, cx: ev.clientX, cy: ev.clientY })
  }

  // 画笔与文字标注直接画在页面上，不使用批注卡。
  const cardAnns = useMemo(
    () => pageAnns.filter(a =>
      a.kind !== 'ink'
      && a.kind !== 'text'
      && firstPageOf(a) === pageNumber
      && (!!a.comment?.trim() || a.id === commentComposerId),
    ),
    [pageAnns, pageNumber, commentComposerId],
  )
  const cardLayout = useMemo(
    () => layoutAnnotationCards(cardAnns, pageNumber, H, heights, cardOrder, spillIn ?? undefined),
    [
      cardAnns,
      pageNumber,
      H,
      heights,
      cardOrder,
      spillIn,
    ],
  )

  // 排布稳定后上报溢出页底的深度：并入上游基线透传（无卡中间页不断链），宿主登记转交下一页作同栏初始占位
  useLayoutEffect(() => {
    const spill: AnnotationSpill = { left: 0, right: 0 }
    for (const side of ['left', 'right'] as const) {
      const lastId = cardLayout.order[side].at(-1)
      const last = lastId
        ? cardLayout.positions.get(lastId)
        : undefined
      const own = last
        ? last.top + last.height + ANNOTATION_CARD_GAP - H
        : 0
      // 上游溢入深度超出本页页底的部分（spillIn 以本页顶为原点）继续向下游预留
      const carried = (spillIn?.[side] ?? 0) - H
      spill[side] = Math.max(0, own, carried)
    }
    onSpillChange(pageNumber, spill)
  }, [
    cardLayout,
    H,
    onSpillChange,
    pageNumber,
    spillIn,
  ])

  const hitTest = (nx: number, ny: number): string | null => {
    const sw = size.w || 600
    const sh = size.h || 800
    for (const a of annotations) {
      if (a.kind === 'ink') {
        if (inkHitAt(a, pageNumber, nx * sw, ny * sh, sw, sh))
          return a.id
        continue
      }
      for (const q of quadsFor(a)) {
        if (nx >= q.x && nx <= q.x + q.w && ny >= q.y && ny <= q.y + q.h)
          return a.id
      }
    }
    return null
  }

  /** 从选区 quads 创建标记：记忆色同步 + 落库 + 清选区/浮条 + 选中新标记。 */
  const createAt = async (quads: Rect[], text: string, color: string, kind: AnnotationKind) => {
    onPickColor(color)
    const a = await onCreate({ page: pageNumber, quads, text }, color, kind)
    setSelBar(null)
    try {
      window.getSelection()?.removeAllRanges()
    }
    catch {
      /* ignore */
    }
    if (a) {
      setActiveId(a.id)
      if (createAnnotationCardByDefault)
        setCommentComposerId(a.id)
    }
  }

  // 鼠标抬起：拖选 → 直建（激活态）或弹创建浮条；批注隐藏态下选区交互同样可用，
  // 仅命中/钉住不参与（隐藏态标记不可见即不可点）
  const onMouseUp = (e: ReactMouseEvent) => {
    const wrap = wrapRef.current
    if (!wrap)
      return
    const r = wrap.getBoundingClientRect()
    const sel = window.getSelection()
    const container = textLayerRef.current
    if (sel && !sel.isCollapsed && sel.rangeCount && container) {
      const range = sel.getRangeAt(0)
      if (container.contains(range.startContainer) && container.contains(range.endContainer)) {
        // 逐文本节点收集 + 行分组 + 区间并集（见 buildSelectionQuads）——
        // 行尾短词不丢、紧字框/行高框成对矩形被并集消化
        const { quads, rects } = buildSelectionQuads(range, container, r)
        const text = sel.toString().trim()
        if (quads.length && text && rects.length) {
          const first = rects[0]
          const last = rects[rects.length - 1]
          if (annMode === 'highlight' || annMode === 'underline') {
            // 激活态：拖选即建（当前类型 + 当前色），浮条不弹、激活保持
            void createAt(quads, text, lastColor, annMode)
          }
          else if (annMode === 'none') {
            // 未激活：弹创建浮条（选区保持自绘蓝色直至点色创建）；画笔态选中文字不参与标注链路
            setSelBar({
              quads,
              text,
              px: (first.left + last.right) / 2 - r.left,
              py: first.top - r.top,
              by: last.bottom - r.top,
            })
          }
          return
        }
      }
    }
    const p = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
    const hit = showAnns
      ? hitTest(p.x, p.y)
      : null
    if (hit) {
      // 点亮选中态并**钉住**（把手常驻，不随鼠标离开卡片消失）；不滚动页面
      setActiveId(hit)
      setPinnedId(hit)
      setSelBar(null)
    }
    else {
      setActiveId(null)
      setPinnedId(null)
      setSelBar(null)
    }
  }

  /** 复制浮条选中文本：规范化后写剪贴板，随即按创建链路同款收尾（关浮条 + 清选区）。 */
  const copySelection = () => {
    if (!selBar)
      return
    void navigator.clipboard.writeText(normalizeSelectionText(selBar.text))
    setSelBar(null)
    try {
      window.getSelection()?.removeAllRanges()
    }
    catch {
      /* ignore */
    }
  }

  const saveComment = async (id: string, value: string) => {
    const a = annotations.find(x => x.id === id)
    const comment = value.trim()
      ? value
      : ''
    setCommentComposerId((current) => {
      if (current === id)
        return null
      return current
    })
    if (!a)
      return false
    if ((a.comment || '') === comment)
      return true
    return (await onUpdate(id, { comment })) === true
  }

  const addComment = (id: string) => {
    setCommentComposerId(id)
    setPageMenu(null)
  }

  const gw = gutterWidth
  const showGutters = showAnns && gw > 0 && cardAnns.length > 0
  const cardW = gw - 14
  const pageLeft = showGutters ? gw : 0

  // 编辑器挂载或内容换行会改变卡片高度，量取边框盒后重新排布两栏。
  const measureCardHeights = useCallback(() => {
    const next = new Map<string, number>()
    for (const [id, el] of cardElementsRef.current) next.set(id, el.offsetHeight)
    setHeights(prev => prev.size === next.size
      && [...next].every(([id, height]) => prev.get(id) === height)
      ? prev
      : next)
  }, [])

  useLayoutEffect(() => {
    if (!showGutters)
      return
    const ro = new ResizeObserver(measureCardHeights)
    cardObserverRef.current = ro
    for (const el of cardElementsRef.current.values()) ro.observe(el, { box: 'border-box' })
    return () => {
      ro.disconnect()
      cardObserverRef.current = null
    }
  }, [
    showGutters,
    cardAnns,
    gutterWidth,
    measureCardHeights,
  ])

  // 悬浮批注卡时画红色虚线，从卡片真实位置斜连到对应高亮——卡片在下方时线是斜的，而非在高亮行横飘。
  let conn: ReactNode = null
  if (showGutters && visibleActiveId) {
    const a = annotations.find(x => x.id === visibleActiveId)
    const q = a
      ? quadsFor(a)[0]
      : undefined
    const position = cardLayout.positions.get(visibleActiveId)
    if (q && position) {
      const W = size.w || 600
      const { side, top, height } = position
      const cy = top + height / 2
      const hy = (q.y + q.h / 2) * H
      let x1: number, y1: number, x2: number, y2: number
      if (side === 'left') {
        x1 = cardW // 左 gutter 卡片右缘
        y1 = cy
        x2 = pageLeft + q.x * W // 高亮左缘
        y2 = hy
      }
      else {
        x1 = pageLeft + W + 14 // 右 gutter 卡片左缘
        y1 = cy
        x2 = pageLeft + (q.x + q.w) * W // 高亮右缘
        y2 = hy
      }
      conn = (
        <>
          <path
            d={`M ${x1} ${y1} C ${x1 + (x2 - x1) * 0.5} ${y1}, ${x1 + (x2 - x1) * 0.5} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke="#eb5757"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
          <circle cx={x2} cy={y2} r={2.5} fill="#eb5757" />
        </>
      )
    }
  }

  return {
    showAnns,
    showGutters,
    cardsReady: !showGutters || cardAnns.every(annotation => heights.has(annotation.id)),
    cardW,
    annotations,
    pageNumber,
    selBar,
    pageMenu,
    setPageMenu,
    addComment,
    commentComposerId,
    pinnedId,
    activeId: visibleActiveId,
    setActiveId,
    inkMovePreview,
    setInkMovePreview,
    cardDragging,
    registerCard,
    cardAnns,
    cardLayout,
    dragQuads,
    startHandleDrag,
    quadsFor,
    conn,
    createAt,
    copySelection,
    saveComment,
    onMouseUp,
    onPageContextMenu,
    palette: userColors,
    lastColor,
    barKind,
    onBarKindChange,
    onUpdate,
    onDelete,
  }
}

/**
 * @description 单页批注上屏编排契约：useAnnotationOverlay 的返回值，上屏组件与宿主 pdf/PageView 共用。
 */
export type PageAnnotationOverlay = ReturnType<typeof useAnnotationOverlay>
