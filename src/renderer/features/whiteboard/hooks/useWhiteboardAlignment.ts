import { getCardAlignment, getDragPoint, indexAlignmentTargets, withCardAlignment } from '@renderer/features/whiteboard/lib/alignment'
import { getAbsolutePosition, getNodeSize } from '@renderer/features/whiteboard/lib/geometry'
import { type AlignmentBounds, type AlignmentDrag, type AlignmentPreview, type WhiteboardCanvasProps, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { type OnNodeDrag, useReactFlow, type XYPosition } from '@xyflow/react'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

/**
 * @description 计算拖动吸附预览，并在松开时更新卡片分组。
 */
export function useWhiteboardAlignment(setNodes: WhiteboardCanvasProps['setNodes'], recordHistory: () => void, snapToObjects: boolean, setSearchOpen: (open: boolean) => void) {
  const { screenToFlowPosition, getNodes, getZoom } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const [alignmentPreview, setAlignmentPreview] = useState<AlignmentPreview | null>(null)
  const dragHistoryRef = useRef(false)
  const alignmentDragRef = useRef<AlignmentDrag | null>(null)
  const alignmentFrameRef = useRef<number | null>(null)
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
    setSearchOpen,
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

  return {
    alignmentPreview,
    dragHistoryRef,
    startNodeDrag,
    reparentAfterDrag,
    clearAlignmentDrag,
    scheduleAlignmentPreview,
  }
}
