import { createContext, type ReactNode, type RefObject } from 'react'
import { type WhiteboardActions } from './types'

export const WhiteboardActionsContext = createContext<WhiteboardActions | null>(null)

/**
 * @description 选区工具条在节点和连线渲染器之间共享的定位信息。
 */
export interface WhiteboardSelectionToolbarContextValue {
  edgeId: string | null
  content: ReactNode
  hostRef: RefObject<HTMLDivElement | null>
}

export const WhiteboardSelectionToolbarContext = createContext<WhiteboardSelectionToolbarContextValue | null>(null)
