import { type BorderStyle, type WhiteboardNode } from '@renderer/features/whiteboard/types'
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
export const WHITEBOARD_TOOL_CLASS = 'inline-flex size-8 items-center justify-center rounded-[0.45rem] border-0 bg-transparent text-muted cursor-pointer hover:bg-hover hover:text-text aria-pressed:bg-[color-mix(in_srgb,var(--color-accent)_14%,var(--color-panel))] aria-pressed:text-accent focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-1 disabled:cursor-default disabled:opacity-40'
export const WHITEBOARD_MENU_ITEM_CLASS = 'flex h-8 w-full items-center gap-[0.55rem] rounded-[0.4rem] border-0 bg-transparent px-[0.55rem] text-left text-[0.8rem] text-text cursor-pointer hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-1'
export const WHITEBOARD_COLOR_CLASS = 'size-[1.05rem] rounded-full border border-[color-mix(in_srgb,var(--color-text)_18%,transparent)] cursor-pointer hover:outline-2 hover:outline-accent-line hover:outline-offset-2'
export const WHITEBOARD_COLOR_CLEAR_CLASS = 'size-[0.85rem] rounded-full border border-muted bg-[linear-gradient(135deg,transparent_45%,var(--color-danger-text)_46%,var(--color-danger-text)_54%,transparent_55%)]'
export const WHITEBOARD_MARKDOWN_CLASS = [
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
export const WHITEBOARD_COLORS = [
  { id: '1', name: '红色', value: '#f28b82' },
  { id: '2', name: '橙色', value: '#fbbc04' },
  { id: '3', name: '黄色', value: '#fff475' },
  { id: '4', name: '绿色', value: '#ccff90' },
  { id: '5', name: '青色', value: '#a7ffeb' },
  { id: '6', name: '紫色', value: '#d7aefb' },
] as const
export const SIDE_NAMES = ['left', 'right', 'top', 'bottom'] as const
