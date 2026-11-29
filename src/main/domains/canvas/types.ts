// 画布域元素类型与工具函数（核心规范化算法与类型抽取自 yctimlin/mcp_excalidraw v2.x，MIT License，Copyright (c) yctimlin）。
// 仅收录元素操作链所需子集：类型定义 + id 生成 + 字体名归一 + 元素校验。

/**
 * @description Excalidraw 元素公共字段（本地子集定义，不依赖 @excalidraw 包）。
 */
export interface ExcalidrawElementBase {
  id: string
  type: ExcalidrawElementType
  x: number
  y: number
  width?: number
  height?: number
  angle?: number
  strokeColor?: string
  backgroundColor?: string
  fillStyle?: string
  strokeWidth?: number
  strokeStyle?: string
  roughness?: number
  opacity?: number
  groupIds?: string[]
  frameId?: string | null
  roundness?: {
    type: number
    value?: number
  } | null
  seed?: number
  versionNonce?: number
  isDeleted?: boolean
  locked?: boolean
  link?: string | null
  customData?: Record<string, unknown> | null
  boundElements?: readonly ExcalidrawBoundElement[] | null
  updated?: number
  containerId?: string | null
}

/**
 * @description 文本元素（独立文本或形状的绑定标签）。
 */
export interface ExcalidrawTextElement extends ExcalidrawElementBase {
  type: 'text'
  text: string
  fontSize?: number
  fontFamily?: number
  textAlign?: string
  verticalAlign?: string
  baseline?: number
  lineHeight?: number
}

export interface ExcalidrawRectangleElement extends ExcalidrawElementBase {
  type: 'rectangle'
  width: number
  height: number
}

export interface ExcalidrawEllipseElement extends ExcalidrawElementBase {
  type: 'ellipse'
  width: number
  height: number
}

export interface ExcalidrawDiamondElement extends ExcalidrawElementBase {
  type: 'diamond'
  width: number
  height: number
}

/**
 * @description 箭头元素：points 相对 x/y，start/endBinding 指向被绑定形状。
 */
export interface ExcalidrawArrowElement extends ExcalidrawElementBase {
  type: 'arrow'
  points: readonly [number, number][]
  lastCommittedPoint?: readonly [number, number] | null
  startBinding?: ExcalidrawBinding | null
  endBinding?: ExcalidrawBinding | null
  startArrowhead?: string | null
  endArrowhead?: string | null
}

export interface ExcalidrawLineElement extends ExcalidrawElementBase {
  type: 'line'
  points: readonly [number, number][]
  lastCommittedPoint?: readonly [number, number] | null
  startBinding?: ExcalidrawBinding | null
  endBinding?: ExcalidrawBinding | null
}

export interface ExcalidrawFreedrawElement extends ExcalidrawElementBase {
  type: 'freedraw'
  points: readonly [number, number][]
  pressures?: readonly number[]
  simulatePressure?: boolean
  lastCommittedPoint?: readonly [number, number] | null
}

/**
 * @description 挂在元素 boundElements 上的引用条目（绑定标签或绑定箭头）。
 */
export interface ExcalidrawBoundElement {
  id: string
  type: 'text' | 'arrow'
}

/**
 * @description 箭头端点绑定：elementId 指向形状，focus/gap 定位附着点。
 */
export interface ExcalidrawBinding {
  elementId: string
  focus: number
  gap: number
  fixedPoint?: readonly [number, number] | null
}

export type ExcalidrawElementType = 'rectangle' | 'ellipse' | 'diamond' | 'arrow' | 'text' | 'line' | 'freedraw' | 'image' | 'frame'

/**
 * @description 服务侧元素：真实 Excalidraw 元素 + agent 友好附加字段（label/text、start/end 绑定引用、
 * 服务簿记字段）。展开导出时附加字段被剥离、转换为原生格式（见 core/expandElements）。
 */
export interface ServerElement extends Omit<ExcalidrawElementBase, 'id'> {
  id: string
  type: ExcalidrawElementType
  createdAt?: string
  updatedAt?: string
  version?: number
  syncedAt?: string
  source?: string
  syncTimestamp?: string
  text?: string
  originalText?: string
  fontSize?: number
  fontFamily?: string | number
  /** 形状上的标签文字（agent 友好写法；展开时生成绑定文本元素） */
  label?: {
    text: string
  }
  points?: unknown
  /** 箭头绑定引用（按元素 id 连接；展开时合成原生 startBinding/endBinding） */
  start?: { id: string }
  end?: { id: string }
  /** 原生箭头绑定（编辑器写盘场景直接携带；agent 创建的箭头只有 start/end 引用） */
  startBinding?: ExcalidrawBinding | null
  endBinding?: ExcalidrawBinding | null
}

/**
 * @description 生成元素 id（时间戳 + 随机串，36 进制）。
 */
export function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2)
}

/**
 * @description 字体名归一：字符串名（virgil/helvetica/cascadia…）映射为 Excalidraw 的数字枚举。
 * 数字原样返回，未知名字返回 undefined（展开时回退默认）。
 */
export function normalizeFontFamily(fontFamily: string | number | undefined): number | undefined {
  if (fontFamily === undefined)
    return undefined
  if (typeof fontFamily === 'number')
    return fontFamily
  const map: Record<string, number> = {
    'virgil': 1,
    'hand': 1,
    'handwritten': 1,
    'helvetica': 2,
    'sans': 2,
    'sans-serif': 2,
    'cascadia': 3,
    'mono': 3,
    'monospace': 3,
    'excalifont': 5,
    'nunito': 6,
    'lilita': 7,
    'lilita one': 7,
    'comic shanns': 8,
    'comic': 8,
    '1': 1,
    '2': 2,
    '3': 3,
    '5': 5,
    '6': 6,
    '7': 7,
    '8': 8,
  }
  return map[fontFamily.toLowerCase()]
}
