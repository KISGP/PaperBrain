import { MAX_ZOOM, MIN_ZOOM, WHITEBOARD_TOOL_CLASS } from '@renderer/features/whiteboard/lib/constants'
import { type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { useReactFlow, useViewportStore } from '@xyflow/react'
import { Focus, Minus, Plus, Scan } from 'lucide-react'

export function WhiteboardZoomControls({ canFitAll, canFitSelection, onFitSelection }: { canFitAll: boolean, canFitSelection: boolean, onFitSelection: () => void }) {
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
