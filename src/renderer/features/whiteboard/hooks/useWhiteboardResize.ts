import { getDragPoint, getResizeAlignment, getResizeHandleSides, indexResizeTargets } from '@renderer/features/whiteboard/lib/alignment'
import { MIN_TEXT_HEIGHT, MIN_TEXT_WIDTH } from '@renderer/features/whiteboard/lib/constants'
import { getAbsolutePosition } from '@renderer/features/whiteboard/lib/geometry'
import { type ResizeAlignmentPreview, type ResizeNodeOverride, type ResizeSession, type ResizeStartParams, type WhiteboardCanvasProps, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { NodeChangeset, type OnNodesChange, type ResizeDragEvent, type ResizeParamsWithDirection, useReactFlow } from '@xyflow/react'
import { useCallback, useRef, useState } from 'react'

/**
 * @description 处理卡片缩放吸附和节点尺寸变更。
 */
export function useWhiteboardResize(setNodes: WhiteboardCanvasProps['setNodes'], onNodesChange: WhiteboardCanvasProps['onNodesChange'], recordHistory: () => void, snapToObjects: boolean) {
  const { screenToFlowPosition, getNodes, getZoom } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const [resizeAlignmentPreview, setResizeAlignmentPreview] = useState<ResizeAlignmentPreview | null>(null)
  const resizeSessionRef = useRef<ResizeSession | null>(null)
  const resizeNodeOverrideRef = useRef<ResizeNodeOverride | null>(null)
  const resizeClearFrameRef = useRef<number | null>(null)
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

  return {
    resizeAlignmentPreview,
    handleNodesChange,
    beginResize,
    resizeNode,
    finishResize,
  }
}
