import { type Connection, type Edge, type Node, type OnEdgesChange, type OnNodesChange, type ResizeDragEvent, type ResizeParamsWithDirection, type Viewport, type XYPosition } from '@xyflow/react'
import { type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { type ALIGNMENT_ANCHORS, type SIDE_NAMES } from './lib/constants'

/**
 * @description JSON Canvas 节点在画布上的状态。
 */
export interface WhiteboardNodeData extends Record<string, unknown> {
  text: string
  file?: string
  label: string
  color?: string
  borderStyle?: BorderStyle
}

export type BorderStyle = 'none' | 'solid' | 'dashed'
export type CanvasBackgroundStyle = 'dots' | 'grid' | 'none'
export type CanvasLineType = 'curve' | 'straight' | 'orthogonal'

/**
 * @description 白板节点和连线的编辑动作。
 */
export interface WhiteboardActions {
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
export type WhiteboardNode = Node<WhiteboardNodeData, 'text' | 'file' | 'group'>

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
export type WhiteboardEdge = Edge<WhiteboardEdgeData>

/**
 * @description 符合 JSON Canvas 规范的附件文档。
 */
export interface CanvasDocument {
  nodes: Array<Record<string, unknown>>
  edges: Array<Record<string, unknown>>
}

/**
 * @description 白板剪贴板携带的画布数据与节点父子关系。
 */
export interface WhiteboardClipboardPayload {
  version: 1
  document: CanvasDocument
  parents: Array<{ id: string, parentId: string }>
}

/**
 * @description 白板组件的附件标识。
 */
export interface WhiteboardProps {
  paperId: string
  fileName: string
}

export interface CanvasSnapshot {
  nodes: WhiteboardNode[]
  edges: WhiteboardEdge[]
}

/**
 * @description 尚未提交到白板节点的卡片 Markdown 草稿。
 */
export interface WhiteboardTextDraft {
  id: string
  text: string
  revision: number
}

export interface ContextMenuState {
  x: number
  y: number
  canvasX: number
  canvasY: number
}

/**
 * @description 一个轴上的卡片对齐线及其在另一轴上的范围。
 */
export interface AlignmentGuide {
  coordinate: number
  from: number
  to: number
  anchor: typeof ALIGNMENT_ANCHORS[number]
}

/**
 * @description 卡片吸附后的画布位置及命中的对齐线。
 */
export interface CardAlignment {
  position: XYPosition
  x?: AlignmentGuide
  y?: AlignmentGuide
}

/**
 * @description 拖动中应用在画布上的卡片吸附位置和对齐线。
 */
export interface AlignmentPreview extends CardAlignment {
  nodeId: string
  parentOrigin: XYPosition
}

export interface ResizeAlignmentTarget {
  coordinate: number
  from: number
  to: number
}

export interface ResizeAlignmentTargets {
  xEdges: ResizeAlignmentTarget[]
  yEdges: ResizeAlignmentTarget[]
  widths: ResizeAlignmentTarget[]
  heights: ResizeAlignmentTarget[]
}

export interface ResizeHandleSides {
  x: 'left' | 'right' | null
  y: 'top' | 'bottom' | null
}

export interface ResizeSession {
  nodeId: string
  parentOrigin: XYPosition
  start: ResizeStartParams
  startPointer: XYPosition
  handle: ResizeHandleSides
  targets: ResizeAlignmentTargets
}

export interface ResizeStartParams {
  x: number
  y: number
  width: number
  height: number
}

export interface ResizeDimensionGuide {
  axis: AlignmentAxis
  coordinate: number
  from: number
  to: number
  value: number
}

export interface ResizeAlignmentPreview {
  nodeId: string
  alignment: CardAlignment
  dimensions: ResizeDimensionGuide[]
}

export interface ResizeNodeOverride {
  nodeId: string
  x: number
  y: number
  width: number
  height: number
}

export interface AlignmentBounds {
  origin: XYPosition
  size: XYPosition
}

export type AlignmentAxis = keyof XYPosition
export type AlignmentTargets = Record<AlignmentAxis, AlignmentGuide[][]>

/**
 * @description 卡片拖动时鼠标到卡片左上角的画布坐标偏移。
 */
export interface AlignmentDrag {
  nodeId: string
  parentOrigin: XYPosition
  offset: XYPosition
  point: XYPosition
  size: XYPosition
  targets: AlignmentTargets
}
export type CanvasSide = typeof SIDE_NAMES[number]

export interface WhiteboardCanvasProps {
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
