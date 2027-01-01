import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import { MAX_ZOOM, MIN_ZOOM, WHITEBOARD_TOOL_CLASS } from '@renderer/features/whiteboard/lib/constants'
import { type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { WhiteboardZoomControls as skin } from '@renderer/themes/parts/whiteboard'
import Surface from '@renderer/themes/Surface'
import { useReactFlow, useViewportStore } from '@xyflow/react'
import { Focus, Minus, Plus, Scan } from 'lucide-react'

export function WhiteboardZoomControls({ canFitAll, canFitSelection, onFitSelection }: { canFitAll: boolean, canFitSelection: boolean, onFitSelection: () => void }) {
  const zoom = useViewportStore(state => state.transform[2])
  const { zoomIn, zoomOut, fitView } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  return (
    <ButtonGroup aria-label="画布缩放" className="canvas-tools absolute right-3 bottom-3 z-10">
      <Surface variant="toolbar" />
      <button type="button" className={cn('group-icon', WHITEBOARD_TOOL_CLASS)} title="缩小画布" aria-label="缩小画布" disabled={zoom <= MIN_ZOOM} onClick={() => void zoomOut()}><Minus size={15} /></button>
      <output className={cn('min-w-14 text-center', skin.output)} aria-label={`当前缩放 ${Math.round(zoom * 100)}%`}>
        {Math.round(zoom * 100)}
        %
      </output>
      <button type="button" className={cn('group-icon', WHITEBOARD_TOOL_CLASS)} title="放大画布" aria-label="放大画布" disabled={zoom >= MAX_ZOOM} onClick={() => void zoomIn()}><Plus size={15} /></button>
      <span className={cn('h-5 w-px', skin.spanBgHairline)} />
      <button type="button" className={cn('group-icon', WHITEBOARD_TOOL_CLASS)} title="缩放到选中内容" aria-label="缩放到选中内容" disabled={!canFitSelection} onClick={onFitSelection}><Focus size={16} /></button>
      <button type="button" className={cn('group-icon', WHITEBOARD_TOOL_CLASS)} title="总览全部内容" aria-label="总览全部内容" disabled={!canFitAll} onClick={() => void fitView({ padding: 0.16, includeHiddenNodes: true })}><Scan size={16} /></button>
    </ButtonGroup>
  )
}
