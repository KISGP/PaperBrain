import { WhiteboardActionsContext, WhiteboardSelectionToolbarContext } from '@renderer/features/whiteboard/context'
import { colorValue } from '@renderer/features/whiteboard/lib/colors'
import { getCardAtPointer, getCardHandlePoint, getHandlePosition, getNearestCardSide } from '@renderer/features/whiteboard/lib/geometry'
import { type CanvasSide, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { BaseEdge, type EdgeProps, getBezierPath, getSmoothStepPath, getStraightPath, useReactFlow, type XYPosition } from '@xyflow/react'
import { use, useCallback, useEffect, useRef, useState } from 'react'
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar'

/**
 * @description 从连线拖起时的指针与待移动端点。
 */
interface EdgeDrag {
  pointerId: number
  start: XYPosition
  endpoint: 'source' | 'target'
}

export function WhiteboardEdgeView({ id, data, label, markerStart, markerEnd, selected, source, sourceHandleId, sourceX, sourceY, sourcePosition, target, targetHandleId, targetX, targetY, targetPosition, style }: EdgeProps<WhiteboardEdge>) {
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

export function WhiteboardEdgeLabelInput({ id, label, onCommit, onCancel }: {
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
