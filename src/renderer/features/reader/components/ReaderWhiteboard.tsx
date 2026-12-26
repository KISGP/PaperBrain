/**
 * @description 使用 JSON Canvas 文件格式编辑论文附件白板。
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import Select from '@renderer/components/ui/Select'
import DocumentRecovery from '@renderer/components/widget/DocumentRecovery'
import { MarkdownCardInput } from '@renderer/components/widget/markdown-input'
import ReaderLoading from '@renderer/features/reader/components/ReaderLoading'
import { cn } from '@renderer/lib/cn'
import { reportDocumentState, watchDocument } from '@renderer/lib/documentService'
import { logger } from '@renderer/lib/logger'
import { MAX_PASTED_IMAGE_BYTES, pastedImageExtension, pastedImageFileNameFromPath, relativePastedImagePath } from '@shared/lib/markdownImages'
import { pastedImageUrl } from '@shared/lib/pbimg'
import { Background, BackgroundVariant, BaseEdge, type Connection, ConnectionLineType, ConnectionMode, type DefaultEdgeOptions, type Edge, type EdgeProps, type FinalConnectionState, getBezierPath, getSmoothStepPath, getStraightPath, Handle, MarkerType, type Node, NodeChangeset, type NodeProps, NodeResizer, type OnConnectStartParams, type OnEdgesChange, type OnNodeDrag, type OnNodesChange, Position, ReactFlow, ReactFlowProvider, reconnectEdge, type ResizeDragEvent, type ResizeParamsWithDirection, SelectionMode, useEdgesState, useNodesState, useReactFlow, useReactFlowStoreApi, useViewportStore, type Viewport, ViewportPortal, type XYPosition } from '@xyflow/react'
import { AlignCenterVertical, AlignEndVertical, AlignHorizontalJustifyCenter, AlignStartVertical, ArrowLeft, ArrowLeftRight, ArrowRight, BoxSelect, CornerDownRight, FilePlus2, Focus, FolderPlus, Grid3X3, Grip, Magnet, Maximize2, Minus, MoveRight, Palette, Plus, Redo2, Scan, Search, Spline, Square, SquareDashed, SquareSlash, Trash2, Undo2, X } from 'lucide-react'
import { createContext, type CSSProperties, type Dispatch, type KeyboardEvent, type ReactNode, type Ref, type RefObject, type SetStateAction, use, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import toast from 'react-hot-toast'
import BoardConflict from './BoardConflict'
import '@xyflow/react/style.css'

/**
 * @description JSON Canvas 节点在画布上的状态。
 */
interface WhiteboardNodeData extends Record<string, unknown> {
  text: string
  file?: string
  label: string
  color?: string
  borderStyle?: BorderStyle
}

type BorderStyle = 'none' | 'solid' | 'dashed'
type CanvasBackgroundStyle = 'dots' | 'grid' | 'none'
type CanvasLineType = 'curve' | 'straight' | 'orthogonal'

/**
 * @description 白板节点和连线的编辑动作。
 */
interface WhiteboardActions {
  paperId: string
  fileName: string
  activeCardId: string | null
  editingId: string | null
  expandedCardId: string | null
  editorOverlayHost: RefObject<HTMLDivElement | null>
  getText: (id: string, fallback: string) => string
  retainCardEditors: () => void
  beginEdit: (id: string) => void
  collapseCard: (id: string) => void
  deleteGroup: (id: string) => void
  changeText: (id: string, text: string) => void
  changeLabel: (id: string, label: string) => void
  endEdit: (id?: string) => void
  resizeStart: (id: string, event: ResizeDragEvent, params: ResizeStartParams) => void
  resize: (id: string, event: ResizeDragEvent, params: ResizeParamsWithDirection) => void
  resizeEnd: (id: string) => void
  reconnect: (id: string, connection: Connection) => void
}

/**
 * @description 白板节点。
 */
type WhiteboardNode = Node<WhiteboardNodeData, 'text' | 'file' | 'group'>

/**
 * @description 白板连线在画布上的附加数据。
 */
interface WhiteboardEdgeData extends Record<string, unknown> {
  color?: string
  lineType?: CanvasLineType
  labelEditor?: ReactNode
}

/**
 * @description 白板连线。
 */
type WhiteboardEdge = Edge<WhiteboardEdgeData>

/**
 * @description 符合 JSON Canvas 规范的附件文档。
 */
interface CanvasDocument {
  nodes: Array<Record<string, unknown>>
  edges: Array<Record<string, unknown>>
}

/**
 * @description 白板剪贴板携带的画布数据与节点父子关系。
 */
interface WhiteboardClipboardPayload {
  version: 1
  document: CanvasDocument
  parents: Array<{ id: string, parentId: string }>
}

/**
 * @description 白板组件的附件标识。
 */
interface ReaderWhiteboardProps {
  paperId: string
  fileName: string
}

interface CanvasSnapshot {
  nodes: WhiteboardNode[]
  edges: WhiteboardEdge[]
}

/**
 * @description 尚未提交到白板节点的卡片 Markdown 草稿。
 */
interface WhiteboardTextDraft {
  id: string
  text: string
  revision: number
}

interface ContextMenuState {
  x: number
  y: number
  canvasX: number
  canvasY: number
}

/**
 * @description 一个轴上的卡片对齐线及其在另一轴上的范围。
 */
interface AlignmentGuide {
  coordinate: number
  from: number
  to: number
  anchor: typeof ALIGNMENT_ANCHORS[number]
}

/**
 * @description 卡片吸附后的画布位置及命中的对齐线。
 */
interface CardAlignment {
  position: XYPosition
  x?: AlignmentGuide
  y?: AlignmentGuide
}

/**
 * @description 拖动中应用在画布上的卡片吸附位置和对齐线。
 */
interface AlignmentPreview extends CardAlignment {
  nodeId: string
  parentOrigin: XYPosition
}

interface ResizeAlignmentTarget {
  coordinate: number
  from: number
  to: number
}

interface ResizeAlignmentTargets {
  xEdges: ResizeAlignmentTarget[]
  yEdges: ResizeAlignmentTarget[]
  widths: ResizeAlignmentTarget[]
  heights: ResizeAlignmentTarget[]
}

interface ResizeHandleSides {
  x: 'left' | 'right' | null
  y: 'top' | 'bottom' | null
}

interface ResizeSession {
  nodeId: string
  parentOrigin: XYPosition
  start: ResizeStartParams
  startPointer: XYPosition
  handle: ResizeHandleSides
  targets: ResizeAlignmentTargets
}

interface ResizeStartParams {
  x: number
  y: number
  width: number
  height: number
}

interface ResizeDimensionGuide {
  axis: AlignmentAxis
  coordinate: number
  from: number
  to: number
  value: number
}

interface ResizeAlignmentPreview {
  nodeId: string
  alignment: CardAlignment
  dimensions: ResizeDimensionGuide[]
}

interface ResizeNodeOverride {
  nodeId: string
  x: number
  y: number
  width: number
  height: number
}

interface AlignmentBounds {
  origin: XYPosition
  size: XYPosition
}

type AlignmentAxis = keyof XYPosition
type AlignmentTargets = Record<AlignmentAxis, AlignmentGuide[][]>

/**
 * @description 卡片拖动时鼠标到卡片左上角的画布坐标偏移。
 */
interface AlignmentDrag {
  nodeId: string
  parentOrigin: XYPosition
  offset: XYPosition
  point: XYPosition
  size: XYPosition
  targets: AlignmentTargets
}

const AUTOSAVE_MS = 800
const MAX_SAVE_RETRY_MS = 30_000
const SAVE_ERROR_TOAST_ID = 'whiteboard-save-failed'
const MIN_ZOOM = 0.1
const MAX_ZOOM = 4
const GRID_GAP = 24
const GRID_DOT_SIZE = 2
const SNAP_GRID: [number, number] = [GRID_GAP, GRID_GAP]
const CARD_SNAP_DISTANCE = 12
const CARD_SNAP_NEIGHBOR_DISTANCE = 120
const CARD_SUMMARY_MAX_ZOOM = 0.35
const SEARCH_RESULT_LIMIT = 30
const ALIGNMENT_AXES = ['x', 'y'] as const
const ALIGNMENT_ANCHORS = [0.5, 0, 1] as const
const GROUP_HORIZONTAL_INSET = 32
const WHITEBOARD_CLIPBOARD_ATTRIBUTE = 'data-paperbrain-whiteboard'
const WHITEBOARD_CLIPBOARD_MAX_LENGTH = 5_000_000
const DEFAULT_TEXT_SIZE = { width: 320, height: 190 }
const DEFAULT_GROUP_SIZE = { width: 520, height: 360 }
function defaultBorderStyle(node: WhiteboardNode): BorderStyle {
  if (node.data.borderStyle)
    return node.data.borderStyle
  if (node.type === 'file')
    return 'none'
  return node.type === 'group'
    ? 'dashed'
    : 'solid'
}

const MIN_TEXT_WIDTH = 180
const MIN_TEXT_HEIGHT = 100
const DEFAULT_EDGE_OPTIONS: DefaultEdgeOptions = {
  type: 'default',
  markerEnd: { type: MarkerType.ArrowClosed },
}
const EDGE_ARROW_OPTIONS = [
  { value: 'none', label: '无箭头', mark: <Minus size={14} /> },
  { value: 'to', label: '指向终点', mark: <ArrowRight size={14} /> },
  { value: 'from', label: '指向起点', mark: <ArrowLeft size={14} /> },
  { value: 'both', label: '双向箭头', mark: <ArrowLeftRight size={14} /> },
] as const
const BORDER_STYLE_OPTIONS = [
  { value: 'none', label: '无边框', mark: <SquareSlash size={14} /> },
  { value: 'solid', label: '实线边框', mark: <Square size={14} /> },
  { value: 'dashed', label: '虚线边框', mark: <SquareDashed size={14} /> },
] as const
const CANVAS_BACKGROUND_OPTIONS = [
  { value: 'dots', label: '点阵', mark: <Grip size={14} /> },
  { value: 'grid', label: '方格', mark: <Grid3X3 size={14} /> },
  { value: 'none', label: '无背景', mark: <SquareSlash size={14} /> },
] as const
const CANVAS_LINE_OPTIONS = [
  { value: 'curve', label: '曲线', mark: <Spline size={14} /> },
  { value: 'straight', label: '直线', mark: <MoveRight size={14} /> },
  { value: 'orthogonal', label: '直角折线', mark: <CornerDownRight size={14} /> },
] as const
const CARD_ALIGNMENT_OPTIONS = [
  { value: 'left', label: '左对齐', mark: <AlignStartVertical size={14} /> },
  { value: 'center', label: '居中对齐', mark: <AlignCenterVertical size={14} /> },
  { value: 'right', label: '右对齐', mark: <AlignEndVertical size={14} /> },
] as const
const FLOW_PRO_OPTIONS = { hideAttribution: true }
const WHITEBOARD_TOOL_CLASS = 'inline-flex size-8 items-center justify-center rounded-[0.45rem] border-0 bg-transparent text-muted cursor-pointer hover:bg-hover hover:text-text aria-pressed:bg-[color-mix(in_srgb,var(--color-accent)_14%,var(--color-panel))] aria-pressed:text-accent focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-1 disabled:cursor-default disabled:opacity-40'
const WHITEBOARD_MENU_ITEM_CLASS = 'flex h-8 w-full items-center gap-[0.55rem] rounded-[0.4rem] border-0 bg-transparent px-[0.55rem] text-left text-[0.8rem] text-text cursor-pointer hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-1'
const WHITEBOARD_COLOR_CLASS = 'size-[1.05rem] rounded-full border border-[color-mix(in_srgb,var(--color-text)_18%,transparent)] cursor-pointer hover:outline-2 hover:outline-accent-line hover:outline-offset-2'
const WHITEBOARD_COLOR_CLEAR_CLASS = 'size-[0.85rem] rounded-full border border-muted bg-[linear-gradient(135deg,transparent_45%,var(--color-danger-text)_46%,var(--color-danger-text)_54%,transparent_55%)]'
const WHITEBOARD_MARKDOWN_CLASS = [
  '[&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-[0.45rem]',
  '[&_h1]:my-[0.7rem] [&_h1]:mb-[0.4rem] [&_h1]:text-[1.25rem] [&_h1]:font-[650] [&_h1]:leading-[1.3]',
  '[&_h2]:my-[0.7rem] [&_h2]:mb-[0.4rem] [&_h2]:text-[1.1rem] [&_h2]:font-[650] [&_h2]:leading-[1.3]',
  '[&_h3]:my-[0.7rem] [&_h3]:mb-[0.4rem] [&_h3]:text-[0.95rem] [&_h3]:font-[650] [&_h3]:leading-[1.3]',
  '[&_h4]:my-[0.7rem] [&_h4]:mb-[0.4rem] [&_h4]:text-[0.95rem] [&_h4]:font-[650] [&_h4]:leading-[1.3]',
  '[&_h5]:my-[0.7rem] [&_h5]:mb-[0.4rem] [&_h5]:text-[0.95rem] [&_h5]:font-[650] [&_h5]:leading-[1.3]',
  '[&_h6]:my-[0.7rem] [&_h6]:mb-[0.4rem] [&_h6]:text-[0.95rem] [&_h6]:font-[650] [&_h6]:leading-[1.3]',
  '[&_ul]:my-[0.45rem] [&_ul]:pl-[1.3rem] [&_ul]:list-disc [&_ol]:my-[0.45rem] [&_ol]:pl-[1.3rem] [&_ol]:list-decimal',
  '[&_blockquote]:my-[0.6rem] [&_blockquote]:border-l-2 [&_blockquote]:border-accent-line [&_blockquote]:pl-3 [&_blockquote]:text-muted',
  '[&_pre]:my-2 [&_pre]:overflow-auto [&_pre]:rounded [&_pre]:bg-hover [&_pre]:p-[0.6rem] [&_pre]:font-pb-mono',
  '[&_code]:rounded [&_code]:bg-hover [&_code]:px-[0.22rem] [&_code]:py-[0.08rem] [&_code]:font-pb-mono [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_hr]:my-[0.7rem] [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-hairline [&_table]:border-collapse',
  '[&_th]:border [&_th]:border-hairline [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-hairline [&_td]:px-2 [&_td]:py-1',
  '[&_th]:bg-hover [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2',
].join(' ')
const WHITEBOARD_COLORS = [
  { id: '1', name: '红色', value: '#f28b82' },
  { id: '2', name: '橙色', value: '#fbbc04' },
  { id: '3', name: '黄色', value: '#fff475' },
  { id: '4', name: '绿色', value: '#ccff90' },
  { id: '5', name: '青色', value: '#a7ffeb' },
  { id: '6', name: '紫色', value: '#d7aefb' },
] as const
const SIDE_NAMES = ['left', 'right', 'top', 'bottom'] as const
type CanvasSide = typeof SIDE_NAMES[number]
const cardVisibilityCallbacks = new WeakMap<Element, (visible: boolean) => void>()
let cardVisibilityObserver: IntersectionObserver | null = null

/**
 * @description 共享观察白板卡片与视口的相交状态。
 * @param element 卡片根元素。
 * @param onChange 可视状态变化回调。
 * @returns 停止观察卡片的函数。
 */
function observeCardVisibility(element: Element, onChange: (visible: boolean) => void): () => void {
  cardVisibilityObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      cardVisibilityCallbacks.get(entry.target)?.(entry.isIntersecting)
  })
  cardVisibilityCallbacks.set(element, onChange)
  cardVisibilityObserver.observe(element)
  return () => {
    cardVisibilityObserver?.unobserve(element)
    cardVisibilityCallbacks.delete(element)
  }
}

const nodeTypes = { text: WhiteboardCard, file: WhiteboardImage, group: WhiteboardGroup }
const edgeTypes = { default: WhiteboardEdgeView }
const WhiteboardActionsContext = createContext<WhiteboardActions | null>(null)

/**
 * @description 选区工具条在节点和连线渲染器之间共享的定位信息。
 */
interface WhiteboardSelectionToolbarContextValue {
  edgeId: string | null
  content: ReactNode
  hostRef: RefObject<HTMLDivElement | null>
}

const WhiteboardSelectionToolbarContext = createContext<WhiteboardSelectionToolbarContextValue | null>(null)

interface FloatingToolbarPosition {
  left: number
  top: number
  centered: boolean
}

interface FloatingToolbarRect {
  left: number
  top: number
  right: number
  bottom: number
}

function getEdgeToolbarPathSamples(path: string, zoom: number): XYPosition[] {
  if (typeof document === 'undefined')
    return []
  const pathElement = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  pathElement.setAttribute('d', path)
  const length = pathElement.getTotalLength()
  if (!Number.isFinite(length) || length <= 0)
    return []
  const count = Math.min(512, Math.max(24, Math.ceil(length * zoom / 8)))
  return Array.from({ length: count + 1 }, (_, index) => {
    const point = pathElement.getPointAtLength(length * index / count)
    return { x: point.x, y: point.y }
  })
}

function getEdgeToolbarPosition({
  anchor,
  pathSamples,
  toolbarSize,
  hostSize,
  viewportX,
  viewportY,
  zoom,
  nodeRects,
}: {
  anchor: XYPosition
  pathSamples: XYPosition[]
  toolbarSize: { width: number, height: number }
  hostSize: { width: number, height: number }
  viewportX: number
  viewportY: number
  zoom: number
  nodeRects: FloatingToolbarRect[]
}): FloatingToolbarPosition | null {
  if (!toolbarSize.width || !toolbarSize.height || !hostSize.width || !hostSize.height)
    return null

  const flowPoints = pathSamples.length >= 3
    ? pathSamples
    : [anchor]
  const screenPoints = flowPoints.map(point => ({
    x: point.x * zoom + viewportX,
    y: point.y * zoom + viewportY,
  }))
  const padding = 12
  const gap = 14
  const maxLeft = Math.max(padding, hostSize.width - toolbarSize.width - padding)
  const maxTop = Math.max(padding, hostSize.height - toolbarSize.height - padding)
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
  const candidates: Array<{ point: XYPosition, normal: XYPosition, progress: number }> = []

  if (screenPoints.length >= 3) {
    const start = Math.ceil(screenPoints.length * 0.12)
    const end = Math.floor(screenPoints.length * 0.88)
    const stride = Math.max(1, Math.floor((end - start) / 32))
    for (let index = start; index < end; index += stride) {
      const previous = screenPoints[index - 1]
      const next = screenPoints[index + 1]
      const tangentX = next.x - previous.x
      const tangentY = next.y - previous.y
      const tangentLength = Math.hypot(tangentX, tangentY)
      if (!tangentLength)
        continue
      const normal = { x: -tangentY / tangentLength, y: tangentX / tangentLength }
      const progress = index / (screenPoints.length - 1)
      candidates.push(
        { point: screenPoints[index], normal, progress },
        {
          point: screenPoints[index],
          normal: { x: -normal.x, y: -normal.y },
          progress,
        },
      )
    }
  }
  else {
    const point = {
      x: anchor.x * zoom + viewportX,
      y: anchor.y * zoom + viewportY,
    }
    candidates.push(
      {
        point,
        normal: { x: 0, y: -1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 1, y: 0 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 0, y: 1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: -1, y: 0 },
        progress: 0.5,
      },
    )
  }

  if (!candidates.length) {
    const point = {
      x: anchor.x * zoom + viewportX,
      y: anchor.y * zoom + viewportY,
    }
    candidates.push(
      {
        point,
        normal: { x: 0, y: -1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 1, y: 0 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 0, y: 1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: -1, y: 0 },
        progress: 0.5,
      },
    )
  }

  let best: { position: FloatingToolbarPosition, score: number } | null = null
  for (const { point, normal, progress } of candidates) {
    const projection = Math.abs(normal.x) * toolbarSize.width / 2 + Math.abs(normal.y) * toolbarSize.height / 2
    const rawCenterX = point.x + normal.x * (projection + gap)
    const rawCenterY = point.y + normal.y * (projection + gap)
    const left = clamp(rawCenterX - toolbarSize.width / 2, padding, maxLeft)
    const top = clamp(rawCenterY - toolbarSize.height / 2, padding, maxTop)
    const rect = {
      left,
      top,
      right: left + toolbarSize.width,
      bottom: top + toolbarSize.height,
    }
    const pathCrossings = screenPoints.reduce((count, pathPoint) => count + (
      pathPoint.x >= rect.left - 6
      && pathPoint.x <= rect.right + 6
      && pathPoint.y >= rect.top - 6
      && pathPoint.y <= rect.bottom + 6
        ? 1
        : 0
    ), 0)
    const nodeOverlap = nodeRects.reduce((area, nodeRect) => {
      const width = Math.max(0, Math.min(rect.right, nodeRect.right) - Math.max(rect.left, nodeRect.left))
      const height = Math.max(0, Math.min(rect.bottom, nodeRect.bottom) - Math.max(rect.top, nodeRect.top))
      return area + width * height
    }, 0)
    const clampDistance = Math.hypot(rawCenterX - (left + toolbarSize.width / 2), rawCenterY - (top + toolbarSize.height / 2))
    const centerBias = Math.abs(progress - 0.5)
    const score = pathCrossings * 100_000 + nodeOverlap * 10 + clampDistance * 100 + centerBias
    if (!best || score < best.score) {
      best = {
        position: { left: left + toolbarSize.width / 2, top: top + toolbarSize.height / 2, centered: true },
        score,
      }
    }
  }

  return best?.position ?? null
}

function FloatingSelectionToolbar({ hostRef, nodeIds, anchor, edgePath, companion, visible = true, children }: {
  hostRef: RefObject<HTMLDivElement | null>
  nodeIds?: string[]
  anchor?: XYPosition
  edgePath?: string
  companion?: ReactNode
  visible?: boolean
  children: ReactNode
}) {
  const { getNodesBounds } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const [viewportX, viewportY, zoom] = useViewportStore(state => state.transform)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 })
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 })
  const { nodesStore } = useReactFlowStoreApi<WhiteboardNode, WhiteboardEdge>()
  const [placementVersion, refreshPlacement] = useReducer((version: number) => version + 1, 0)
  const isEdgeToolbar = edgePath !== undefined
  const bounds = nodeIds?.length
    ? getNodesBounds(nodeIds)
    : null
  const pathSamples = useMemo(() => edgePath
    ? getEdgeToolbarPathSamples(edgePath, zoom)
    : [], [edgePath, zoom])

  useLayoutEffect(() => {
    const element = toolbarRef.current
    const host = hostRef.current
    if (!element || !host)
      return
    const updateSize = () => {
      const nextSize = { width: element.offsetWidth, height: element.offsetHeight }
      const rect = host.getBoundingClientRect()
      setToolbarSize(current => current.width === nextSize.width && current.height === nextSize.height
        ? current
        : nextSize)
      setHostSize(current => current.width === rect.width && current.height === rect.height
        ? current
        : { width: rect.width, height: rect.height })
    }
    updateSize()
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          updateSize()
        })
      }
    })
    observer.observe(element)
    observer.observe(host)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [hostRef])

  useEffect(() => {
    if (!isEdgeToolbar)
      return
    let frame = 0
    const unsubscribe = nodesStore.subscribe(() => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          refreshPlacement()
        })
      }
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [nodesStore, isEdgeToolbar])

  const host = hostRef.current
  const topPoint = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y }
    : anchor
  const bottomPoint = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height }
    : anchor
  const edgeNodeRects = useMemo(() => {
    if (!isEdgeToolbar)
      return []
    return Array.from(nodesStore.getState().nodeLookup.values()).filter(node => !node.hidden).map((node) => {
      const { x, y } = node.internals.positionAbsolute
      const left = x * zoom + viewportX
      const top = y * zoom + viewportY
      return {
        left,
        top,
        right: left + (node.measured.width ?? node.width ?? 0) * zoom,
        bottom: top + (node.measured.height ?? node.height ?? 0) * zoom,
      }
    })
    // eslint-disable-next-line react/exhaustive-deps -- 节点表原地更新，由订阅版本触发重算。
  }, [
    isEdgeToolbar,
    nodesStore,
    placementVersion,
    viewportX,
    viewportY,
    zoom,
  ])
  const edgePosition = anchor && edgePath
    ? getEdgeToolbarPosition({
        anchor,
        pathSamples,
        toolbarSize,
        hostSize,
        viewportX,
        viewportY,
        zoom,
        nodeRects: edgeNodeRects,
      })
    : null
  const position: FloatingToolbarPosition | null = isEdgeToolbar
    ? edgePosition
    : host && topPoint && bottomPoint
      ? (() => {
          const centerX = topPoint.x * zoom + viewportX
          const topY = topPoint.y * zoom + viewportY
          const bottomY = bottomPoint.y * zoom + viewportY
          const minCenterX = Math.min(hostSize.width / 2, toolbarSize.width / 2 + 12)
          const maxCenterX = Math.max(minCenterX, hostSize.width - toolbarSize.width / 2 - 12)
          const left = Math.min(maxCenterX, Math.max(minCenterX, centerX))
          const above = topY - toolbarSize.height - 12
          const maxTop = Math.max(12, hostSize.height - toolbarSize.height - 12)
          const top = above >= 12
            ? above
            : Math.min(maxTop, Math.max(12, bottomY + 12))
          return { left, top, centered: false }
        })()
      : null

  if (!host)
    return null
  return createPortal(
    <div
      ref={toolbarRef}
      className="nopan absolute z-20"
      aria-hidden={!visible || !position}
      style={position && visible
        ? {
            left: position.left,
            top: position.top,
            maxWidth: `${Math.max(0, hostSize.width - 24)}px`,
            pointerEvents: 'all',
            transform: position.centered
              ? 'translate(-50%, -50%)'
              : 'translateX(-50%)',
          }
        : { visibility: 'hidden', pointerEvents: 'none' }}
    >
      {children && (
        <div className="flex items-center gap-1 overflow-x-auto rounded-xl border border-hairline bg-panel/95 p-1 whitespace-nowrap shadow-pb-float" style={{ maxWidth: `${Math.max(0, hostSize.width - 24)}px` }}>
          {children}
        </div>
      )}
      {companion && (
        <div className="mt-1 flex max-w-full justify-center">
          {companion}
        </div>
      )}
    </div>,
    host,
  )
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function isCanvasSide(value: unknown): value is CanvasSide {
  return typeof value === 'string' && SIDE_NAMES.includes(value as CanvasSide)
}

function isBorderStyle(value: unknown): value is BorderStyle {
  return value === 'none' || value === 'solid' || value === 'dashed'
}

function isCanvasBackgroundStyle(value: unknown): value is CanvasBackgroundStyle {
  return value === 'dots' || value === 'grid' || value === 'none'
}

function isCanvasLineType(value: unknown): value is CanvasLineType {
  return value === 'curve' || value === 'straight' || value === 'orthogonal'
}

function getNodeSize(node: WhiteboardNode) {
  return {
    width: Number(node.style?.width ?? node.width ?? node.measured?.width ?? (node.type === 'group'
      ? DEFAULT_GROUP_SIZE.width
      : DEFAULT_TEXT_SIZE.width)),
    height: Number(node.style?.height ?? node.height ?? node.measured?.height ?? (node.type === 'group'
      ? DEFAULT_GROUP_SIZE.height
      : DEFAULT_TEXT_SIZE.height)),
  }
}

async function readImageSize(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height)
      throw new Error('图片尺寸无效')
    const scale = Math.min(1, 480 / width, 360 / height)
    return { width: width * scale, height: height * scale }
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

function parseCanvasDocument(content: string, documentName = ''): CanvasSnapshot {
  const parsed: unknown = JSON.parse(content)
  const document = asRecord(parsed)
  if (!document || !Array.isArray(document.nodes) || !Array.isArray(document.edges))
    throw new TypeError('JSON Canvas 文档格式无效')

  const rawNodes = document.nodes.map((value) => {
    const node = asRecord(value)
    if (!node || typeof node.id !== 'string' || !['text', 'file', 'group'].includes(String(node.type)))
      throw new TypeError('JSON Canvas 包含不支持的节点类型')
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y))
      throw new TypeError('JSON Canvas 节点位置无效')
    if (node.borderStyle !== undefined && !isBorderStyle(node.borderStyle))
      throw new TypeError('JSON Canvas 节点边框样式无效')
    const width = node.width === undefined
      ? (node.type === 'group'
          ? DEFAULT_GROUP_SIZE.width
          : DEFAULT_TEXT_SIZE.width)
      : Number(node.width)
    const height = node.height === undefined
      ? (node.type === 'group'
          ? DEFAULT_GROUP_SIZE.height
          : DEFAULT_TEXT_SIZE.height)
      : Number(node.height)
    if (!Number.isFinite(width) || !Number.isFinite(height) || (node.type === 'file'
      ? width <= 0 || height <= 0
      : width < 80 || height < 64)) {
      throw new TypeError('JSON Canvas 节点尺寸无效')
    }
    if (node.type === 'text' && typeof node.text !== 'string')
      throw new TypeError('JSON Canvas 文本卡片内容无效')
    if (node.type === 'group' && node.label !== undefined && typeof node.label !== 'string')
      throw new TypeError('JSON Canvas 分组名称无效')
    return {
      node,
      id: node.id,
      type: node.type as 'text' | 'file' | 'group',
      x: Number(node.x),
      y: Number(node.y),
      width,
      height,
    }
  })
  if (new Set(rawNodes.map(item => item.id)).size !== rawNodes.length)
    throw new TypeError('JSON Canvas 节点 ID 重复')

  const rawGroups = rawNodes.filter(item => item.type === 'group')
  const nodes = rawNodes.map((item): WhiteboardNode => {
    const color = typeof item.node.color === 'string'
      ? item.node.color
      : undefined
    const file = item.type === 'file' && typeof item.node.file === 'string'
      ? pastedImageFileNameFromPath(item.node.file, documentName)
      : null
    if (item.type === 'file' && !file)
      throw new TypeError('JSON Canvas 图片路径无效')
    const data: WhiteboardNodeData = {
      ...(file
        ? { file }
        : {}),
      text: typeof item.node.text === 'string'
        ? item.node.text
        : '',
      label: typeof item.node.label === 'string'
        ? item.node.label
        : '',
      ...(color
        ? { color }
        : {}),
      ...(isBorderStyle(item.node.borderStyle)
        ? { borderStyle: item.node.borderStyle }
        : {}),
    }
    if (item.type === 'group') {
      return {
        id: item.id,
        type: 'group',
        position: { x: item.x, y: item.y },
        width: item.width,
        height: item.height,
        style: { width: item.width, height: item.height },
        data,
        zIndex: -1,
      }
    }
    const centerX = item.x + item.width / 2
    const centerY = item.y + item.height / 2
    const parent = rawGroups
      .filter(group =>
        centerX >= group.x
        && centerX <= group.x + group.width
        && centerY >= group.y
        && centerY <= group.y + group.height,
      )
      .sort((left, right) => left.width * left.height - right.width * right.height)[0]
    return {
      id: item.id,
      type: item.type,
      position: parent
        ? { x: item.x - parent.x, y: item.y - parent.y }
        : { x: item.x, y: item.y },
      ...(parent
        ? { parentId: parent.id }
        : {}),
      width: item.width,
      height: item.height,
      style: { width: item.width, height: item.height },
      data,
    }
  })

  const nodeIds = new Set(nodes.map(node => node.id))
  const edges = document.edges.map((value): WhiteboardEdge => {
    const edge = asRecord(value)
    if (
      !edge
      || typeof edge.id !== 'string'
      || typeof edge.fromNode !== 'string'
      || typeof edge.toNode !== 'string'
      || !nodeIds.has(edge.fromNode)
      || !nodeIds.has(edge.toNode)
      || edge.fromNode === edge.toNode
      || (edge.fromSide !== undefined && !isCanvasSide(edge.fromSide))
      || (edge.toSide !== undefined && !isCanvasSide(edge.toSide))
      || (edge.label !== undefined && typeof edge.label !== 'string')
      || (edge.lineType !== undefined && !isCanvasLineType(edge.lineType))
    ) {
      throw new TypeError('JSON Canvas 连线数据无效')
    }
    const color = typeof edge.color === 'string'
      ? edge.color
      : undefined
    const hasArrow = edge.toEnd === 'arrow'
    return {
      id: edge.id,
      source: edge.fromNode,
      target: edge.toNode,
      ...(isCanvasSide(edge.fromSide)
        ? { sourceHandle: edge.fromSide }
        : {}),
      ...(isCanvasSide(edge.toSide)
        ? { targetHandle: edge.toSide }
        : {}),
      ...(typeof edge.label === 'string'
        ? { label: edge.label }
        : {}),
      ...(edge.fromEnd === 'arrow'
        ? {
            markerStart: { type: MarkerType.ArrowClosed },
          }
        : {}),
      ...(hasArrow
        ? {
            markerEnd: { type: MarkerType.ArrowClosed },
          }
        : {}),
      data: {
        ...(color
          ? { color }
          : {}),
        lineType: isCanvasLineType(edge.lineType)
          ? edge.lineType
          : 'curve',
      },
      type: 'default',
    }
  })
  if (new Set(edges.map(edge => edge.id)).size !== edges.length)
    throw new TypeError('JSON Canvas 连线 ID 重复')
  return {
    nodes: orderParentsBeforeChildren(nodes),
    edges,
  }
}

function orderParentsBeforeChildren(nodes: WhiteboardNode[]): WhiteboardNode[] {
  const ordered: WhiteboardNode[] = []
  const pending = [...nodes]
  while (pending.length) {
    const index = pending.findIndex(node => !node.parentId || ordered.some(parent => parent.id === node.parentId))
    if (index < 0)
      throw new TypeError('JSON Canvas 分组嵌套无效')
    ordered.push(pending.splice(index, 1)[0])
  }
  return ordered
}

function getAbsolutePosition(node: WhiteboardNode, nodesById: Map<string, WhiteboardNode>, seen = new Set<string>()): { x: number, y: number } {
  if (!node.parentId || seen.has(node.id))
    return node.position
  seen.add(node.id)
  const parent = nodesById.get(node.parentId)
  if (!parent)
    return node.position
  const parentPosition = getAbsolutePosition(parent, nodesById, seen)
  return { x: parentPosition.x + node.position.x, y: parentPosition.y + node.position.y }
}

function positionClipboardSnapshot(snapshot: CanvasSnapshot, center: XYPosition): CanvasSnapshot {
  const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const bounds = snapshot.nodes.map((node) => {
    const position = getAbsolutePosition(node, nodesById)
    const size = getNodeSize(node)
    return {
      left: position.x,
      top: position.y,
      right: position.x + size.width,
      bottom: position.y + size.height,
    }
  })
  if (!bounds.length)
    return snapshot

  const sourceCenter = {
    x: (Math.min(...bounds.map(bound => bound.left)) + Math.max(...bounds.map(bound => bound.right))) / 2,
    y: (Math.min(...bounds.map(bound => bound.top)) + Math.max(...bounds.map(bound => bound.bottom))) / 2,
  }
  const offset = { x: center.x - sourceCenter.x, y: center.y - sourceCenter.y }
  const ids = new Map(snapshot.nodes.map(node => [
    node.id,
    crypto.randomUUID(),
  ]))
  const mapId = (id: string) => {
    const next = ids.get(id)
    if (!next)
      throw new TypeError('白板剪贴板节点 ID 无效')
    return next
  }
  return {
    nodes: snapshot.nodes.map((node) => {
      const parentId = node.parentId
        ? mapId(node.parentId)
        : undefined
      return {
        ...node,
        id: mapId(node.id),
        parentId,
        position: node.parentId
          ? node.position
          : { x: node.position.x + offset.x, y: node.position.y + offset.y },
        selected: true,
      }
    }),
    edges: snapshot.edges.map(edge => ({
      ...edge,
      id: crypto.randomUUID(),
      source: mapId(edge.source),
      target: mapId(edge.target),
      selected: false,
    })),
  }
}

interface HorizontalCardAlignmentSelection {
  cards: WhiteboardNode[]
  left: number
  right: number
}

function getHorizontalCardAlignmentSelection(nodes: WhiteboardNode[], selectedNodes: WhiteboardNode[]): HorizontalCardAlignmentSelection | null {
  const selectedCards = selectedNodes.filter(node => node.type !== 'group')
  const group = selectedNodes.length === 1 && selectedNodes[0].type === 'group'
    ? selectedNodes[0]
    : null
  const cards = selectedCards.length >= 2
    ? selectedCards
    : group
      ? nodes.filter(node => node.type !== 'group' && node.parentId === group.id)
      : []
  if (cards.length < 2)
    return null

  const byId = new Map(nodes.map(node => [node.id, node]))
  if (group) {
    const groupPosition = getAbsolutePosition(group, byId)
    const groupSize = getNodeSize(group)
    const left = groupPosition.x + GROUP_HORIZONTAL_INSET
    return {
      cards,
      left,
      right: Math.max(left, groupPosition.x + groupSize.width - GROUP_HORIZONTAL_INSET),
    }
  }

  const bounds = cards.map((card) => {
    const position = getAbsolutePosition(card, byId)
    return {
      left: position.x,
      right: position.x + getNodeSize(card).width,
    }
  })
  return {
    cards,
    left: Math.min(...bounds.map(bound => bound.left)),
    right: Math.max(...bounds.map(bound => bound.right)),
  }
}

function indexAlignmentTargets(bounds: AlignmentBounds[]): AlignmentTargets {
  const indexAxis = (axis: AlignmentAxis, crossAxis: AlignmentAxis) => ALIGNMENT_ANCHORS.map(anchor => bounds.map(({ origin, size }) => ({
    coordinate: origin[axis] + size[axis] * anchor,
    from: origin[crossAxis],
    to: origin[crossAxis] + size[crossAxis],
    anchor,
  })).sort((a, b) => a.coordinate - b.coordinate))

  return {
    x: indexAxis('x', 'y'),
    y: indexAxis('y', 'x'),
  }
}

function firstAnchorAtOrAfter<T extends { coordinate: number }>(targets: T[], coordinate: number): number {
  let low = 0
  let high = targets.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (targets[mid].coordinate < coordinate)
      low = mid + 1
    else
      high = mid
  }
  return low
}

function getCardAlignment({ size, targets }: AlignmentDrag, origin: XYPosition, zoom: number): CardAlignment {
  const tolerance = CARD_SNAP_DISTANCE / zoom
  const maxGap = CARD_SNAP_NEIGHBOR_DISTANCE / zoom
  const alignment: CardAlignment = {
    position: { ...origin },
  }

  for (const axis of ALIGNMENT_AXES) {
    const crossAxis = axis === 'x'
      ? 'y'
      : 'x'
    const from = origin[crossAxis]
    const to = from + size[crossAxis]
    let bestDistance = Infinity
    let bestGap = Infinity

    for (const [index, anchor] of ALIGNMENT_ANCHORS.entries()) {
      const offset = size[axis] * anchor
      const coordinate = origin[axis] + offset
      const candidates = targets[axis][index]
      for (let i = firstAnchorAtOrAfter(candidates, coordinate - tolerance); i < candidates.length; i += 1) {
        const candidate = candidates[i]
        if (candidate.coordinate > coordinate + tolerance)
          break
        const distance = Math.abs(candidate.coordinate - coordinate)
        const gap = Math.max(candidate.from - to, from - candidate.to, 0)
        if (gap > maxGap || distance > bestDistance || (distance === bestDistance && gap >= bestGap))
          continue
        bestDistance = distance
        bestGap = gap
        alignment.position[axis] = candidate.coordinate - offset
        alignment[axis] = {
          coordinate: candidate.coordinate,
          from: Math.min(from, candidate.from),
          to: Math.max(to, candidate.to),
          anchor,
        }
      }
    }
  }
  return alignment
}

function getResizeHandleSides(event: ResizeDragEvent): ResizeHandleSides {
  const target = event.sourceEvent.target
  const control = target instanceof Element
    ? target.closest('.react-flow__resize-control')
    : null
  const classes = control?.classList
  return {
    x: classes?.contains('left')
      ? 'left'
      : classes?.contains('right')
        ? 'right'
        : null,
    y: classes?.contains('top')
      ? 'top'
      : classes?.contains('bottom')
        ? 'bottom'
        : null,
  }
}

function indexResizeTargets(nodes: WhiteboardNode[], nodeId: string): ResizeAlignmentTargets {
  const targets: ResizeAlignmentTargets = {
    xEdges: [],
    yEdges: [],
    widths: [],
    heights: [],
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  for (const node of nodes) {
    if (node.id === nodeId || node.type === 'group')
      continue
    const origin = getAbsolutePosition(node, byId)
    const size = getNodeSize(node)
    const right = origin.x + size.width
    const bottom = origin.y + size.height
    targets.xEdges.push(
      { coordinate: origin.x, from: origin.y, to: bottom },
      { coordinate: right, from: origin.y, to: bottom },
    )
    targets.yEdges.push(
      { coordinate: origin.y, from: origin.x, to: right },
      { coordinate: bottom, from: origin.x, to: right },
    )
    targets.widths.push({ coordinate: size.width, from: origin.y, to: bottom })
    targets.heights.push({ coordinate: size.height, from: origin.x, to: right })
  }
  const collections: ResizeAlignmentTarget[][] = [
    targets.xEdges,
    targets.yEdges,
    targets.widths,
    targets.heights,
  ]
  for (const entries of collections)
    entries.sort((left, right) => left.coordinate - right.coordinate)
  return targets
}

interface ResizeAxisSnap {
  start: number
  size: number
  kind: 'edge' | 'size'
  gap: number
  guide?: AlignmentGuide
}

function getResizeAxisSnap(
  axis: AlignmentAxis,
  side: 'start' | 'end',
  start: number,
  size: number,
  crossStart: number,
  crossSize: number,
  targets: ResizeAlignmentTargets,
  tolerance: number,
  maxGap: number,
  minSize: number,
): ResizeAxisSnap | null {
  const isX = axis === 'x'
  const edges = isX
    ? targets.xEdges
    : targets.yEdges
  const sizes = isX
    ? targets.widths
    : targets.heights
  const active = side === 'start'
    ? start
    : start + size
  const fixed = side === 'start'
    ? start + size
    : start
  const crossEnd = crossStart + crossSize
  let best: ResizeAxisSnap | null = null
  let bestDistance = Infinity

  const consider = (target: ResizeAlignmentTarget, kind: 'edge' | 'size') => {
    const gap = Math.max(target.from - crossEnd, crossStart - target.to, 0)
    if (gap > maxGap)
      return
    const nextSize = kind === 'size'
      ? target.coordinate
      : side === 'start'
        ? fixed - target.coordinate
        : target.coordinate - fixed
    if (nextSize < minSize)
      return
    const nextActive = side === 'start'
      ? fixed - nextSize
      : fixed + nextSize
    const distance = Math.abs(nextActive - active)
    if (distance > tolerance)
      return
    const hasPriority = distance < bestDistance
      || (distance === bestDistance && kind === 'edge' && best?.kind === 'size')
      || (distance === bestDistance && kind === best?.kind && gap < (best?.gap ?? Infinity))
    if (!hasPriority)
      return
    bestDistance = distance
    best = {
      start: side === 'start'
        ? nextActive
        : fixed,
      size: nextSize,
      kind,
      gap,
      ...(kind === 'edge'
        ? {
            guide: {
              coordinate: target.coordinate,
              from: Math.min(crossStart, target.from),
              to: Math.max(crossEnd, target.to),
              anchor: side === 'start'
                ? 0
                : 1,
            },
          }
        : {}),
    }
  }

  const edgeLow = active - tolerance
  const edgeHigh = active + tolerance
  for (let index = firstAnchorAtOrAfter(edges, edgeLow); index < edges.length; index += 1) {
    const target = edges[index]
    if (target.coordinate > edgeHigh)
      break
    consider(target, 'edge')
  }
  const sizeLow = size - tolerance
  const sizeHigh = size + tolerance
  for (let index = firstAnchorAtOrAfter(sizes, sizeLow); index < sizes.length; index += 1) {
    const target = sizes[index]
    if (target.coordinate > sizeHigh)
      break
    consider(target, 'size')
  }
  return best
}

function getResizeAlignment(session: ResizeSession, params: ResizeParamsWithDirection, zoom: number) {
  const tolerance = CARD_SNAP_DISTANCE / zoom
  const maxGap = CARD_SNAP_NEIGHBOR_DISTANCE / zoom
  const left = session.parentOrigin.x + params.x
  const top = session.parentOrigin.y + params.y
  let nextLeft = left
  let nextTop = top
  let nextWidth = params.width
  let nextHeight = params.height
  let xSnap: ResizeAxisSnap | null = null
  let ySnap: ResizeAxisSnap | null = null

  if (session.handle.x) {
    xSnap = getResizeAxisSnap(
      'x',
      session.handle.x === 'left'
        ? 'start'
        : 'end',
      left,
      params.width,
      top,
      params.height,
      session.targets,
      tolerance,
      maxGap,
      MIN_TEXT_WIDTH,
    )
    if (xSnap) {
      nextLeft = xSnap.start
      nextWidth = xSnap.size
    }
  }
  if (session.handle.y) {
    ySnap = getResizeAxisSnap(
      'y',
      session.handle.y === 'top'
        ? 'start'
        : 'end',
      top,
      params.height,
      left,
      params.width,
      session.targets,
      tolerance,
      maxGap,
      MIN_TEXT_HEIGHT,
    )
    if (ySnap) {
      nextTop = ySnap.start
      nextHeight = ySnap.size
    }
  }

  const dimensions: ResizeDimensionGuide[] = []
  if (xSnap?.kind === 'size') {
    dimensions.push({
      axis: 'x',
      coordinate: nextTop - 16 / zoom,
      from: nextLeft,
      to: nextLeft + nextWidth,
      value: nextWidth,
    })
  }
  if (ySnap?.kind === 'size') {
    dimensions.push({
      axis: 'y',
      coordinate: nextLeft - 16 / zoom,
      from: nextTop,
      to: nextTop + nextHeight,
      value: nextHeight,
    })
  }

  return {
    x: nextLeft - session.parentOrigin.x,
    y: nextTop - session.parentOrigin.y,
    width: nextWidth,
    height: nextHeight,
    snapped: !!xSnap || !!ySnap,
    alignment: {
      position: { x: nextLeft, y: nextTop },
      ...(xSnap?.guide
        ? { x: xSnap.guide }
        : {}),
      ...(ySnap?.guide
        ? { y: ySnap.guide }
        : {}),
    } satisfies CardAlignment,
    dimensions,
  }
}

function withCardAlignment(position: XYPosition, alignment: CardAlignment | null): XYPosition {
  if (!alignment)
    return position
  return {
    x: alignment.x ? alignment.position.x : position.x,
    y: alignment.y ? alignment.position.y : position.y,
  }
}

function getDragPoint(event: MouseEvent | TouchEvent): XYPosition | undefined {
  const point = 'changedTouches' in event
    ? event.changedTouches[0] ?? event.touches[0]
    : event
  if (point)
    return { x: point.clientX, y: point.clientY }
}

function serializeCanvasDocument(nodes: WhiteboardNode[], edges: WhiteboardEdge[], documentName: string, positionNodes = nodes): string {
  const byId = new Map(positionNodes.map(node => [node.id, node]))
  const canvasNodes = nodes.map((node) => {
    const position = getAbsolutePosition(node, byId)
    const { width, height } = getNodeSize(node)
    const color = node.data.color
    const borderStyle = node.data.borderStyle
    return node.type === 'group'
      ? {
          id: node.id,
          type: 'group',
          x: position.x,
          y: position.y,
          width,
          height,
          label: node.data.label,
          ...(color
            ? { color }
            : {}),
          ...(borderStyle
            ? { borderStyle }
            : {}),
        }
      : {
          id: node.id,
          type: node.type,
          x: position.x,
          y: position.y,
          width,
          height,
          ...(node.type === 'file'
            ? {
                file: relativePastedImagePath(documentName, node.data.file!),
              }
            : { text: node.data.text }),
          ...(color
            ? { color }
            : {}),
          ...(borderStyle
            ? { borderStyle }
            : {}),
        }
  })
  const canvasEdges = edges.map((edge) => {
    const color = edge.data?.color
    const lineType = edge.data?.lineType
    const targetMarker = edge.markerEnd as { type?: string } | undefined
    const sourceMarker = edge.markerStart as { type?: string } | undefined
    return {
      id: edge.id,
      fromNode: edge.source,
      toNode: edge.target,
      ...(isCanvasSide(edge.sourceHandle)
        ? { fromSide: edge.sourceHandle }
        : {}),
      ...(isCanvasSide(edge.targetHandle)
        ? { toSide: edge.targetHandle }
        : {}),
      ...(targetMarker?.type
        ? { toEnd: 'arrow' }
        : {}),
      ...(sourceMarker?.type
        ? { fromEnd: 'arrow' }
        : {}),
      ...(typeof edge.label === 'string' && edge.label
        ? { label: edge.label }
        : {}),
      ...(color
        ? { color }
        : {}),
      ...(lineType && lineType !== 'curve'
        ? { lineType }
        : {}),
    }
  })
  const document: CanvasDocument = { nodes: canvasNodes, edges: canvasEdges }
  return `${JSON.stringify(document, null, 2)}\n`
}

function collectClipboardNodes(nodes: WhiteboardNode[]): WhiteboardNode[] {
  const childrenByParent = new Map<string, WhiteboardNode[]>()
  for (const node of nodes) {
    if (!node.parentId)
      continue
    const children = childrenByParent.get(node.parentId) ?? []
    children.push(node)
    childrenByParent.set(node.parentId, children)
  }

  const includedIds = new Set(nodes.filter(node => node.selected).map(node => node.id))
  const groups = nodes.filter(node => node.selected && node.type === 'group').map(node => node.id)
  const visitedGroups = new Set<string>()
  while (groups.length) {
    const groupId = groups.pop()
    if (groupId === undefined)
      continue
    if (visitedGroups.has(groupId))
      continue
    visitedGroups.add(groupId)
    for (const child of childrenByParent.get(groupId) ?? []) {
      includedIds.add(child.id)
      if (child.type === 'group')
        groups.push(child.id)
    }
  }
  return nodes.filter(node => includedIds.has(node.id))
}

function getClipboardPlainText(nodes: WhiteboardNode[]): string {
  return nodes.map(node => node.type === 'group'
    ? node.data.label
    : node.data.file ?? node.data.text).filter(Boolean).join('\n\n')
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function createClipboardHtml(nodes: WhiteboardNode[], edges: WhiteboardEdge[], positionNodes: WhiteboardNode[]): string {
  const ids = new Set(nodes.map(node => node.id))
  const payload: WhiteboardClipboardPayload = {
    version: 1,
    // 剪贴板使用论文根目录，允许同一论文下不同层级的白板共享图片。
    document: JSON.parse(serializeCanvasDocument(nodes, edges, '', positionNodes)) as CanvasDocument,
    parents: nodes.flatMap((node) => {
      if (!node.parentId || !ids.has(node.parentId))
        return []
      return [
        {
          id: node.id,
          parentId: node.parentId,
        },
      ]
    }),
  }
  const encoded = encodeURIComponent(JSON.stringify(payload))
  const plainText = escapeHtmlText(getClipboardPlainText(nodes)).replace(/\r?\n/g, '<br>')
  return `<div ${WHITEBOARD_CLIPBOARD_ATTRIBUTE}="${encoded}">${plainText}</div>`
}

function parseClipboardHtml(html: string): CanvasSnapshot | null {
  if (!html.includes(WHITEBOARD_CLIPBOARD_ATTRIBUTE))
    return null
  const document = new DOMParser().parseFromString(html, 'text/html')
  const encoded = document.querySelector(`[${WHITEBOARD_CLIPBOARD_ATTRIBUTE}]`)?.getAttribute(WHITEBOARD_CLIPBOARD_ATTRIBUTE)
  if (!encoded || encoded.length > WHITEBOARD_CLIPBOARD_MAX_LENGTH)
    return null
  const payload = asRecord(JSON.parse(decodeURIComponent(encoded)))
  const canvasDocument = asRecord(payload?.document)
  if (!payload || payload.version !== 1 || !canvasDocument || !Array.isArray(payload.parents))
    throw new TypeError('白板剪贴板格式无效')
  const serializedDocument = JSON.stringify(canvasDocument)
  if (!serializedDocument)
    throw new TypeError('白板剪贴板文档无效')
  const snapshot = parseCanvasDocument(serializedDocument)
  if (!snapshot.nodes.length)
    return null

  const parents = new Map<string, string>()
  const nodeIds = new Set(snapshot.nodes.map(node => node.id))
  for (const value of payload.parents) {
    const parent = asRecord(value)
    if (
      !parent
      || typeof parent.id !== 'string'
      || typeof parent.parentId !== 'string'
      || !nodeIds.has(parent.id)
      || !nodeIds.has(parent.parentId)
      || parent.id === parent.parentId
      || parents.has(parent.id)
    ) {
      throw new TypeError('白板剪贴板分组关系无效')
    }
    parents.set(parent.id, parent.parentId)
  }
  const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const positionsById = new Map<string, XYPosition>()
  for (const value of canvasDocument.nodes as unknown[]) {
    const node = asRecord(value)
    if (!node || typeof node.id !== 'string' || !Number.isFinite(node.x) || !Number.isFinite(node.y))
      continue
    positionsById.set(node.id, {
      x: Number(node.x),
      y: Number(node.y),
    })
  }
  const nodes = snapshot.nodes.map((node) => {
    const position = positionsById.get(node.id)
    if (!position)
      throw new TypeError('白板剪贴板节点位置无效')
    const parentId = parents.get(node.id)
    if (!parentId)
      return { ...node, parentId: undefined, position }
    const parent = nodesById.get(parentId)
    const parentPosition = positionsById.get(parentId)
    if (parent?.type !== 'group' || !parentPosition)
      throw new TypeError('白板剪贴板分组关系无效')
    return {
      ...node,
      parentId,
      position: { x: position.x - parentPosition.x, y: position.y - parentPosition.y },
    }
  })
  return {
    nodes: orderParentsBeforeChildren(nodes),
    edges: snapshot.edges,
  }
}

function getStoredViewport(key: string): Viewport | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    const viewport = asRecord(value)
    if (
      viewport
      && Number.isFinite(viewport.x)
      && Number.isFinite(viewport.y)
      && Number.isFinite(viewport.zoom)
      && Number(viewport.zoom) >= MIN_ZOOM
      && Number(viewport.zoom) <= MAX_ZOOM
    ) {
      return {
        x: Number(viewport.x),
        y: Number(viewport.y),
        zoom: Number(viewport.zoom),
      }
    }
  }
  catch (error) {
    logger().warn('[canvas] 无法恢复画布视口', error)
  }
  return null
}

function readBooleanPreference(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key)
    return value === null
      ? fallback
      : value === 'true'
  }
  catch (error) {
    logger().warn('[canvas] 无法读取白板吸附设置', error)
    return fallback
  }
}

function writeBooleanPreference(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value))
  }
  catch (error) {
    logger().warn('[canvas] 无法保存白板吸附设置', error)
  }
}

function readEnumPreference<T extends string>(key: string, values: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return values.includes(value as T)
      ? value as T
      : fallback
  }
  catch (error) {
    logger().warn('[canvas] 无法读取白板显示设置', error)
    return fallback
  }
}

function writeEnumPreference<T extends string>(key: string, value: T): void {
  try {
    localStorage.setItem(key, value)
  }
  catch (error) {
    logger().warn('[canvas] 无法保存白板显示设置', error)
  }
}

function colorValue(color?: string): string | undefined {
  if (!color)
    return undefined
  const paletteColor = WHITEBOARD_COLORS.find(item => item.id === color)
  if (paletteColor)
    return paletteColor.value
  return /^#[\da-f]{3,8}$/i.test(color)
    ? color
    : undefined
}

function getNearestCardSide(rect: DOMRect, x: number, y: number) {
  const distances = {
    left: x - rect.left,
    right: rect.right - x,
    top: y - rect.top,
    bottom: rect.bottom - y,
  }
  const side = SIDE_NAMES.reduce((closest, side) => distances[side] < distances[closest]
    ? side
    : closest)
  return { side, distance: distances[side] }
}

function getCardAtPointer(target: Element, x: number, y: number): HTMLElement | null {
  const flow = target.closest('.react-flow')
  if (!flow)
    return null
  return target.ownerDocument.elementsFromPoint(x, y)
    .map(element => element.closest<HTMLElement>('.pb-whiteboard-card'))
    .find(card => card?.closest('.react-flow') === flow) ?? null
}

function getCardHandlePoint(card: HTMLElement, side: CanvasSide): XYPosition {
  const rect = card.getBoundingClientRect()
  if (side === 'left')
    return { x: rect.left, y: rect.top + rect.height / 2 }
  if (side === 'right')
    return { x: rect.right, y: rect.top + rect.height / 2 }
  if (side === 'top')
    return { x: rect.left + rect.width / 2, y: rect.top }
  return { x: rect.left + rect.width / 2, y: rect.bottom }
}

function getHandlePosition(side: CanvasSide): Position {
  if (side === 'left')
    return Position.Left
  if (side === 'right')
    return Position.Right
  if (side === 'top')
    return Position.Top
  return Position.Bottom
}

function WhiteboardCardSummary() {
  return (
    <div className="pointer-events-none flex h-full flex-col justify-center gap-[0.7rem] p-4 [&>span]:h-[0.45rem] [&>span]:rounded-full [&>span]:bg-[color-mix(in_srgb,var(--color-muted)_16%,transparent)]" aria-hidden="true">
      <span className="w-2/5" />
      <span className="w-3/4" />
      <span className="w-1/2" />
    </div>
  )
}

function CardControls({ id, selected, hoveredSide, image = false }: { id: string, selected: boolean, hoveredSide: CanvasSide | null, image?: boolean }) {
  const actions = use(WhiteboardActionsContext)!
  return (
    <>
      <NodeResizer
        isVisible={selected}
        keepAspectRatio={image}
        minWidth={image ? 1 : MIN_TEXT_WIDTH}
        minHeight={image ? 1 : MIN_TEXT_HEIGHT}
        color="var(--color-accent)"
        handleClassName="pb-whiteboard-resize-handle"
        lineClassName="pb-whiteboard-resize-line"
        onResizeStart={(event, params) => actions.resizeStart(id, event, params)}
        onResize={(event, params) => actions.resize(id, event, params)}
        onResizeEnd={() => actions.resizeEnd(id)}
      />
      {SIDE_NAMES.map(side => (
        <Handle
          key={side}
          id={side}
          type="source"
          position={getHandlePosition(side)}
          className="pb-whiteboard-handle"
          data-visible={hoveredSide === side}
          aria-label="创建或连接卡片"
        />
      ))}
    </>
  )
}

function WhiteboardImage({ id, selected, data }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const [hoveredSide, setHoveredSide] = useState<CanvasSide | null>(null)
  const [failed, setFailed] = useState(false)
  const border = data.borderStyle ?? 'none'
  return (
    <div
      className="pb-whiteboard-card relative size-full cursor-grab active:cursor-grabbing"
      style={{
        '--pb-whiteboard-card-border-width': '0px',
        'outline': selected
          ? '2px solid var(--color-accent)'
          : `1px ${border} ${colorValue(data.color) ?? 'var(--color-hairline)'}`,
      } as CSSProperties}
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const { side, distance } = getNearestCardSide(rect, event.clientX, event.clientY)
        setHoveredSide(distance <= Math.min(24, rect.width / 5, rect.height / 5)
          ? side
          : null)
      }}
      onPointerLeave={() => setHoveredSide(null)}
    >
      <CardControls id={id} selected={selected} hoveredSide={hoveredSide} image />
      {failed
        ? <div className="grid size-full place-items-center overflow-hidden bg-panel text-xs text-muted">图片无法加载</div>
        : (
            <img
              src={pastedImageUrl(actions.paperId, data.file!)}
              alt="白板图片"
              draggable={false}
              className="pointer-events-none size-full object-contain select-none"
              onError={() => {
                logger().warn('[canvas] 图片加载失败', data.file)
                setFailed(true)
              }}
            />
          )}
    </div>
  )
}

function WhiteboardCard({ id, data, selected }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const [hoveredSide, setHoveredSide] = useState<CanvasSide | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const initialFocusRef = useRef<{ clientX: number, clientY: number, scrollTop: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pointerStartRef = useRef<{ pointerId: number, x: number, y: number } | null>(null)
  const pointerMovedRef = useRef(false)
  const pointerCleanupRef = useRef<(() => void) | null>(null)
  const [inViewport, setInViewport] = useState(actions.editingId === null)
  const [hasEdited, setHasEdited] = useState(false)
  const active = actions.activeCardId === id
  const editing = actions.editingId === id
  const expanded = actions.expandedCardId === id
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const summary = useViewportStore(state => state.transform[2] <= CARD_SUMMARY_MAX_ZOOM)
  if (editing && !hasEdited)
    setHasEdited(true)
  useEffect(() => {
    if (editing)
      actions.retainCardEditors()
  }, [actions, editing])
  const tint = colorValue(data.color)
  const borderStyle = data.borderStyle ?? 'solid'
  const cardShadowClass = selected
    ? active
      ? 'shadow-[0_0_0_2px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]'
      : 'shadow-[0_0_0_1px_var(--pb-whiteboard-card-highlight-color),var(--shadow-pb-float)]'
    : active
      ? 'shadow-[0_0_0_2px_var(--color-accent),var(--shadow-pb-float)]'
      : 'shadow-pb-float'
  const tintStyle = {
    '--pb-whiteboard-card-border-width': '1px',
    '--pb-whiteboard-card-highlight-color': tint ?? 'var(--color-hairline)',
    'borderColor': borderStyle === 'none'
      ? 'transparent'
      : tint,
    'backgroundColor': tint
      ? `color-mix(in srgb, ${tint} 14%, var(--color-panel))`
      : undefined,
  } as CSSProperties
  useEffect(() => () => pointerCleanupRef.current?.(), [])
  useEffect(() => {
    const element = cardRef.current
    if (!element)
      return
    return observeCardVisibility(element, setInViewport)
  }, [])
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !active || summary || !data.text.trim())
      return

    const scrollCard = (event: WheelEvent) => {
      if (event.ctrlKey)
        return
      const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)
      const delta = horizontal
        ? event.deltaX || event.deltaY
        : event.deltaY
      let target = event.target instanceof HTMLElement
        ? event.target
        : element
      while (element.contains(target)) {
        const offset = horizontal ? target.scrollLeft : target.scrollTop
        const limit = horizontal
          ? target.scrollWidth - target.clientWidth
          : target.scrollHeight - target.clientHeight
        if ((delta < 0 && offset > 0) || (delta > 0 && offset < limit - 1)) {
          const style = getComputedStyle(target)
          const overflow = horizontal ? style.overflowX : style.overflowY
          if (overflow === 'scroll' || overflow === 'auto') {
            event.stopPropagation()
            return
          }
        }
        if (target === element || !target.parentElement)
          return
        target = target.parentElement
      }
    }

    element.addEventListener('wheel', scrollCard, { passive: true })
    return () => element.removeEventListener('wheel', scrollCard)
  }, [active, data.text, summary])
  return (
    <div
      ref={cardRef}
      className={cn(
        'pb-whiteboard-card relative box-border size-full rounded-xl border border-hairline bg-panel text-text',
        'data-[border-style=dashed]:border-dashed data-[border-style=none]:border-solid data-[border-style=solid]:border-solid',
        editing ? 'cursor-text' : 'cursor-grab active:cursor-grabbing',
        cardShadowClass,
      )}
      data-active={active}
      data-border-style={borderStyle}
      style={tintStyle}
      onPointerDown={(event) => {
        if (expanded || !event.isPrimary || event.button !== 0)
          return
        pointerCleanupRef.current?.()
        pointerStartRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        pointerMovedRef.current = false
        const trackMove = (pointerEvent: PointerEvent) => {
          const start = pointerStartRef.current
          if (start?.pointerId === pointerEvent.pointerId && Math.hypot(pointerEvent.clientX - start.x, pointerEvent.clientY - start.y) > 4)
            pointerMovedRef.current = true
        }
        const stopTracking = (pointerEvent: PointerEvent) => {
          if (pointerStartRef.current?.pointerId !== pointerEvent.pointerId)
            return
          if (pointerEvent.type === 'pointercancel')
            pointerMovedRef.current = false
          pointerStartRef.current = null
          window.removeEventListener('pointermove', trackMove, true)
          window.removeEventListener('pointerup', stopTracking, true)
          window.removeEventListener('pointercancel', stopTracking, true)
          pointerCleanupRef.current = null
        }
        pointerCleanupRef.current = () => {
          window.removeEventListener('pointermove', trackMove, true)
          window.removeEventListener('pointerup', stopTracking, true)
          window.removeEventListener('pointercancel', stopTracking, true)
          pointerStartRef.current = null
        }
        window.addEventListener('pointermove', trackMove, true)
        window.addEventListener('pointerup', stopTracking, true)
        window.addEventListener('pointercancel', stopTracking, true)
      }}
      onClick={(event) => {
        if (expanded)
          return
        const dragged = pointerMovedRef.current
        pointerMovedRef.current = false
        if (!selected || editing || dragged)
          return
        if (event.target instanceof Element && event.target.closest('a, button, input, textarea, [contenteditable="true"], .react-flow__handle, .react-flow__resize-control'))
          return
        const preview = event.currentTarget.querySelector<HTMLElement>('.pb-whiteboard-card-editor-scroll')
        initialFocusRef.current = {
          clientX: event.clientX,
          clientY: event.clientY,
          scrollTop: preview?.scrollTop ?? 0,
        }
        actions.beginEdit(id)
      }}
      onPointerMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const { side, distance } = getNearestCardSide(rect, event.clientX, event.clientY)
        const edgeThreshold = Math.min(24, Math.min(rect.width, rect.height) / 5)
        const nextSide = distance <= edgeThreshold
          ? side
          : null
        setHoveredSide((current) => {
          if (current === nextSide)
            return current
          return nextSide
        })
      }}
      onPointerLeave={() => setHoveredSide(null)}
      title={selected ? '单击编辑文本' : '单击选中卡片，再次单击编辑'}
    >
      <CardControls id={id} selected={selected} hoveredSide={hoveredSide} />
      {inViewport && summary && !editing && <WhiteboardCardSummary />}
      {(inViewport || editing || hasEdited) && (
        <div
          ref={scrollRef}
          className={cn(
            'h-full min-h-0 overflow-hidden',
            inViewport && (!summary || editing)
              ? ''
              : 'hidden',
            editing && 'nodrag nopan nowheel',
          )}
          onBlur={(event) => {
            const container = event.currentTarget
            const next = event.relatedTarget
            if (expanded || container.contains(next))
              return
            if (next instanceof Element && next.closest('[data-whiteboard-expand-card]')?.getAttribute('data-whiteboard-expand-card') === id)
              return
            queueMicrotask(() => {
              if (expandedRef.current || container.contains(document.activeElement))
                return
              initialFocusRef.current = null
              actions.endEdit(id)
            })
          }}
        >
          <MarkdownCardInput
            value={actions.getText(id, data.text)}
            paperId={actions.paperId}
            documentName={actions.fileName}
            cardId={id}
            editable={editing}
            expanded={expanded}
            overlayHost={actions.editorOverlayHost}
            onCollapse={() => actions.collapseCard(id)}
            initialFocus={initialFocusRef.current ?? undefined}
            className={`pb-whiteboard-card-editor-scroll h-full min-h-0 overflow-y-auto overscroll-contain ${editing ? 'nodrag nopan nowheel' : ''}`}
            contentClassName={`min-h-full px-4 py-3 text-sm leading-6 ${WHITEBOARD_MARKDOWN_CLASS}`}
            onChange={markdown => actions.changeText(id, markdown)}
          />
        </div>
      )}
    </div>
  )
}

function WhiteboardGroup({ id, data, selected }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const summary = useViewportStore(state => state.transform[2] <= CARD_SUMMARY_MAX_ZOOM)
  const showSummaryLabel = summary && actions.editingId !== id
  const tint = colorValue(data.color)
  const borderStyle = data.borderStyle ?? 'dashed'
  return (
    <div
      className="pb-whiteboard-group-node relative box-border size-full"
      style={{
        '--pb-whiteboard-group-delete-size': '1.75rem',
        '--pb-whiteboard-group-notch-gap': '0.5rem',
        '--pb-whiteboard-group-notch-radius': 'calc(var(--pb-whiteboard-group-delete-size) / 2 + var(--pb-whiteboard-group-notch-gap))',
        '--pb-whiteboard-group-notch-tangent': 'calc(var(--pb-whiteboard-group-notch-radius) * tan(15deg))',
        '--pb-whiteboard-group-notch-extent': 'calc(var(--pb-whiteboard-group-notch-radius) + var(--pb-whiteboard-group-notch-tangent))',
        '--pb-whiteboard-group-notch-transition-handle': 'calc(var(--pb-whiteboard-group-notch-radius) * 0.16)',
        '--pb-whiteboard-group-notch-arc-handle': 'calc(var(--pb-whiteboard-group-notch-radius) * 0.3572655899)',
        '--pb-whiteboard-group-corner-radius': '1rem',
        '--pb-whiteboard-group-corner-control-inset': 'calc(var(--pb-whiteboard-group-corner-radius) * 0.44771525)',
      } as CSSProperties}
    >
      <div
        className="pb-whiteboard-group relative box-border size-full rounded-2xl border border-[color-mix(in_srgb,var(--color-accent)_60%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-accent)_4%,transparent)] transition-[border-shape] duration-220 ease-in-out data-[border-style=dashed]:border-dashed data-[border-style=none]:border-solid data-[border-style=solid]:border-solid app-motion-reduce:transition-none"
        data-selected={selected}
        data-border-style={borderStyle}
        data-summary={summary && actions.editingId !== id}
        style={{
          borderColor: borderStyle === 'none'
            ? selected
              ? 'var(--color-accent)'
              : 'transparent'
            : tint ?? (selected
              ? 'var(--color-hairline)'
              : undefined),
          backgroundColor: tint
            ? `color-mix(in srgb, ${tint} 9%, transparent)`
            : undefined,
        }}
      >
        <div className={`absolute top-[0.7rem] left-[0.85rem] max-w-[calc(100%-1.7rem)] truncate text-xs font-semibold text-muted ${showSummaryLabel ? 'text-2xl' : ''}`} title="拖动分组以移动其中的卡片">
          {actions.editingId === id
            ? (
                <input
                  autoFocus
                  aria-label="分组名称"
                  className="nodrag nopan w-48 max-w-full bg-transparent text-xs font-semibold text-muted outline-none"
                  value={data.label}
                  onChange={event => actions.changeLabel(id, event.currentTarget.value)}
                  onBlur={() => actions.endEdit(id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === 'Escape') {
                      event.preventDefault()
                      event.currentTarget.blur()
                    }
                  }}
                />
              )
            : (
                <span onDoubleClick={(event) => {
                  event.stopPropagation()
                  actions.beginEdit(id)
                }}
                >
                  {data.label || '双击命名分组'}
                </span>
              )}
        </div>
      </div>
      <NodeResizer
        isVisible={selected}
        minWidth={240}
        minHeight={160}
        color="var(--color-accent)"
        handleClassName="pb-whiteboard-resize-handle"
        lineClassName="pb-whiteboard-resize-line"
        onResizeStart={(event, params) => actions.resizeStart(id, event, params)}
        onResize={(event, params) => actions.resize(id, event, params)}
        onResizeEnd={() => actions.resizeEnd(id)}
      />
      <button
        type="button"
        className="nodrag nopan pointer-events-none invisible absolute top-0 right-0 z-8 grid size-(--pb-whiteboard-group-delete-size) translate-x-1/2 -translate-y-1/2 scale-[0.86] cursor-pointer place-items-center rounded-full border-2 border-panel bg-[color-mix(in_srgb,var(--color-danger-text)_12%,var(--color-panel))] p-0 text-danger-text opacity-0 shadow-pb-float transition-[opacity,scale,visibility] delay-220 duration-220 ease-in-out hover:bg-danger-text hover:text-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line data-[visible=true]:pointer-events-auto data-[visible=true]:visible data-[visible=true]:scale-100 data-[visible=true]:opacity-100 data-[visible=true]:delay-0 app-motion-reduce:transition-none"
        data-visible={selected}
        aria-label="删除分组"
        aria-hidden={!selected}
        title="删除分组"
        disabled={!selected}
        tabIndex={selected
          ? 0
          : -1}
        onPointerDown={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          actions.deleteGroup(id)
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}

/**
 * @description 从连线拖起时的指针与待移动端点。
 */
interface EdgeDrag {
  pointerId: number
  start: XYPosition
  endpoint: 'source' | 'target'
}

function WhiteboardEdgeView({ id, data, label, markerStart, markerEnd, selected, source, sourceHandleId, sourceX, sourceY, sourcePosition, target, targetHandleId, targetX, targetY, targetPosition, style }: EdgeProps<WhiteboardEdge>) {
  const { reconnect } = use(WhiteboardActionsContext)!
  const selectionToolbar = use(WhiteboardSelectionToolbarContext)
  const { screenToFlowPosition } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const dragRef = useRef<EdgeDrag | null>(null)
  const targetHandleRef = useRef<HTMLElement | null>(null)
  const didDragRef = useRef(false)
  const [preview, setPreview] = useState<{
    endpoint: EdgeDrag['endpoint']
    point: XYPosition
    side?: CanvasSide
  } | null>(null)
  const clearTargetHandle = useCallback(() => {
    targetHandleRef.current?.removeAttribute('data-edge-target')
    targetHandleRef.current = null
  }, [])
  useEffect(() => clearTargetHandle, [clearTargetHandle])
  const movingSource = preview?.endpoint === 'source'
  const movingTarget = preview?.endpoint === 'target'
  const lineType = data?.lineType ?? 'curve'
  const pathParams = {
    sourceX: movingSource ? preview.point.x : sourceX,
    sourceY: movingSource ? preview.point.y : sourceY,
    sourcePosition: movingSource && preview?.side
      ? getHandlePosition(preview.side)
      : sourcePosition,
    targetX: movingTarget ? preview.point.x : targetX,
    targetY: movingTarget ? preview.point.y : targetY,
    targetPosition: movingTarget && preview?.side
      ? getHandlePosition(preview.side)
      : targetPosition,
  }
  const [path, labelX, labelY] = lineType === 'straight'
    ? getStraightPath(pathParams)
    : lineType === 'orthogonal'
      ? getSmoothStepPath({ ...pathParams, borderRadius: 0 })
      : getBezierPath(pathParams)
  return (
    <>
      <g
        className="cursor-grab data-[dragging=true]:cursor-grabbing"
        data-dragging={preview !== null}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || event.shiftKey)
            return
          const start = { x: event.clientX, y: event.clientY }
          const point = screenToFlowPosition(start, { snapToGrid: false })
          const sourceDistance = Math.hypot(point.x - sourceX, point.y - sourceY)
          const targetDistance = Math.hypot(point.x - targetX, point.y - targetY)
          dragRef.current = {
            pointerId: event.pointerId,
            start,
            endpoint: sourceDistance < targetDistance
              ? 'source'
              : 'target',
          }
          didDragRef.current = false
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          if (!drag || drag.pointerId !== event.pointerId)
            return
          if (!didDragRef.current && Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) < 4)
            return
          didDragRef.current = true
          const point = screenToFlowPosition({ x: event.clientX, y: event.clientY }, { snapToGrid: false })
          const card = getCardAtPointer(event.currentTarget, event.clientX, event.clientY)
          const nodeId = card?.closest('.react-flow__node')?.getAttribute('data-id')
          const oppositeNodeId = drag.endpoint === 'source'
            ? target
            : source
          if (!card || !nodeId || nodeId === oppositeNodeId) {
            clearTargetHandle()
            setPreview({ endpoint: drag.endpoint, point })
            return
          }
          const { side, distance } = getNearestCardSide(card.getBoundingClientRect(), event.clientX, event.clientY)
          const edgeThreshold = Math.min(24, Math.min(card.offsetWidth, card.offsetHeight) / 5)
          const handle = distance <= edgeThreshold
            ? card.querySelector<HTMLElement>(`.react-flow__handle[data-handleid="${side}"]`)
            : null
          if (handle !== targetHandleRef.current) {
            clearTargetHandle()
            handle?.setAttribute('data-edge-target', 'true')
            targetHandleRef.current = handle
          }
          if (!handle) {
            setPreview({ endpoint: drag.endpoint, point })
            return
          }
          const handlePoint = getCardHandlePoint(card, side)
          setPreview({
            endpoint: drag.endpoint,
            point: screenToFlowPosition(handlePoint, { snapToGrid: false }),
            side,
          })
        }}
        onPointerUp={(event) => {
          const drag = dragRef.current
          if (!drag || drag.pointerId !== event.pointerId)
            return
          dragRef.current = null
          clearTargetHandle()
          setPreview(null)
          if (!didDragRef.current)
            return

          const card = getCardAtPointer(event.currentTarget, event.clientX, event.clientY)
          const nodeId = card?.closest('.react-flow__node')?.getAttribute('data-id')
          if (!card || !nodeId)
            return
          const { side } = getNearestCardSide(card.getBoundingClientRect(), event.clientX, event.clientY)
          if (drag.endpoint === 'source') {
            reconnect(id, {
              source: nodeId,
              target,
              sourceHandle: side,
              targetHandle: targetHandleId ?? null,
            })
          }
          else {
            reconnect(id, {
              source,
              target: nodeId,
              sourceHandle: sourceHandleId ?? null,
              targetHandle: side,
            })
          }
        }}
        onLostPointerCapture={(event) => {
          clearTargetHandle()
          if (dragRef.current?.pointerId === event.pointerId) {
            dragRef.current = null
            setPreview(null)
          }
        }}
        onClick={(event) => {
          if (didDragRef.current)
            event.stopPropagation()
        }}
        onDoubleClick={(event) => {
          if (didDragRef.current)
            event.stopPropagation()
        }}
      >
        <BaseEdge
          path={path}
          style={{
            stroke: colorValue(data?.color) ?? 'var(--color-graph-edge-hi)',
            strokeWidth: selected ? 2.5 : 1.5,
            ...style,
          }}
          markerStart={markerStart}
          markerEnd={markerEnd}
          interactionWidth={16}
          label={data?.labelEditor ? undefined : label}
          labelX={labelX}
          labelY={labelY}
          labelStyle={{ fill: 'var(--color-text)', fontSize: 12 }}
          labelBgStyle={{ fill: 'var(--color-panel)', fillOpacity: 0.95 }}
        />
      </g>
      {selectionToolbar && ((selectionToolbar.edgeId === id && selectionToolbar.content) || data?.labelEditor) && (
        <FloatingSelectionToolbar
          hostRef={selectionToolbar.hostRef}
          anchor={{ x: labelX, y: labelY }}
          edgePath={path}
          companion={data?.labelEditor}
          visible={preview === null}
        >
          {selectionToolbar.edgeId === id
            ? selectionToolbar.content
            : null}
        </FloatingSelectionToolbar>
      )}
    </>
  )
}

function WhiteboardEdgeLabelInput({ id, label, onCommit, onCancel }: {
  id: string
  label: string
  onCommit: (id: string, label: string) => void
  onCancel: (id: string) => void
}) {
  const settledRef = useRef(false)
  const attachInputRef = useCallback((input: HTMLInputElement | null) => {
    if (!input)
      return
    return () => {
      // 连线离开视口时输入框可能直接卸载，失焦事件不一定触发。
      if (!settledRef.current) {
        const value = input.value
        queueMicrotask(() => onCommit(id, value))
      }
    }
  }, [id, onCommit])

  return (
    <input
      ref={attachInputRef}
      autoFocus
      className="nodrag nopan pointer-events-auto min-w-32 rounded-[0.4rem] border border-accent-line bg-panel px-[0.45rem] py-[0.2rem] text-center text-xs leading-5 text-text outline-none focus:border-accent"
      aria-label="连线标签"
      placeholder="连线标签"
      defaultValue={label}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onBlur={(event) => {
        if (settledRef.current)
          return
        settledRef.current = true
        onCommit(id, event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing)
          return
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        }
        else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          settledRef.current = true
          onCancel(id)
        }
      }}
    />
  )
}

/**
 * @description 打开并编辑 JSON Canvas 白板附件。
 */
export default function ReaderWhiteboard({ paperId, fileName }: ReaderWhiteboardProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<WhiteboardNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<WhiteboardEdge>([])
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [historyVersion, setHistoryVersion] = useState(0)
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const textDraftRef = useRef<WhiteboardTextDraft | null>(null)
  const textDraftRevisionRef = useRef(0)
  const undoRef = useRef<CanvasSnapshot[]>([])
  const redoRef = useRef<CanvasSnapshot[]>([])
  const diskBaseRef = useRef('')
  const conflictRef = useRef<string | null>(null)
  const [missing, setMissing] = useState(false)
  const missingRef = useRef(false)
  const [disk, setDisk] = useState<string | null>(null)
  const [preview, setPreview] = useState<CanvasSnapshot | null>(null)
  const readSequenceRef = useRef(0)
  const showConflict = useCallback((content: string) => {
    conflictRef.current = content
    setDisk(content)
    try {
      setPreview(parseCanvasDocument(content, fileName))
    }
    catch (error) {
      setPreview(null)
      logger().error('[canvas] 无法预览外部版本', error)
    }
  }, [fileName])
  const saveRef = useRef({
    snapshot: null as CanvasSnapshot | null,
    content: '',
    writing: null as Promise<boolean> | null,
    retryDelay: 0,
    draftRevision: 0,
  })
  const mountedRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushRef = useRef<(drain?: boolean) => Promise<boolean>>(() => Promise.resolve(true))
  const viewportKey = `pb:canvas-view:${encodeURIComponent(`${paperId}:${fileName}`)}`
  nodesRef.current = nodes
  edgesRef.current = edges

  const hasPendingChanges = useCallback(() => {
    const { snapshot, retryDelay } = saveRef.current
    const draft = textDraftRef.current
    return snapshot !== null && (
      retryDelay > 0
      || snapshot.nodes !== nodesRef.current
      || snapshot.edges !== edgesRef.current
      || (draft !== null && draft.revision !== saveRef.current.draftRevision)
    )
  }, [])

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null)
      clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
  }, [])

  const scheduleSave = useCallback((delay: number) => {
    clearSaveTimer()
    saveTimerRef.current = setTimeout(() => void flushRef.current(), delay)
  }, [clearSaveTimer])

  const updateTextDraft = useCallback((id: string, text: string) => {
    const current = textDraftRef.current
    if (current?.id === id && current.text === text)
      return
    textDraftRef.current = {
      id,
      text,
      revision: ++textDraftRevisionRef.current,
    }
    scheduleSave(AUTOSAVE_MS)
  }, [scheduleSave])

  const commitTextDraft = useCallback((id: string) => {
    const draft = textDraftRef.current
    if (!draft || draft.id !== id)
      return
    textDraftRef.current = null
    const currentNode = nodesRef.current.find(node => node.id === id && node.type === 'text')
    if (!currentNode || currentNode.data.text === draft.text)
      return
    const nextNodes = nodesRef.current.map((node) => {
      if (node.id !== id)
        return node
      return {
        ...node,
        data: { ...node.data, text: draft.text },
      }
    })
    nodesRef.current = nextNodes
    setNodes(nextNodes)
  }, [setNodes])

  const getTextDraft = useCallback((id: string, fallback: string) => {
    const draft = textDraftRef.current
    return draft?.id === id
      ? draft.text
      : fallback
  }, [])

  const flush = useCallback(async (drain = false): Promise<boolean> => {
    const save = saveRef.current
    while (true) {
      clearSaveTimer()
      if (missingRef.current || conflictRef.current !== null)
        return false
      if (!save.writing) {
        if (!hasPendingChanges())
          return true
        const snapshot = { nodes: nodesRef.current, edges: edgesRef.current }
        const draft = textDraftRef.current
        const serializedNodes = draft
          ? snapshot.nodes.map((node) => {
              if (node.id !== draft.id)
                return node
              return {
                ...node,
                data: { ...node.data, text: draft.text },
              }
            })
          : snapshot.nodes
        save.writing = Promise.resolve()
          .then(async () => {
            const content = serializeCanvasDocument(serializedNodes, snapshot.edges, fileName)
            if (save.retryDelay > 0 || content !== save.content) {
              readSequenceRef.current++
              const result = await window.api.writeText(paperId, fileName, content, diskBaseRef.current)
              if (!result.ok) {
                showConflict(result.latestContent)
                return false
              }
              diskBaseRef.current = content
            }
            save.snapshot = snapshot
            save.content = content
            if (draft)
              save.draftRevision = draft.revision
            if (save.retryDelay > 0)
              toast.dismiss(SAVE_ERROR_TOAST_ID)
            save.retryDelay = 0
            return true
          })
          .catch((error: unknown) => {
            if (save.retryDelay === 0) {
              const detail = error instanceof Error
                ? error.message
                : String(error)
              logger().error(`[canvas] 白板保存失败 ${fileName}: ${detail}`)
              toast.error(`白板保存失败，正在重试：${detail}`, { id: SAVE_ERROR_TOAST_ID, duration: Infinity })
            }
            save.retryDelay = Math.min(Math.max(AUTOSAVE_MS, save.retryDelay) * 2, MAX_SAVE_RETRY_MS)
            return false
          })
          .finally(() => {
            save.writing = null
            if (!hasPendingChanges())
              reportDocumentState(paperId, fileName, 'clean')
            if (mountedRef.current && conflictRef.current === null && hasPendingChanges() && (save.retryDelay > 0 || saveTimerRef.current === null))
              scheduleSave(save.retryDelay || AUTOSAVE_MS)
          })
      }
      const saved = await save.writing
      if (!saved || !drain)
        return saved
    }
  }, [
    clearSaveTimer,
    fileName,
    hasPendingChanges,
    paperId,
    scheduleSave,
    showConflict,
  ])
  flushRef.current = flush

  useEffect(() => {
    if (hasPendingChanges()) {
      reportDocumentState(paperId, fileName, 'dirty')
      return
    }
    let active = true
    void window.api.readText(paperId, fileName)
      .then((content) => {
        const document = parseCanvasDocument(content, fileName)
        if (!active)
          return
        diskBaseRef.current = content
        saveRef.current.content = serializeCanvasDocument(document.nodes, document.edges, fileName)
        saveRef.current.snapshot = document
        saveRef.current.draftRevision = textDraftRevisionRef.current
        nodesRef.current = document.nodes
        edgesRef.current = document.edges
        setNodes(document.nodes)
        setEdges(document.edges)
        setViewport(getStoredViewport(viewportKey) ?? { x: 0, y: 0, zoom: 1 })
        setLoaded(true)
        window.api.emit('reader-page-ready', {})
      })
      .catch((error: unknown) => {
        if (!active)
          return
        const detail = error instanceof Error
          ? error.message
          : String(error)
        logger().error(`[canvas] 白板读取失败 ${fileName}: ${detail}`)
        setLoadError(detail)
        setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [
    fileName,
    paperId,
    setEdges,
    setNodes,
    hasPendingChanges,
    viewportKey,
  ])

  const acceptDisk = useCallback((content: string) => {
    const next = parseCanvasDocument(content, fileName)
    diskBaseRef.current = content
    textDraftRef.current = null
    saveRef.current.snapshot = next
    saveRef.current.retryDelay = 0
    saveRef.current.content = serializeCanvasDocument(next.nodes, next.edges, fileName)
    nodesRef.current = next.nodes
    edgesRef.current = next.edges
    undoRef.current = []
    redoRef.current = []
    setNodes(next.nodes)
    setEdges(next.edges)
    reportDocumentState(paperId, fileName, 'clean')
  }, [fileName, paperId, setNodes, setEdges])

  useEffect(() => {
    if (!loaded || loadError)
      return
    let active = true
    const refresh = async () => {
      await saveRef.current.writing
      const token = ++readSequenceRef.current
      try {
        const content = await window.api.readText(paperId, fileName)
        if (!active || token !== readSequenceRef.current)
          return
        missingRef.current = false
        setMissing(false)
        if (content === diskBaseRef.current)
          return
        if (hasPendingChanges() || saveRef.current.writing)
          showConflict(content)
        else
          acceptDisk(content)
      }
      catch (error) {
        if (!active || token !== readSequenceRef.current)
          return
        missingRef.current = true
        setMissing(true)
        logger().error('[canvas] 重读白板失败', error)
        toast.error('无法读取白板，已保留当前内容')
      }
    }
    const stop = watchDocument(paperId, fileName, () => void refresh())
    return () => {
      active = false
      stop()
    }
  }, [
    loaded,
    loadError,
    paperId,
    fileName,
    acceptDisk,
    hasPendingChanges,
    showConflict,
  ])

  useEffect(() => {
    const draft = textDraftRef.current
    if (draft && !nodes.some(node => node.id === draft.id))
      textDraftRef.current = null
  }, [nodes])

  useEffect(() => {
    if (hasPendingChanges() && saveRef.current.retryDelay === 0) {
      reportDocumentState(paperId, fileName, 'dirty')
      scheduleSave(AUTOSAVE_MS)
    }
  }, [
    paperId,
    fileName,
    edges,
    hasPendingChanges,
    nodes,
    scheduleSave,
  ])

  useEffect(() => {
    mountedRef.current = true
    const flushOnHide = () => {
      if (saveRef.current.retryDelay === 0)
        void flushRef.current(true)
    }
    const flushOnVisibility = () => {
      if (document.visibilityState === 'hidden')
        flushOnHide()
    }
    const stopClose = window.api.on('doc-close-request', ({ payload }) => {
      // 线标签在失焦时提交，须等节点和连线状态更新后才能取保存快照。
      // eslint-disable-next-line react/dom-no-flush-sync
      flushSync(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur()
      })
      void flushRef.current(true).then((saved) => {
        window.api.emit('doc-close-response', { requestId: payload.requestId, saved })
      })
    })
    window.api.emit('doc-close-ready')
    window.addEventListener('blur', flushOnHide)
    window.addEventListener('pagehide', flushOnHide)
    document.addEventListener('visibilitychange', flushOnVisibility)
    return () => {
      mountedRef.current = false
      stopClose()
      window.removeEventListener('blur', flushOnHide)
      window.removeEventListener('pagehide', flushOnHide)
      document.removeEventListener('visibilitychange', flushOnVisibility)
      clearSaveTimer()
      flushOnHide()
    }
  }, [clearSaveTimer])

  const recordHistory = useCallback(() => {
    undoRef.current = [
      ...undoRef.current.slice(-99),
      { nodes: nodesRef.current, edges: edgesRef.current },
    ]
    redoRef.current = []
    setHistoryVersion(version => version + 1)
  }, [])

  const undo = useCallback(() => {
    const previous = undoRef.current.pop()
    if (!previous)
      return
    redoRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current })
    nodesRef.current = previous.nodes
    edgesRef.current = previous.edges
    setNodes(previous.nodes)
    setEdges(previous.edges)
    setHistoryVersion(version => version + 1)
  }, [setEdges, setNodes])

  const redo = useCallback(() => {
    const next = redoRef.current.pop()
    if (!next)
      return
    undoRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current })
    nodesRef.current = next.nodes
    edgesRef.current = next.edges
    setNodes(next.nodes)
    setEdges(next.edges)
    setHistoryVersion(version => version + 1)
  }, [setEdges, setNodes])

  const saveViewport = useCallback((nextViewport: Viewport) => {
    setViewport(nextViewport)
    try {
      localStorage.setItem(viewportKey, JSON.stringify(nextViewport))
    }
    catch (error) {
      logger().warn('[canvas] 无法保存画布视口', error)
    }
  }, [viewportKey])

  if (!loaded)
    return <ReaderLoading label="正在加载白板…" />
  if (loadError) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center">
        <div className="text-base text-text">无法读取白板</div>
        <div className="max-w-xl text-sm wrap-break-word whitespace-pre-wrap text-faint">{loadError}</div>
      </div>
    )
  }

  const ignore = () => {}
  const canvas = (scene: CanvasSnapshot) => (
    <ReactFlowProvider>
      <WhiteboardCanvas
        paperId={paperId}
        fileName={fileName}
        nodes={scene.nodes}
        edges={scene.edges}
        viewport={viewport}
        viewportKey={viewportKey}
        setNodes={scene === preview
          ? ignore
          : setNodes}
        setEdges={scene === preview
          ? ignore
          : setEdges}
        onNodesChange={scene === preview
          ? ignore
          : onNodesChange}
        onEdgesChange={scene === preview
          ? ignore
          : onEdgesChange}
        onViewportChange={scene === preview
          ? ignore
          : saveViewport}
        changeText={scene === preview
          ? ignore
          : updateTextDraft}
        commitTextDraft={scene === preview
          ? ignore
          : commitTextDraft}
        getTextDraft={scene === preview
          ? (_, fallback) => fallback
          : getTextDraft}
        recordHistory={scene === preview
          ? ignore
          : recordHistory}
        undo={scene === preview
          ? ignore
          : undo}
        redo={scene === preview
          ? ignore
          : redo}
        canUndo={historyVersion >= 0 && undoRef.current.length > 0}
        canRedo={redoRef.current.length > 0}
      />
    </ReactFlowProvider>
  )
  const localContent = () => serializeCanvasDocument(nodesRef.current.map(node => node.id === textDraftRef.current?.id
    ? {
        ...node,
        data: { ...node.data, text: textDraftRef.current.text },
      }
    : node), edgesRef.current, fileName)
  return (
    <>
      {missing && (
        <DocumentRecovery
          paperId={paperId}
          fileName={fileName}
          content={localContent}
          restored={(content) => {
            missingRef.current = false
            setMissing(false)
            diskBaseRef.current = content
            void flush(true)
          }}
        />
      )}
      {!missing && disk !== null && (
        <BoardConflict
          paperId={paperId}
          fileName={fileName}
          disk={disk}
          local={localContent}
          resolve={(keep) => {
            if (!keep && !preview) {
              toast.error('无法载入损坏的白板')
              return
            }
            conflictRef.current = null
            setDisk(null)
            if (keep) {
              diskBaseRef.current = disk
              saveRef.current.content = disk
              void flush(true)
            }
            else {
              acceptDisk(disk)
            }
          }}
        >
          {preview
            ? canvas(preview)
            : '磁盘文件损坏'}
        </BoardConflict>
      )}
      {canvas({ nodes, edges })}
    </>
  )
}

interface WhiteboardCanvasProps {
  paperId: string
  fileName: string
  nodes: WhiteboardNode[]
  edges: WhiteboardEdge[]
  viewport: Viewport
  viewportKey: string
  setNodes: Dispatch<SetStateAction<WhiteboardNode[]>>
  setEdges: Dispatch<SetStateAction<WhiteboardEdge[]>>
  onNodesChange: OnNodesChange<WhiteboardNode>
  onEdgesChange: OnEdgesChange<WhiteboardEdge>
  onViewportChange: (viewport: Viewport) => void
  changeText: (id: string, text: string) => void
  commitTextDraft: (id: string) => void
  getTextDraft: (id: string, fallback: string) => string
  recordHistory: () => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
}

function WhiteboardSearch({ nodes, inputRef, onPick, onClose }: {
  nodes: WhiteboardNode[]
  inputRef: Ref<HTMLInputElement>
  onPick: (id: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const keyword = query.trim().toLowerCase()
  const { matches, total } = useMemo(() => {
    const matches: Array<{ id: string, group: boolean, excerpt: string }> = []
    let total = 0
    if (!keyword)
      return { matches, total }

    for (const node of nodes) {
      const group = node.type === 'group'
      const text = group ? node.data.label : node.data.text
      const matchAt = text.toLowerCase().indexOf(keyword)
      if (matchAt < 0)
        continue
      total += 1
      if (matches.length >= SEARCH_RESULT_LIMIT)
        continue

      const start = Math.max(0, matchAt - 32)
      const end = Math.min(text.length, matchAt + keyword.length + 64)
      const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim()
      matches.push({ id: node.id, group, excerpt: `${start > 0
        ? '…'
        : ''}${excerpt}${end < text.length
        ? '…'
        : ''}` })
    }
    return { matches, total }
  }, [keyword, nodes])

  return (
    <div
      role="search"
      aria-label="白板搜索"
      className="absolute top-14 right-3 z-20 w-80 max-w-[calc(100%-1.5rem)] rounded-xl border border-hairline bg-panel p-2 shadow-pb-float"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing)
          return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <Search size={16} className="ml-2 shrink-0 text-muted" aria-hidden />
        <input
          ref={inputRef}
          autoFocus
          type="search"
          aria-label="搜索卡片和分组"
          placeholder="搜索卡片和分组"
          value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && matches[0]) {
              event.preventDefault()
              onPick(matches[0].id)
            }
          }}
          className="h-8 min-w-0 grow bg-transparent px-1 text-sm text-text outline-none placeholder:text-faint"
        />
        <button type="button" className={WHITEBOARD_TOOL_CLASS} aria-label="关闭搜索" title="关闭搜索（Esc）" onClick={onClose}><X size={16} /></button>
      </div>
      {keyword && (
        <>
          <div role="status" className="border-t border-hairline px-2 py-1.5 text-xs text-muted">
            {total === 0
              ? '没有匹配的卡片或分组'
              : total > matches.length
                ? `共 ${total} 项，显示前 ${matches.length} 项`
                : `${total} 项匹配`}
          </div>
          <ul className="max-h-64 overflow-auto">
            {matches.map(match => (
              <li key={match.id}>
                <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} title={match.excerpt} onClick={() => onPick(match.id)}>
                  {match.group
                    ? <FolderPlus size={15} className="shrink-0 text-muted" aria-label="分组" />
                    : <FilePlus2 size={15} className="shrink-0 text-muted" aria-label="卡片" />}
                  <span className="truncate">{match.excerpt}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function WhiteboardZoomControls({ canFitAll, canFitSelection, onFitSelection }: { canFitAll: boolean, canFitSelection: boolean, onFitSelection: () => void }) {
  const zoom = useViewportStore(state => state.transform[2])
  const { zoomIn, zoomOut, fitView } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  return (
    <div role="group" aria-label="画布缩放" className="absolute right-3 bottom-3 z-10 flex h-9 items-center gap-0.5 rounded-lg border border-hairline bg-panel/95 px-0.5 shadow-pb-float">
      <button type="button" className={WHITEBOARD_TOOL_CLASS} title="缩小画布" aria-label="缩小画布" disabled={zoom <= MIN_ZOOM} onClick={() => void zoomOut()}><Minus size={15} /></button>
      <output className="min-w-14 px-2 text-center text-xs font-medium text-muted tabular-nums" aria-label={`当前缩放 ${Math.round(zoom * 100)}%`}>
        {Math.round(zoom * 100)}
        %
      </output>
      <button type="button" className={WHITEBOARD_TOOL_CLASS} title="放大画布" aria-label="放大画布" disabled={zoom >= MAX_ZOOM} onClick={() => void zoomIn()}><Plus size={15} /></button>
      <span className="mx-0.5 h-5 w-px bg-hairline" />
      <button type="button" className={WHITEBOARD_TOOL_CLASS} title="缩放到选中内容" aria-label="缩放到选中内容" disabled={!canFitSelection} onClick={onFitSelection}><Focus size={16} /></button>
      <button type="button" className={WHITEBOARD_TOOL_CLASS} title="总览全部内容" aria-label="总览全部内容" disabled={!canFitAll} onClick={() => void fitView({ padding: 0.16, includeHiddenNodes: true })}><Scan size={16} /></button>
    </div>
  )
}

function WhiteboardAlignmentGuides({ alignment }: { alignment: CardAlignment }) {
  const thickness = useViewportStore(state => 1 / state.transform[2])
  return (
    <ViewportPortal>
      {alignment.x && (
        <div
          className={`pointer-events-none absolute z-1001 ${alignment.x.anchor === 0.5
            ? 'bg-[repeating-linear-gradient(to_bottom,var(--color-accent)_0_5px,transparent_5px_9px)]'
            : 'bg-accent'}`}
          data-axis="x"
          data-anchor={alignment.x.anchor === 0.5
            ? 'center'
            : 'edge'}
          style={{
            left: alignment.x.coordinate,
            top: alignment.x.from,
            width: thickness,
            height: alignment.x.to - alignment.x.from,
          }}
        />
      )}
      {alignment.y && (
        <div
          className={`pointer-events-none absolute z-1001 ${alignment.y.anchor === 0.5
            ? 'bg-[repeating-linear-gradient(to_right,var(--color-accent)_0_5px,transparent_5px_9px)]'
            : 'bg-accent'}`}
          data-axis="y"
          data-anchor={alignment.y.anchor === 0.5
            ? 'center'
            : 'edge'}
          style={{
            left: alignment.y.from,
            top: alignment.y.coordinate,
            width: alignment.y.to - alignment.y.from,
            height: thickness,
          }}
        />
      )}
    </ViewportPortal>
  )
}

function WhiteboardResizeGuides({ guides }: { guides: ResizeDimensionGuide[] }) {
  const thickness = useViewportStore(state => 1 / state.transform[2])
  return (
    <ViewportPortal>
      {guides.map(guide => (
        <div
          key={guide.axis}
          className="pointer-events-none absolute z-1001 bg-accent [&>span]:absolute [&>span]:rounded-full [&>span]:border [&>span]:border-accent [&>span]:bg-panel [&>span]:leading-none [&>span]:font-semibold [&>span]:whitespace-nowrap [&>span]:text-accent"
          data-axis={guide.axis}
          style={guide.axis === 'x'
            ? {
                left: guide.from,
                top: guide.coordinate,
                width: guide.to - guide.from,
                height: thickness,
              }
            : {
                left: guide.coordinate,
                top: guide.from,
                width: thickness,
                height: guide.to - guide.from,
              }}
        >
          <span
            className={guide.axis === 'x'
              ? 'top-0 left-1/2 -translate-1/2'
              : 'top-1/2 left-0 -translate-x-full -translate-y-1/2'}
            style={{
              fontSize: `${11 * thickness}px`,
              padding: `${2 * thickness}px ${5 * thickness}px`,
            }}
          >
            {guide.axis === 'x'
              ? `宽 ${Math.round(guide.value)}`
              : `高 ${Math.round(guide.value)}`}
          </span>
        </div>
      ))}
    </ViewportPortal>
  )
}

function WhiteboardCanvas({ paperId, fileName, nodes, edges, viewport, viewportKey, setNodes, setEdges, onNodesChange, onEdgesChange, onViewportChange, changeText, commitTextDraft, getTextDraft, recordHistory, undo, redo, canUndo, canRedo }: WhiteboardCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const lastPointerPositionRef = useRef<XYPosition | null>(null)
  const { screenToFlowPosition, fitView, getNodes, getZoom } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const { edgesStore } = useReactFlowStoreApi<WhiteboardNode, WhiteboardEdge>()
  const [activeCardId, setActiveCardId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [retainCardEditors, setRetainCardEditors] = useState(false)
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null)
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [snapToGrid, setSnapToGrid] = useState(() => readBooleanPreference(`${viewportKey}:grid`, true))
  const [snapToObjects, setSnapToObjects] = useState(() => readBooleanPreference(`${viewportKey}:objects`, true))
  const [canvasBackground, setCanvasBackground] = useState(() => readEnumPreference(`${viewportKey}:background`, CANVAS_BACKGROUND_OPTIONS.map(option => option.value), 'dots'))
  const [canvasLineType, setCanvasLineType] = useState(() => readEnumPreference(`${viewportKey}:line-type`, CANVAS_LINE_OPTIONS.map(option => option.value), 'curve'))
  const canvasBackgroundOption = CANVAS_BACKGROUND_OPTIONS.find(option => option.value === canvasBackground) ?? CANVAS_BACKGROUND_OPTIONS[0]
  const canvasLineOption = CANVAS_LINE_OPTIONS.find(option => option.value === canvasLineType) ?? CANVAS_LINE_OPTIONS[0]
  const [alignmentPreview, setAlignmentPreview] = useState<AlignmentPreview | null>(null)
  const [resizeAlignmentPreview, setResizeAlignmentPreview] = useState<ResizeAlignmentPreview | null>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const dragHistoryRef = useRef(false)
  const alignmentDragRef = useRef<AlignmentDrag | null>(null)
  const alignmentFrameRef = useRef<number | null>(null)
  const resizeSessionRef = useRef<ResizeSession | null>(null)
  const resizeNodeOverrideRef = useRef<ResizeNodeOverride | null>(null)
  const resizeClearFrameRef = useRef<number | null>(null)
  const connectStartRef = useRef<{ nodeId: string, side: string | null } | null>(null)
  const handleNodesChange = useCallback<OnNodesChange<WhiteboardNode>>((changes) => {
    const override = resizeNodeOverrideRef.current
    if (!override) {
      onNodesChange(changes)
      return
    }
    const normalized = new NodeChangeset<WhiteboardNode>()
    for (const change of changes) {
      if (change.id !== override.nodeId) {
        normalized.add(change)
        continue
      }
      if (change.type === 'position') {
        normalized.add({
          ...change,
          position: { x: override.x, y: override.y },
        })
        continue
      }
      if (change.type === 'dimensions') {
        normalized.add({
          ...change,
          dimensions: { width: override.width, height: override.height },
          setAttributes: true,
        })
        continue
      }
      normalized.add(change)
    }
    onNodesChange(normalized)
  }, [onNodesChange])
  const selectedNodes = nodes.filter(node => node.selected)
  const selectedEdges = edges.filter(edge => edge.selected)
  const expandableCardId = selectedNodes.length === 1 && selectedNodes[0].type === 'text' && !selectedEdges.length
    ? selectedNodes[0].id
    : null
  const hasSelectedCard = selectedNodes.some(node => node.type !== 'group')
  const alignmentSelection = getHorizontalCardAlignmentSelection(nodes, selectedNodes)
  const selectedBorderStyles = selectedNodes.map(defaultBorderStyle)
  const selectedBorderStyle = selectedBorderStyles.length && selectedBorderStyles.every(style => style === selectedBorderStyles[0])
    ? selectedBorderStyles[0]
    : ''
  const selectedEdge = selectedEdges.length === 1
    ? selectedEdges[0]
    : undefined
  const preserveEditingCard = retainCardEditors || (editingId !== null && nodes.some(node => node.id === editingId && node.type === 'text'))
  const scrollingCardId = selectedNodes.length === 1 && selectedNodes[0].type === 'text' && selectedNodes[0].id === activeCardId && !selectedEdges.length
    ? activeCardId
    : null
  // 吸附预览独立于 React Flow 的拖动坐标，避免网格更新覆盖吸附位置。
  const visibleNodes = useMemo(() => {
    if (!alignmentPreview)
      return nodes
    return nodes.map((node) => {
      if (node.id !== alignmentPreview.nodeId)
        return node
      const { x, y, parentOrigin, position: snapped } = alignmentPreview
      const position = withCardAlignment(node.position, {
        x,
        y,
        position: { x: snapped.x - parentOrigin.x, y: snapped.y - parentOrigin.y },
      })
      if (position.x === node.position.x && position.y === node.position.y)
        return node
      return { ...node, position }
    })
  }, [alignmentPreview, nodes])

  const endEdgeLabelEdit = useCallback((edgeId: string) => {
    setEditingEdgeId(current => current === edgeId
      ? null
      : current)
  }, [])

  const commitEdgeLabel = useCallback((edgeId: string, label: string) => {
    endEdgeLabelEdit(edgeId)
    const edge = edgesStore.getState().edgeLookup.get(edgeId)
    const currentLabel = typeof edge?.label === 'string'
      ? edge.label
      : ''
    if (!edge || currentLabel === label)
      return
    recordHistory()
    setEdges(current => current.map(item => item.id === edgeId
      ? { ...item, label }
      : item))
  }, [
    edgesStore,
    endEdgeLabelEdit,
    recordHistory,
    setEdges,
  ])

  const visibleEdges = useMemo(() => {
    if (!editingEdgeId)
      return edges
    return edges.map(edge => edge.id === editingEdgeId
      ? {
          ...edge,
          data: {
            ...edge.data,
            labelEditor: (
              <WhiteboardEdgeLabelInput
                id={edge.id}
                label={typeof edge.label === 'string'
                  ? edge.label
                  : ''}
                onCommit={commitEdgeLabel}
                onCancel={endEdgeLabelEdit}
              />
            ),
          },
        }
      : edge)
  }, [
    commitEdgeLabel,
    edges,
    editingEdgeId,
    endEdgeLabelEdit,
  ])

  const reconnect = useCallback((id: string, connection: Connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target)
      return
    recordHistory()
    setEdges((current) => {
      const edge = current.find(item => item.id === id)
      return edge
        ? reconnectEdge(edge, connection, current, { shouldReplaceId: false })
        : current
    })
  }, [recordHistory, setEdges])

  const updateNodeSize = useCallback((id: string, width: number, height: number) => {
    setNodes(current => current.map(node => node.id === id
      ? {
          ...node,
          style: { ...node.style, width, height },
        }
      : node))
  }, [setNodes])
  const beginResize = useCallback((id: string, event: ResizeDragEvent, params: ResizeStartParams) => {
    recordHistory()
    resizeNodeOverrideRef.current = null
    if (resizeClearFrameRef.current !== null) {
      cancelAnimationFrame(resizeClearFrameRef.current)
      resizeClearFrameRef.current = null
    }
    setResizeAlignmentPreview(null)
    const handle = getResizeHandleSides(event)
    const pointer = getDragPoint(event.sourceEvent)
    const currentNodes = getNodes()
    const node = currentNodes.find(item => item.id === id)
    if (!snapToObjects || node?.type !== 'text' || !pointer || (!handle.x && !handle.y)) {
      resizeSessionRef.current = null
      return
    }
    const byId = new Map(currentNodes.map(item => [item.id, item]))
    const parent = node.parentId
      ? byId.get(node.parentId)
      : undefined
    resizeSessionRef.current = {
      nodeId: id,
      parentOrigin: parent
        ? getAbsolutePosition(parent, byId)
        : { x: 0, y: 0 },
      start: params,
      startPointer: screenToFlowPosition(pointer, { snapToGrid: false }),
      handle,
      targets: indexResizeTargets(currentNodes, id),
    }
  }, [
    getNodes,
    recordHistory,
    screenToFlowPosition,
    snapToObjects,
  ])
  const resizeNode = useCallback((id: string, event: ResizeDragEvent, params: ResizeParamsWithDirection) => {
    const session = resizeSessionRef.current
    if (!session || session.nodeId !== id) {
      resizeNodeOverrideRef.current = null
      setResizeAlignmentPreview(null)
      updateNodeSize(id, params.width, params.height)
      return
    }
    const pointer = getDragPoint(event.sourceEvent)
    const currentPointer = pointer
      ? screenToFlowPosition(pointer, { snapToGrid: false })
      : session.startPointer
    const delta = {
      x: currentPointer.x - session.startPointer.x,
      y: currentPointer.y - session.startPointer.y,
    }
    let rawX = params.x
    let rawY = params.y
    let rawWidth = params.width
    let rawHeight = params.height
    if (session.handle.x === 'left') {
      rawWidth = Math.max(MIN_TEXT_WIDTH, session.start.width - delta.x)
      rawX = session.start.x + session.start.width - rawWidth
    }
    else if (session.handle.x === 'right') {
      rawWidth = Math.max(MIN_TEXT_WIDTH, session.start.width + delta.x)
    }
    if (session.handle.y === 'top') {
      rawHeight = Math.max(MIN_TEXT_HEIGHT, session.start.height - delta.y)
      rawY = session.start.y + session.start.height - rawHeight
    }
    else if (session.handle.y === 'bottom') {
      rawHeight = Math.max(MIN_TEXT_HEIGHT, session.start.height + delta.y)
    }
    const result = getResizeAlignment(session, {
      ...params,
      x: rawX,
      y: rawY,
      width: rawWidth,
      height: rawHeight,
    }, getZoom())
    resizeNodeOverrideRef.current = result.snapped
      ? {
          nodeId: id,
          x: result.x,
          y: result.y,
          width: result.width,
          height: result.height,
        }
      : null
    const width = result.snapped
      ? result.width
      : params.width
    const height = result.snapped
      ? result.height
      : params.height
    updateNodeSize(id, width, height)
    setResizeAlignmentPreview(result.snapped
      ? {
          nodeId: id,
          alignment: result.alignment,
          dimensions: result.dimensions,
        }
      : null)
  }, [getZoom, screenToFlowPosition, updateNodeSize])
  const finishResize = useCallback((id: string) => {
    if (resizeSessionRef.current?.nodeId === id)
      resizeSessionRef.current = null
    setResizeAlignmentPreview(current => current?.nodeId === id
      ? null
      : current)
    if (resizeClearFrameRef.current !== null)
      cancelAnimationFrame(resizeClearFrameRef.current)
    resizeClearFrameRef.current = requestAnimationFrame(() => {
      if (resizeNodeOverrideRef.current?.nodeId === id)
        resizeNodeOverrideRef.current = null
      resizeClearFrameRef.current = null
    })
  }, [])
  const deleteGroup = useCallback((id: string) => {
    const currentNodes = getNodes()
    const group = currentNodes.find(node => node.id === id && node.type === 'group')
    if (!group)
      return
    const byId = new Map(currentNodes.map(node => [node.id, node]))
    recordHistory()
    setEditingId((editingId) => {
      if (editingId === id)
        return null
      return editingId
    })
    setNodes(current => current.flatMap((node) => {
      if (node.id === id)
        return []
      if (node.parentId === id) {
        return [
          {
            ...node,
            parentId: undefined,
            position: getAbsolutePosition(node, byId),
            selected: false,
          },
        ]
      }
      return [node]
    }))
    setEdges(current => current.filter(edge => edge.source !== id && edge.target !== id))
  }, [
    getNodes,
    recordHistory,
    setEdges,
    setNodes,
  ])
  const expandCard = useCallback((id: string) => {
    if (editingId !== id) {
      if (editingId)
        commitTextDraft(editingId)
      recordHistory()
    }
    setActiveCardId(id)
    setEditingId(id)
    setExpandedCardId(id)
  }, [commitTextDraft, editingId, recordHistory])
  const collapseCard = useCallback((id: string) => {
    setExpandedCardId(current => current === id
      ? null
      : current)
  }, [])
  const actions = useMemo<WhiteboardActions>(() => ({
    paperId,
    fileName,
    activeCardId: scrollingCardId,
    editingId,
    expandedCardId,
    editorOverlayHost: hostRef,
    getText: getTextDraft,
    retainCardEditors: () => setRetainCardEditors(true),
    beginEdit: (id: string) => {
      if (editingId === id)
        return
      if (editingId && editingId !== id)
        commitTextDraft(editingId)
      recordHistory()
      setActiveCardId(id)
      setEditingId(id)
    },
    collapseCard,
    deleteGroup,
    changeText,
    changeLabel: (id: string, label: string) => {
      setNodes(current => current.map(item => item.id === id
        ? {
            ...item,
            data: { ...item.data, label },
          }
        : item))
    },
    endEdit: (id?: string) => {
      const targetId = id ?? editingId
      if (targetId)
        commitTextDraft(targetId)
      setEditingId(current => id && current !== id
        ? current
        : null)
    },
    resizeStart: beginResize,
    resize: resizeNode,
    resizeEnd: finishResize,
    reconnect,
  }), [
    changeText,
    commitTextDraft,
    collapseCard,
    beginResize,
    deleteGroup,
    finishResize,
    getTextDraft,
    editingId,
    expandedCardId,
    fileName,
    paperId,
    reconnect,
    recordHistory,
    scrollingCardId,
    setNodes,
    resizeNode,
  ])

  const addCardAt = useCallback((x: number, y: number, text: string, image?: { file: string, width: number, height: number }) => {
    const { width, height } = image ?? DEFAULT_TEXT_SIZE
    recordHistory()
    const position = { x: x - width / 2, y: y - height / 2 }
    const group = getNodes()
      .filter(node => node.type === 'group')
      .filter((node) => {
        const size = getNodeSize(node)
        return x >= node.position.x && x <= node.position.x + size.width && y >= node.position.y && y <= node.position.y + size.height
      })
      .sort((left, right) => getNodeSize(left).width * getNodeSize(left).height - getNodeSize(right).width * getNodeSize(right).height)[0]
    const id = crypto.randomUUID()
    const node: WhiteboardNode = {
      id,
      type: image ? 'file' : 'text',
      position: group
        ? { x: position.x - group.position.x, y: position.y - group.position.y }
        : position,
      ...(group
        ? { parentId: group.id }
        : {}),
      width,
      height,
      style: { width, height },
      selected: true,
      data: { text, label: '', file: image?.file },
    }
    setNodes(current => [
      ...current.map(item => ({ ...item, selected: false })),
      node,
    ])
    if (image) {
      setEdges(current => current.map(edge => edge.selected
        ? { ...edge, selected: false }
        : edge))
      setActiveCardId(null)
      setEditingEdgeId(null)
      setSearchOpen(false)
    }
    setEditingId(image ? null : id)
    setContextMenu(null)
  }, [
    getNodes,
    recordHistory,
    setEdges,
    setNodes,
  ])

  const addTextAt = (x: number, y: number, text = '') => addCardAt(x, y, text)

  const pasteImage = async (file: File, point: XYPosition) => {
    const host = hostRef.current
    try {
      if (!pastedImageExtension(file.type))
        throw new Error('不支持此图片格式')
      if (file.size > MAX_PASTED_IMAGE_BYTES)
        throw new Error('图片不能超过 32 MiB')
      const size = await readImageSize(file)
      if (!host || host !== hostRef.current)
        return
      const data = new Uint8Array(await file.arrayBuffer())
      const saved = await window.api.savePastedImage(paperId, file.type, data)
      if (host === hostRef.current)
        addCardAt(point.x, point.y, '', { ...size, file: saved.fileName })
    }
    catch (error) {
      logger().error('[canvas] 粘贴图片失败', error)
      toast.error(error instanceof Error
        ? error.message
        : '粘贴图片失败')
    }
  }

  const addGroupAt = useCallback((x: number, y: number) => {
    recordHistory()
    const selectedCards = nodes.filter(node => node.type !== 'group' && node.selected)
    const byId = new Map(nodes.map(node => [node.id, node]))
    let x0 = x - DEFAULT_GROUP_SIZE.width / 2
    let y0 = y - DEFAULT_GROUP_SIZE.height / 2
    let width = DEFAULT_GROUP_SIZE.width
    let height = DEFAULT_GROUP_SIZE.height
    if (selectedCards.length) {
      const bounds = selectedCards.map((node) => {
        const position = getAbsolutePosition(node, byId)
        const size = getNodeSize(node)
        return {
          x: position.x,
          y: position.y,
          right: position.x + size.width,
          bottom: position.y + size.height,
        }
      })
      x0 = Math.min(...bounds.map(box => box.x)) - GROUP_HORIZONTAL_INSET
      y0 = Math.min(...bounds.map(box => box.y)) - 54
      width = Math.max(...bounds.map(box => box.right)) - x0 + GROUP_HORIZONTAL_INSET
      height = Math.max(...bounds.map(box => box.bottom)) - y0 + 32
    }
    const groupId = crypto.randomUUID()
    const group: WhiteboardNode = {
      id: groupId,
      type: 'group',
      position: { x: x0, y: y0 },
      width,
      height,
      style: { width, height },
      zIndex: -1,
      selected: selectedCards.length === 0,
      data: { text: '', label: '新分组' },
    }
    const selectedIds = new Set(selectedCards.map(node => node.id))
    const next = nodes.map((node) => {
      if (!selectedIds.has(node.id))
        return { ...node, selected: false }
      const position = getAbsolutePosition(node, byId)
      return {
        ...node,
        parentId: groupId,
        position: { x: position.x - x0, y: position.y - y0 },
        selected: false,
      }
    })
    setNodes([group, ...next])
    setEditingId(groupId)
    setContextMenu(null)
  }, [nodes, recordHistory, setNodes])

  const createEdge = useCallback((connection: Connection, history = true) => {
    if (!connection.source || !connection.target || connection.source === connection.target)
      return
    if (history)
      recordHistory()
    const edge: WhiteboardEdge = {
      id: crypto.randomUUID(),
      source: connection.source,
      target: connection.target,
      ...(connection.sourceHandle
        ? { sourceHandle: connection.sourceHandle }
        : {}),
      ...(connection.targetHandle
        ? { targetHandle: connection.targetHandle }
        : {}),
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { lineType: canvasLineType },
      type: 'default',
    }
    setEdges(current => [...current, edge])
  }, [canvasLineType, recordHistory, setEdges])

  const handleConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    const start = connectStartRef.current
    connectStartRef.current = null
    const point = 'changedTouches' in event
      ? event.changedTouches[0] ?? event.touches[0]
      : event
    if (!start || !point || !state.to || state.toNode)
      return
    const position = screenToFlowPosition({ x: point.clientX, y: point.clientY })
    const textPosition = { x: position.x - DEFAULT_TEXT_SIZE.width / 2, y: position.y - DEFAULT_TEXT_SIZE.height / 2 }
    const newId = crypto.randomUUID()
    const node: WhiteboardNode = {
      id: newId,
      type: 'text',
      position: textPosition,
      width: DEFAULT_TEXT_SIZE.width,
      height: DEFAULT_TEXT_SIZE.height,
      style: DEFAULT_TEXT_SIZE,
      selected: true,
      data: { text: '', label: '' },
    }
    recordHistory()
    setNodes(current => [
      ...current.map(item => ({ ...item, selected: false })),
      node,
    ])
    setEdges(current => [
      ...current,
      {
        id: crypto.randomUUID(),
        source: start.nodeId,
        target: newId,
        ...(isCanvasSide(start.side)
          ? { sourceHandle: start.side }
          : {}),
        markerEnd: { type: MarkerType.ArrowClosed },
        data: { lineType: canvasLineType },
        type: 'default',
      },
    ])
    setEditingId(newId)
  }, [
    recordHistory,
    screenToFlowPosition,
    canvasLineType,
    setEdges,
    setNodes,
  ])

  const clearAlignmentDrag = useCallback(() => {
    alignmentDragRef.current = null
    if (alignmentFrameRef.current !== null) {
      cancelAnimationFrame(alignmentFrameRef.current)
      alignmentFrameRef.current = null
    }
    setAlignmentPreview(null)
  }, [])

  const calculateAlignment = useCallback((drag: AlignmentDrag, point: XYPosition) => {
    const cursor = screenToFlowPosition(point, { snapToGrid: false })
    const origin = { x: cursor.x - drag.offset.x, y: cursor.y - drag.offset.y }
    return getCardAlignment(drag, origin, getZoom())
  }, [getZoom, screenToFlowPosition])

  const scheduleAlignmentPreview = useCallback(() => {
    if (alignmentFrameRef.current !== null || !alignmentDragRef.current)
      return
    alignmentFrameRef.current = requestAnimationFrame(() => {
      alignmentFrameRef.current = null
      const drag = alignmentDragRef.current
      if (!drag)
        return
      const alignment = calculateAlignment(drag, drag.point)
      setAlignmentPreview(alignment.x || alignment.y
        ? { nodeId: drag.nodeId, parentOrigin: drag.parentOrigin, ...alignment }
        : null)
    })
  }, [calculateAlignment])

  const cancelAlignment = useCallback(() => {
    if (alignmentDragRef.current) {
      clearAlignmentDrag()
      dragHistoryRef.current = false
    }
  }, [clearAlignmentDrag])

  const followAlignmentPointer = useEffectEvent((event: PointerEvent) => {
    const drag = alignmentDragRef.current
    if (!drag || !event.isPrimary)
      return
    if (event.buttons === 0) {
      cancelAlignment()
      return
    }
    drag.point = { x: event.clientX, y: event.clientY }
    scheduleAlignmentPreview()
  })

  useEffect(() => {
    const moveAlignment = (event: PointerEvent) => followAlignmentPointer(event)
    window.addEventListener('pointermove', moveAlignment, true)
    window.addEventListener('pointercancel', cancelAlignment)
    window.addEventListener('blur', cancelAlignment)
    return () => {
      window.removeEventListener('pointermove', moveAlignment, true)
      window.removeEventListener('pointercancel', cancelAlignment)
      window.removeEventListener('blur', cancelAlignment)
      if (alignmentFrameRef.current !== null)
        cancelAnimationFrame(alignmentFrameRef.current)
      alignmentFrameRef.current = null
    }
  }, [cancelAlignment])

  const startNodeDrag = useCallback<OnNodeDrag<WhiteboardNode>>((event, node, draggedNodes) => {
    setSearchOpen(false)
    if (!dragHistoryRef.current) {
      recordHistory()
      dragHistoryRef.current = true
    }
    clearAlignmentDrag()
    if (!snapToObjects || node.type === 'group' || draggedNodes.length !== 1)
      return
    const point = getDragPoint(event)
    if (!point)
      return
    const byId = new Map(getNodes().map(item => [item.id, item]))
    const origin = getAbsolutePosition(node, byId)
    const cursor = screenToFlowPosition(point, { snapToGrid: false })
    const { width, height } = getNodeSize(node)
    const targets: AlignmentBounds[] = []
    for (const other of byId.values()) {
      if (other.id === node.id || other.type === 'group')
        continue
      const size = getNodeSize(other)
      targets.push({
        origin: getAbsolutePosition(other, byId),
        size: { x: size.width, y: size.height },
      })
    }
    alignmentDragRef.current = {
      nodeId: node.id,
      parentOrigin: { x: origin.x - node.position.x, y: origin.y - node.position.y },
      offset: { x: cursor.x - origin.x, y: cursor.y - origin.y },
      point,
      size: { x: width, y: height },
      targets: indexAlignmentTargets(targets),
    }
    scheduleAlignmentPreview()
  }, [
    clearAlignmentDrag,
    getNodes,
    recordHistory,
    scheduleAlignmentPreview,
    screenToFlowPosition,
    snapToObjects,
  ])

  const reparentAfterDrag = useCallback<OnNodeDrag<WhiteboardNode>>((event, node) => {
    dragHistoryRef.current = false
    const drag = alignmentDragRef.current
    clearAlignmentDrag()
    if (node.type === 'group')
      return
    const currentNodes = getNodes()
    const byId = new Map(currentNodes.map(item => [item.id, item]))
    if (!byId.has(node.id))
      return
    const currentPosition = getAbsolutePosition(node, byId)
    const alignment = drag?.nodeId === node.id
      ? calculateAlignment(drag, getDragPoint(event) ?? drag.point)
      : null
    const absolute = withCardAlignment(currentPosition, alignment)
    const size = getNodeSize(node)
    const center = { x: absolute.x + size.width / 2, y: absolute.y + size.height / 2 }
    const group = currentNodes
      .filter(item => item.type === 'group')
      .filter((item) => {
        const groupSize = getNodeSize(item)
        return center.x >= item.position.x && center.x <= item.position.x + groupSize.width && center.y >= item.position.y && center.y <= item.position.y + groupSize.height
      })
      .sort((left, right) => getNodeSize(left).width * getNodeSize(left).height - getNodeSize(right).width * getNodeSize(right).height)[0]
    const previousParent = node.parentId
      ? currentNodes.find(item => item.id === node.parentId)
      : undefined
    const previousGroupContains = previousParent
      && center.x >= previousParent.position.x
      && center.x <= previousParent.position.x + getNodeSize(previousParent).width
      && center.y >= previousParent.position.y
      && center.y <= previousParent.position.y + getNodeSize(previousParent).height
    const parent = group ?? (previousGroupContains ? previousParent : undefined)
    if (node.parentId === parent?.id && currentPosition.x === absolute.x && currentPosition.y === absolute.y)
      return
    setNodes(current => current.map(item => item.id === node.id
      ? {
          ...item,
          ...(parent
            ? { parentId: parent.id }
            : { parentId: undefined }),
          position: parent
            ? { x: absolute.x - parent.position.x, y: absolute.y - parent.position.y }
            : absolute,
        }
      : item))
  }, [
    calculateAlignment,
    clearAlignmentDrag,
    getNodes,
    setNodes,
  ])

  const handleDeleteSelection = useCallback(() => {
    const removedIds = new Set(nodes.filter(node => node.selected).map(node => node.id))
    const removedEdgeIds = new Set(edges.filter(edge => edge.selected).map(edge => edge.id))
    if (!removedIds.size && !removedEdgeIds.size)
      return
    setActiveCardId(null)
    recordHistory()
    const byId = new Map(nodes.map(node => [node.id, node]))
    setNodes(nodes.flatMap((node) => {
      if (removedIds.has(node.id))
        return []
      if (node.parentId && removedIds.has(node.parentId)) {
        const position = getAbsolutePosition(node, byId)
        return [
          {
            ...node,
            parentId: undefined,
            position,
            selected: false,
          },
        ]
      }
      return [
        { ...node, selected: false },
      ]
    }))
    setEdges(edges.filter(edge => !removedEdgeIds.has(edge.id) && !removedIds.has(edge.source) && !removedIds.has(edge.target)))
  }, [
    edges,
    nodes,
    recordHistory,
    setEdges,
    setNodes,
  ])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (expandedCardId)
      return
    const target = event.target
    if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]'))
      return
    const modifier = event.ctrlKey
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey)
        redo()
      else
        undo()
    }
    else if (modifier && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redo()
    }
    else if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      setNodes(current => current.map(node => ({ ...node, selected: true })))
    }
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      handleDeleteSelection()
    }
    else if (event.key === 'Escape') {
      setContextMenu(null)
      setEditingId(null)
      setNodes(current => current.map(node => ({ ...node, selected: false })))
      setEdges(current => current.map(edge => ({ ...edge, selected: false })))
    }
  }, [
    expandedCardId,
    handleDeleteSelection,
    redo,
    setEdges,
    setNodes,
    undo,
  ])

  const pasteClipboardSnapshot = useCallback((snapshot: CanvasSnapshot, center: XYPosition) => {
    if (!snapshot.nodes.length)
      return
    const pasted = positionClipboardSnapshot(snapshot, center)
    recordHistory()
    setNodes(current => [
      ...current.map(node => node.selected
        ? { ...node, selected: false }
        : node),
      ...pasted.nodes,
    ])
    setEdges(current => [
      ...current.map(edge => edge.selected
        ? { ...edge, selected: false }
        : edge),
      ...pasted.edges,
    ])
    setActiveCardId(null)
    setEditingId(null)
    setEditingEdgeId(null)
    setContextMenu(null)
    setSearchOpen(false)
  }, [recordHistory, setEdges, setNodes])

  const updateSelectedColor = useCallback((color: string | undefined) => {
    if (!selectedNodes.length && !selectedEdges.length)
      return
    recordHistory()
    if (selectedNodes.length) {
      setNodes(current => current.map(node => node.selected
        ? {
            ...node,
            data: { ...node.data, color },
          }
        : node))
    }
    if (selectedEdges.length) {
      setEdges(current => current.map(edge => edge.selected
        ? {
            ...edge,
            data: { ...edge.data, color },
          }
        : edge))
    }
  }, [
    recordHistory,
    selectedEdges.length,
    selectedNodes.length,
    setEdges,
    setNodes,
  ])

  const groupSelection = useCallback(() => {
    const rect = hostRef.current?.getBoundingClientRect()
    if (rect) {
      const point = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      addGroupAt(point.x, point.y)
    }
  }, [addGroupAt, screenToFlowPosition])

  const updateSelectedBorderStyle = useCallback((value: string) => {
    if (!isBorderStyle(value) || !selectedNodes.length)
      return
    if (!selectedNodes.some(node => defaultBorderStyle(node) !== value)) {
      return
    }
    recordHistory()
    setNodes(current => current.map((node) => {
      if (!node.selected)
        return node
      return {
        ...node,
        data: { ...node.data, borderStyle: value },
      }
    }))
  }, [recordHistory, selectedNodes, setNodes])

  const updateCanvasBackground = useCallback((value: string) => {
    if (!isCanvasBackgroundStyle(value))
      return
    setCanvasBackground(value)
    writeEnumPreference(`${viewportKey}:background`, value)
  }, [viewportKey])

  const updateCanvasLineType = useCallback((value: string) => {
    if (!isCanvasLineType(value))
      return
    if (edges.some(edge => (edge.data?.lineType ?? 'curve') !== value)) {
      recordHistory()
      setEdges(current => current.map(edge => ({
        ...edge,
        data: { ...edge.data, lineType: value },
      })))
    }
    setCanvasLineType(value)
    writeEnumPreference(`${viewportKey}:line-type`, value)
  }, [
    edges,
    recordHistory,
    setEdges,
    viewportKey,
  ])

  const alignSelectedCards = useCallback((value: string) => {
    if (!alignmentSelection || !CARD_ALIGNMENT_OPTIONS.some(option => option.value === value))
      return
    const byId = new Map(nodes.map(node => [node.id, node]))
    const center = (alignmentSelection.left + alignmentSelection.right) / 2
    const nextPositions = new Map<string, number>()
    for (const card of alignmentSelection.cards) {
      const width = getNodeSize(card).width
      const desiredAbsoluteX = value === 'left'
        ? alignmentSelection.left
        : value === 'center'
          ? center - width / 2
          : alignmentSelection.right - width
      const parent = card.parentId
        ? byId.get(card.parentId)
        : undefined
      const parentX = parent
        ? getAbsolutePosition(parent, byId).x
        : 0
      const nextX = desiredAbsoluteX - parentX
      if (Math.abs(card.position.x - nextX) > 0.01)
        nextPositions.set(card.id, nextX)
    }
    if (!nextPositions.size)
      return
    recordHistory()
    setNodes(current => current.map((node) => {
      const x = nextPositions.get(node.id)
      if (x === undefined)
        return node
      return {
        ...node,
        position: { ...node.position, x },
      }
    }))
  }, [
    alignmentSelection,
    nodes,
    recordHistory,
    setNodes,
  ])

  useEffect(() => {
    if (expandedCardId)
      return
    const openSearch = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || !event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f')
        return
      event.preventDefault()
      if (searchInputRef.current)
        searchInputRef.current.focus()
      else
        setSearchOpen(true)
    }
    window.addEventListener('keydown', openSearch)
    return () => window.removeEventListener('keydown', openSearch)
  }, [expandedCardId])

  const closeSearch = () => {
    setSearchOpen(false)
    hostRef.current?.focus({ preventScroll: true })
  }

  const jumpToSearchResult = (id: string) => {
    closeSearch()
    setActiveCardId(null)
    setNodes(current => current.map((node) => {
      const selected = node.id === id
      return !!node.selected === selected
        ? node
        : { ...node, selected }
    }))
    setEdges(current => current.map(edge => edge.selected
      ? { ...edge, selected: false }
      : edge))
    void fitView({
      nodes: [
        { id },
      ],
      includeHiddenNodes: true,
      maxZoom: 1,
      padding: 0.28,
    })
  }

  const fitSelection = () => {
    const ids = new Set(selectedNodes.map(node => node.id))
    for (const edge of selectedEdges) {
      ids.add(edge.source)
      ids.add(edge.target)
    }
    if (ids.size) {
      void fitView({
        nodes: Array.from(ids, id => ({ id })),
        includeHiddenNodes: true,
        maxZoom: 1,
        padding: 0.22,
      })
    }
  }

  const selectedEdgeArrowMode = selectedEdge
    ? selectedEdge.markerStart && selectedEdge.markerEnd
      ? 'both'
      : selectedEdge.markerStart
        ? 'from'
        : selectedEdge.markerEnd
          ? 'to'
          : 'none'
    : null
  const selectedBorderValue = selectedBorderStyle || ''
  const updateSelectedEdgeArrowMode = useCallback((value: string) => {
    if (!selectedEdge)
      return
    const mode = EDGE_ARROW_OPTIONS.find(option => option.value === value)?.value
    if (!mode)
      return

    const hasSourceArrow = mode === 'from' || mode === 'both'
    const hasTargetArrow = mode === 'to' || mode === 'both'
    if (Boolean(selectedEdge.markerStart) === hasSourceArrow && Boolean(selectedEdge.markerEnd) === hasTargetArrow)
      return

    const markerStart = hasSourceArrow
      ? { type: MarkerType.ArrowClosed }
      : undefined
    const markerEnd = hasTargetArrow
      ? { type: MarkerType.ArrowClosed }
      : undefined
    recordHistory()
    setEdges(current => current.map(edge => edge.id === selectedEdge.id
      ? {
          ...edge,
          markerStart,
          markerEnd,
        }
      : edge))
  }, [recordHistory, selectedEdge, setEdges])

  const selectionToolbar = useMemo(() => {
    if (!selectedNodes.length && !selectedEdges.length)
      return null
    const arrowOption = EDGE_ARROW_OPTIONS.find(option => option.value === (selectedEdgeArrowMode ?? 'none')) ?? EDGE_ARROW_OPTIONS[0]
    return (
      <>
        {hasSelectedCard && <button type="button" className={WHITEBOARD_TOOL_CLASS} title="将选中卡片分组" aria-label="将选中卡片分组" onClick={groupSelection}><BoxSelect size={16} /></button>}
        {expandableCardId && (
          <button
            type="button"
            className={WHITEBOARD_TOOL_CLASS}
            title="放大卡片编辑区"
            aria-label="放大卡片编辑区"
            data-whiteboard-expand-card={expandableCardId}
            onMouseDown={event => event.preventDefault()}
            onClick={() => expandCard(expandableCardId)}
          >
            <Maximize2 size={16} />
          </button>
        )}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title="颜色" aria-label="选择颜色">
              <Palette size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={4} className="z-50 rounded-xl border border-panel-border bg-panel p-2 shadow-pb-float">
              <div className="grid grid-cols-3 gap-1">
                {WHITEBOARD_COLORS.map(color => (
                  <DropdownMenu.Item
                    key={color.id}
                    className="grid size-8 cursor-pointer place-items-center rounded-md outline-none data-highlighted:bg-hover"
                    title={color.name}
                    aria-label={color.name}
                    onSelect={() => updateSelectedColor(color.id)}
                  >
                    <span className={WHITEBOARD_COLOR_CLASS} style={{ backgroundColor: color.value }} />
                  </DropdownMenu.Item>
                ))}
                <DropdownMenu.Item
                  className="grid size-8 cursor-pointer place-items-center rounded-md outline-none data-highlighted:bg-hover"
                  title="清除颜色"
                  aria-label="清除颜色"
                  onSelect={() => updateSelectedColor(undefined)}
                >
                  <span className={WHITEBOARD_COLOR_CLEAR_CLASS} />
                </DropdownMenu.Item>
              </div>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {selectedNodes.length > 0 && (
          <Select
            value={selectedBorderValue}
            options={BORDER_STYLE_OPTIONS}
            ariaLabel={`边框样式：${BORDER_STYLE_OPTIONS.find(option => option.value === selectedBorderStyle)?.label ?? '混合边框'}`}
            trigger={(
              <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`边框样式：${BORDER_STYLE_OPTIONS.find(option => option.value === selectedBorderStyle)?.label ?? '混合边框'}`}>
                {selectedBorderStyle === 'none'
                  ? <SquareSlash size={16} />
                  : selectedBorderStyle === 'solid'
                    ? <Square size={16} />
                    : <SquareDashed size={16} />}
              </button>
            )}
            contentClassName="min-w-36"
            onChange={updateSelectedBorderStyle}
          />
        )}
        {alignmentSelection && (
          <Select
            value=""
            options={CARD_ALIGNMENT_OPTIONS}
            ariaLabel="卡片对齐"
            trigger={(
              <button type="button" className={WHITEBOARD_TOOL_CLASS} title="卡片对齐">
                <AlignHorizontalJustifyCenter size={16} />
              </button>
            )}
            contentClassName="min-w-36"
            onChange={alignSelectedCards}
          />
        )}
        {selectedEdge && (
          <>
            <span className="mx-0.5 h-5 w-px bg-hairline" />
            {editingEdgeId !== selectedEdge.id && (
              <input
                className="h-7 w-32 rounded-md border border-hairline bg-panel px-2 text-xs text-text outline-none focus:border-accent"
                aria-label="连线标签"
                placeholder="连线标签"
                value={typeof selectedEdge.label === 'string'
                  ? selectedEdge.label
                  : ''}
                onFocus={recordHistory}
                onChange={(event) => {
                  const label = event.currentTarget.value
                  setEdges(current => current.map(edge => edge.id === selectedEdge.id
                    ? { ...edge, label }
                    : edge))
                }}
              />
            )}
            <Select
              value={selectedEdgeArrowMode ?? 'none'}
              options={EDGE_ARROW_OPTIONS}
              ariaLabel={`箭头方向：${arrowOption.label}`}
              contentClassName="min-w-36"
              trigger={(
                <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`箭头方向：${arrowOption.label}`}>
                  {arrowOption.mark}
                </button>
              )}
              onChange={updateSelectedEdgeArrowMode}
            />
          </>
        )}
        <button type="button" className={`${WHITEBOARD_TOOL_CLASS} text-danger-text`} title="删除选中内容" aria-label="删除选中内容" onClick={handleDeleteSelection}><Trash2 size={16} /></button>
      </>
    )
  }, [
    editingEdgeId,
    expandableCardId,
    expandCard,
    alignmentSelection,
    alignSelectedCards,
    groupSelection,
    hasSelectedCard,
    handleDeleteSelection,
    recordHistory,
    selectedEdge,
    selectedEdgeArrowMode,
    selectedEdges.length,
    selectedBorderValue,
    selectedBorderStyle,
    selectedNodes.length,
    setEdges,
    updateSelectedEdgeArrowMode,
    updateSelectedBorderStyle,
    updateSelectedColor,
  ])
  const selectionToolbarEdgeId = selectedNodes.length
    ? null
    : selectedEdges[0]?.id ?? null
  const selectionToolbarContext = useMemo<WhiteboardSelectionToolbarContextValue>(() => ({
    edgeId: selectionToolbarEdgeId,
    content: selectionToolbar,
    hostRef,
  }), [selectionToolbar, selectionToolbarEdgeId])

  return (
    <div
      ref={hostRef}
      tabIndex={0}
      className="pb-whiteboard relative isolate h-full min-h-0 min-w-0 overflow-hidden bg-win outline-none"
      onKeyDownCapture={(event) => {
        if (expandedCardId)
          return
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !searchOpen)
          setActiveCardId(null)
      }}
      onKeyDown={handleKeyDown}
      onPointerMove={(event) => {
        const target = event.target
        lastPointerPositionRef.current = target instanceof Element && target.closest('.react-flow')
          ? { x: event.clientX, y: event.clientY }
          : null
      }}
      onPointerLeave={() => {
        lastPointerPositionRef.current = null
      }}
      onCopy={(event) => {
        if (expandedCardId)
          return
        const target = event.target
        const isEditableTarget = target instanceof Element
          && target.closest('input, textarea, [contenteditable="true"], [role="textbox"]')
        if (isEditableTarget || window.getSelection()?.toString())
          return
        const clipboardNodes = collectClipboardNodes(nodes)
        if (!clipboardNodes.length)
          return
        const ids = new Set(clipboardNodes.map(node => node.id))
        const clipboardEdges = edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))
        event.clipboardData.setData('text/html', createClipboardHtml(clipboardNodes, clipboardEdges, nodes))
        event.clipboardData.setData('text/plain', getClipboardPlainText(clipboardNodes))
        event.preventDefault()
      }}
      onPaste={(event) => {
        if (expandedCardId)
          return
        const target = event.target
        const isEditableTarget = target instanceof Element
          && target.closest('input, textarea, [contenteditable="true"], [role="textbox"]')
        const isWhiteboardTarget = target === hostRef.current
          || (target instanceof Element && !!hostRef.current?.contains(target))
        const isCanvasTarget = target === hostRef.current
          || (target instanceof Element && target.closest('.react-flow'))
        if (isEditableTarget || !isWhiteboardTarget)
          return

        let snapshot: CanvasSnapshot | null = null
        try {
          snapshot = parseClipboardHtml(event.clipboardData.getData('text/html'))
        }
        catch (error) {
          logger().warn('[canvas] 无法读取白板节点剪贴板', error)
        }
        const image = !snapshot && isCanvasTarget
          ? Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'))
          : undefined
        if (snapshot || image) {
          const rect = hostRef.current?.getBoundingClientRect()
          if (!rect)
            return
          const pointer = lastPointerPositionRef.current ?? {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          }
          event.preventDefault()
          const point = screenToFlowPosition(pointer, { snapToGrid: false })
          if (snapshot)
            pasteClipboardSnapshot(snapshot, point)
          else if (image)
            void pasteImage(image, point)
          return
        }

        if (!isCanvasTarget || selectedNodes.length || selectedEdges.length)
          return

        const text = event.clipboardData.getData('text/plain')
        if (!text.trim())
          return

        const rect = hostRef.current?.getBoundingClientRect()
        if (!rect)
          return

        event.preventDefault()
        const point = screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        })
        addTextAt(point.x, point.y, text)
      }}
      onClick={() => contextMenu && setContextMenu(null)}
      onDoubleClick={(event) => {
        const target = event.target
        if (!(target instanceof Element && target.matches('.react-flow__pane')))
          return
        const point = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        addTextAt(point.x, point.y)
      }}
    >
      <WhiteboardSelectionToolbarContext value={selectionToolbarContext}>
        <WhiteboardActionsContext value={actions}>
          <ReactFlow<WhiteboardNode, WhiteboardEdge>
            nodes={visibleNodes}
            edges={visibleEdges}
            onlyRenderVisibleElements={!preserveEditingCard}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={handleNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={connection => createEdge(connection)}
            onNodeClick={(event, node) => {
              setActiveCardId(node.type === 'text' && !event.ctrlKey && !event.shiftKey
                ? node.id
                : null)
            }}
            onEdgeClick={() => setActiveCardId(null)}
            onEdgeDoubleClick={(event, edge) => {
              event.stopPropagation()
              setActiveCardId(null)
              setEditingEdgeId(edge.id)
            }}
            edgesReconnectable={false}
            connectionRadius={20 / viewport.zoom}
            onConnectStart={(_, params: OnConnectStartParams) => {
              connectStartRef.current = params.nodeId
                ? { nodeId: params.nodeId, side: params.handleId }
                : null
            }}
            onConnectEnd={handleConnectEnd}
            connectionMode={ConnectionMode.Loose}
            connectionLineType={canvasLineType === 'straight'
              ? ConnectionLineType.Straight
              : canvasLineType === 'orthogonal'
                ? ConnectionLineType.Step
                : ConnectionLineType.Bezier}
            snapToGrid={snapToGrid}
            snapGrid={SNAP_GRID}
            isValidConnection={connection => connection.source !== connection.target}
            onNodeDragStart={startNodeDrag}
            onSelectionStart={() => setActiveCardId(null)}
            onSelectionDragStart={() => {
              setSearchOpen(false)
              if (!dragHistoryRef.current) {
                recordHistory()
                dragHistoryRef.current = true
              }
            }}
            onSelectionDragStop={() => {
              dragHistoryRef.current = false
            }}
            onNodeDragStop={reparentAfterDrag}
            onMoveStart={() => {
              const focused = document.activeElement
              if (focused instanceof HTMLElement && focused.matches('.react-flow input, .react-flow [contenteditable="true"]'))
                focused.blur()
            }}
            onMove={scheduleAlignmentPreview}
            onMoveEnd={(_, nextViewport) => onViewportChange(nextViewport)}
            onPaneContextMenu={(event) => {
              event.preventDefault()
              const point = screenToFlowPosition({ x: event.clientX, y: event.clientY })
              const rect = hostRef.current?.getBoundingClientRect()
              setContextMenu({
                x: event.clientX - (rect?.left ?? 0),
                y: event.clientY - (rect?.top ?? 0),
                canvasX: point.x,
                canvasY: point.y,
              })
            }}
            onPaneClick={() => {
              hostRef.current?.focus({ preventScroll: true })
              setActiveCardId(null)
              setContextMenu(null)
              setSearchOpen(false)
            }}
            defaultViewport={viewport}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            panOnDrag={[2]}
            panActivationKeyCode="Space"
            selectionOnDrag
            selectionMode={SelectionMode.Partial}
            selectionKeyCode="Shift"
            multiSelectionKeyCode={['Control', 'Meta']}
            zoomOnScroll
            zoomOnPinch
            zoomOnDoubleClick={false}
            deleteKeyCode={null}
            connectOnClick={false}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            proOptions={FLOW_PRO_OPTIONS}
            className="bg-transparent"
          >
            {canvasBackground !== 'none' && (
              <Background
                variant={canvasBackground === 'dots'
                  ? BackgroundVariant.Dots
                  : BackgroundVariant.Lines}
                gap={GRID_GAP}
                size={canvasBackground === 'dots'
                  ? GRID_DOT_SIZE
                  : 1}
                offset={canvasBackground === 'dots'
                  ? (GRID_DOT_SIZE - GRID_GAP) / 2
                  : 0}
                color={snapToGrid
                  ? 'color-mix(in srgb, var(--color-accent) 35%, var(--color-graph-edge-hi))'
                  : 'var(--color-graph-edge-hi)'}
                style={canvasBackground === 'grid'
                  ? { opacity: 0.35 }
                  : undefined}
              />
            )}
            {alignmentPreview && <WhiteboardAlignmentGuides alignment={alignmentPreview} />}
            {resizeAlignmentPreview && (resizeAlignmentPreview.alignment.x || resizeAlignmentPreview.alignment.y) && (
              <WhiteboardAlignmentGuides alignment={resizeAlignmentPreview.alignment} />
            )}
            {resizeAlignmentPreview && resizeAlignmentPreview.dimensions.length > 0 && (
              <WhiteboardResizeGuides guides={resizeAlignmentPreview.dimensions} />
            )}
          </ReactFlow>
        </WhiteboardActionsContext>
      </WhiteboardSelectionToolbarContext>
      {selectedNodes.length > 0 && selectionToolbar && (
        <FloatingSelectionToolbar hostRef={hostRef} nodeIds={selectedNodes.map(node => node.id)}>
          {selectionToolbar}
        </FloatingSelectionToolbar>
      )}

      <div className="absolute top-3 left-3 z-10 flex items-center gap-1 rounded-xl border border-hairline bg-panel/95 p-1 shadow-pb-float">
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title="新建文本卡片"
          aria-label="新建文本卡片"
          onClick={() => {
            const rect = hostRef.current?.getBoundingClientRect()
            if (rect) {
              const point = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
              addTextAt(point.x, point.y)
            }
          }}
        >
          <FilePlus2 size={16} />
        </button>
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="新建分组" aria-label="新建分组" onClick={groupSelection}><FolderPlus size={16} /></button>
        <span className="mx-0.5 h-5 w-px bg-hairline" />
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="撤销（Ctrl+Z）" aria-label="撤销" disabled={!canUndo} onClick={undo}><Undo2 size={16} /></button>
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="重做（Ctrl+Y）" aria-label="重做" disabled={!canRedo} onClick={redo}><Redo2 size={16} /></button>
        <span className="mx-0.5 h-5 w-px bg-hairline" />
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title={snapToGrid ? '网格吸附已开启' : '网格吸附已关闭'}
          aria-label="吸附到网格"
          aria-pressed={snapToGrid}
          onClick={() => {
            const next = !snapToGrid
            setSnapToGrid(next)
            writeBooleanPreference(`${viewportKey}:grid`, next)
          }}
        >
          <Grid3X3 size={16} />
        </button>
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title={snapToObjects ? '卡片对齐吸附已开启' : '卡片对齐吸附已关闭'}
          aria-label="卡片对齐吸附"
          aria-pressed={snapToObjects}
          onClick={() => {
            const next = !snapToObjects
            setSnapToObjects(next)
            if (!next)
              clearAlignmentDrag()
            writeBooleanPreference(`${viewportKey}:objects`, next)
          }}
        >
          <Magnet size={16} />
        </button>
        <span className="mx-0.5 h-5 w-px bg-hairline" />
        <Select
          value={canvasBackground}
          options={CANVAS_BACKGROUND_OPTIONS}
          ariaLabel={`画布背景：${canvasBackgroundOption.label}`}
          contentClassName="min-w-32"
          trigger={(
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`画布背景：${canvasBackgroundOption.label}`}>
              {canvasBackgroundOption.mark}
            </button>
          )}
          onChange={updateCanvasBackground}
        />
        <Select
          value={canvasLineType}
          options={CANVAS_LINE_OPTIONS}
          ariaLabel={`连线样式：${canvasLineOption.label}`}
          contentClassName="min-w-32"
          trigger={(
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`连线样式：${canvasLineOption.label}`}>
              {canvasLineOption.mark}
            </button>
          )}
          onChange={updateCanvasLineType}
        />
      </div>

      <div className="absolute top-3 right-3 z-10 rounded-xl border border-hairline bg-panel/95 p-1 shadow-pb-float">
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title="搜索卡片和分组（Ctrl+F）"
          aria-label="搜索卡片和分组"
          aria-expanded={searchOpen}
          aria-pressed={searchOpen}
          onClick={() => searchOpen
            ? closeSearch()
            : setSearchOpen(true)}
        >
          <Search size={16} />
        </button>
      </div>
      {searchOpen && <WhiteboardSearch nodes={nodes} inputRef={searchInputRef} onPick={jumpToSearchResult} onClose={closeSearch} />}

      {nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-faint">
          双击画布或点击左上角添加文本卡片；拖动卡片边缘可创建连线和新卡片
        </div>
      )}

      {contextMenu && (
        <div className="absolute z-20 min-w-44 rounded-lg border border-hairline bg-panel p-1 shadow-pb-float" style={{ left: contextMenu.x, top: contextMenu.y }} onClick={event => event.stopPropagation()}>
          <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} onClick={() => addTextAt(contextMenu.canvasX, contextMenu.canvasY)}>
            <FilePlus2 size={15} />
            新建文本卡片
          </button>
          <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} onClick={() => addGroupAt(contextMenu.canvasX, contextMenu.canvasY)}>
            <FolderPlus size={15} />
            新建分组
          </button>
        </div>
      )}

      <WhiteboardZoomControls canFitAll={nodes.length > 0} canFitSelection={selectedNodes.length > 0 || selectedEdges.length > 0} onFitSelection={fitSelection} />
    </div>
  )
}
