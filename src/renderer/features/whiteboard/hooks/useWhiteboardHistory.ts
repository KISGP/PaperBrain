import { type CanvasSnapshot, type WhiteboardCanvasProps, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { type RefObject, useCallback, useReducer, useRef } from 'react'

/**
 * @description 保存编辑前的节点和连线快照，支持撤销和重做。
 */
export function useWhiteboardHistory(nodesRef: RefObject<WhiteboardNode[]>, edgesRef: RefObject<WhiteboardEdge[]>, setNodes: WhiteboardCanvasProps['setNodes'], setEdges: WhiteboardCanvasProps['setEdges']) {
  const [, refreshHistory] = useReducer((version: number) => version + 1, 0)
  const undoRef = useRef<CanvasSnapshot[]>([])
  const redoRef = useRef<CanvasSnapshot[]>([])
  const recordHistory = useCallback(() => {
    undoRef.current = [
      ...undoRef.current.slice(-99),
      { nodes: nodesRef.current, edges: edgesRef.current },
    ]
    redoRef.current = []
    refreshHistory()
  }, [edgesRef, nodesRef])

  const undo = useCallback(() => {
    const previous = undoRef.current.pop()
    if (!previous)
      return
    redoRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current })
    nodesRef.current = previous.nodes
    edgesRef.current = previous.edges
    setNodes(previous.nodes)
    setEdges(previous.edges)
    refreshHistory()
  }, [edgesRef, nodesRef, setEdges, setNodes])

  const redo = useCallback(() => {
    const next = redoRef.current.pop()
    if (!next)
      return
    undoRef.current.push({ nodes: nodesRef.current, edges: edgesRef.current })
    nodesRef.current = next.nodes
    edgesRef.current = next.edges
    setNodes(next.nodes)
    setEdges(next.edges)
    refreshHistory()
  }, [edgesRef, nodesRef, setEdges, setNodes])
  const clearHistory = useCallback(() => {
    undoRef.current = []
    redoRef.current = []
  }, [])
  const canUndo = undoRef.current.length > 0
  const canRedo = redoRef.current.length > 0

  return {
    recordHistory,
    undo,
    redo,
    canUndo,
    canRedo,
    clearHistory,
  }
}
