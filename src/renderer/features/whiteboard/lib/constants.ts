import { type BorderStyle, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { constants as skin } from '@renderer/themes/parts/whiteboard'
import { type DefaultEdgeOptions, MarkerType } from '@xyflow/react'

export const AUTOSAVE_MS = 800
export const MAX_SAVE_RETRY_MS = 30_000
export const SAVE_ERROR_TOAST_ID = 'whiteboard-save-failed'
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 4
export const GRID_GAP = 24
export const GRID_DOT_SIZE = 2
export const SNAP_GRID: [number, number] = [GRID_GAP, GRID_GAP]
export const CARD_SNAP_DISTANCE = 12
export const CARD_SNAP_NEIGHBOR_DISTANCE = 120
export const CARD_SUMMARY_MAX_ZOOM = 0.35
export const SEARCH_RESULT_LIMIT = 30
export const ALIGNMENT_AXES = ['x', 'y'] as const
export const ALIGNMENT_ANCHORS = [0.5, 0, 1] as const
export const GROUP_HORIZONTAL_INSET = 32
export const WHITEBOARD_CLIPBOARD_ATTRIBUTE = 'data-paperbrain-whiteboard'
export const WHITEBOARD_CLIPBOARD_MAX_LENGTH = 5_000_000
export const DEFAULT_TEXT_SIZE = { width: 320, height: 190 }
export const DEFAULT_GROUP_SIZE = { width: 520, height: 360 }
/**
 * @description 优先使用已保存的边框样式，缺省时按节点类型选择。
 */
export function defaultBorderStyle(node: WhiteboardNode): BorderStyle {
  if (node.data.borderStyle)
    return node.data.borderStyle
  if (node.type === 'file')
    return 'none'
  return node.type === 'group'
    ? 'dashed'
    : 'solid'
}

export const MIN_TEXT_WIDTH = 180
export const MIN_TEXT_HEIGHT = 100
export const DEFAULT_EDGE_OPTIONS: DefaultEdgeOptions = {
  type: 'default',
  markerEnd: { type: MarkerType.ArrowClosed },
}
export const FLOW_PRO_OPTIONS = { hideAttribution: true }
export const WHITEBOARD_TOOL_CLASS = `inline-flex items-center justify-center cursor-pointer disabled:cursor-default ${skin.WHITEBOARDTOOLCLASS}`
export const WHITEBOARD_MENU_ITEM_CLASS = `flex h-8 w-full items-center text-left cursor-pointer ${skin.WHITEBOARDMENUITEMCLASS}`
export const WHITEBOARD_COLOR_CLASS = `cursor-pointer ${skin.WHITEBOARDCOLORCLASS}`
export const WHITEBOARD_COLOR_CLEAR_CLASS = skin.WHITEBOARDCOLORCLEARCLASS
export const WHITEBOARD_MARKDOWN_CLASS = [
  skin.WHITEBOARDMARKDOWNCLASS,
  skin.WHITEBOARDMARKDOWNCLASS2,
  skin.WHITEBOARDMARKDOWNCLASS3,
  skin.WHITEBOARDMARKDOWNCLASS4,
  skin.WHITEBOARDMARKDOWNCLASS5,
  skin.WHITEBOARDMARKDOWNCLASS6,
  skin.WHITEBOARDMARKDOWNCLASS7,
  `[&_ul]:list-disc [&_ol]:list-decimal ${skin.WHITEBOARDMARKDOWNCLASS8}`,
  skin.WHITEBOARDMARKDOWNCLASS9,
  `[&_pre]:overflow-auto ${skin.WHITEBOARDMARKDOWNCLASS10}`,
  skin.WHITEBOARDMARKDOWNCLASS11,
  skin.WHITEBOARDMARKDOWNCLASS12,
  skin.WHITEBOARDMARKDOWNCLASS13,
  skin.WHITEBOARDMARKDOWNCLASS14,
].join(' ')
export const WHITEBOARD_COLORS = [
  { id: '1', name: '红色', value: '#f28b82' },
  { id: '2', name: '橙色', value: '#fbbc04' },
  { id: '3', name: '黄色', value: '#fff475' },
  { id: '4', name: '绿色', value: '#ccff90' },
  { id: '5', name: '青色', value: '#a7ffeb' },
  { id: '6', name: '紫色', value: '#d7aefb' },
] as const
export const SIDE_NAMES = ['left', 'right', 'top', 'bottom'] as const
