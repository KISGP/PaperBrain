import { type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { FloatingSelectionToolbar as skin } from '@renderer/themes/parts/whiteboard'
import Surface from '@renderer/themes/Surface'
import { useReactFlow, useReactFlowStoreApi, useViewportStore, type XYPosition } from '@xyflow/react'
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface FloatingToolbarPosition {
  left: number
  top: number
  centered: boolean
}

interface FloatingToolbarRect {
  left: number
  top: number
  right: number
  bottom: number
}

function getEdgeToolbarPathSamples(path: string, zoom: number): XYPosition[] {
  if (typeof document === 'undefined')
    return []
  const pathElement = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  pathElement.setAttribute('d', path)
  const length = pathElement.getTotalLength()
  if (!Number.isFinite(length) || length <= 0)
    return []
  const count = Math.min(512, Math.max(24, Math.ceil(length * zoom / 8)))
  return Array.from({ length: count + 1 }, (_, index) => {
    const point = pathElement.getPointAtLength(length * index / count)
    return { x: point.x, y: point.y }
  })
}

function getEdgeToolbarPosition({
  anchor,
  pathSamples,
  toolbarSize,
  hostSize,
  viewportX,
  viewportY,
  zoom,
  nodeRects,
}: {
  anchor: XYPosition
  pathSamples: XYPosition[]
  toolbarSize: { width: number, height: number }
  hostSize: { width: number, height: number }
  viewportX: number
  viewportY: number
  zoom: number
  nodeRects: FloatingToolbarRect[]
}): FloatingToolbarPosition | null {
  if (!toolbarSize.width || !toolbarSize.height || !hostSize.width || !hostSize.height)
    return null

  const flowPoints = pathSamples.length >= 3
    ? pathSamples
    : [anchor]
  const screenPoints = flowPoints.map(point => ({
    x: point.x * zoom + viewportX,
    y: point.y * zoom + viewportY,
  }))
  const padding = 12
  const gap = 14
  const maxLeft = Math.max(padding, hostSize.width - toolbarSize.width - padding)
  const maxTop = Math.max(padding, hostSize.height - toolbarSize.height - padding)
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
  const candidates: Array<{ point: XYPosition, normal: XYPosition, progress: number }> = []

  if (screenPoints.length >= 3) {
    const start = Math.ceil(screenPoints.length * 0.12)
    const end = Math.floor(screenPoints.length * 0.88)
    const stride = Math.max(1, Math.floor((end - start) / 32))
    for (let index = start; index < end; index += stride) {
      const previous = screenPoints[index - 1]
      const next = screenPoints[index + 1]
      const tangentX = next.x - previous.x
      const tangentY = next.y - previous.y
      const tangentLength = Math.hypot(tangentX, tangentY)
      if (!tangentLength)
        continue
      const normal = { x: -tangentY / tangentLength, y: tangentX / tangentLength }
      const progress = index / (screenPoints.length - 1)
      candidates.push(
        { point: screenPoints[index], normal, progress },
        {
          point: screenPoints[index],
          normal: { x: -normal.x, y: -normal.y },
          progress,
        },
      )
    }
  }
  else {
    const point = {
      x: anchor.x * zoom + viewportX,
      y: anchor.y * zoom + viewportY,
    }
    candidates.push(
      {
        point,
        normal: { x: 0, y: -1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 1, y: 0 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 0, y: 1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: -1, y: 0 },
        progress: 0.5,
      },
    )
  }

  if (!candidates.length) {
    const point = {
      x: anchor.x * zoom + viewportX,
      y: anchor.y * zoom + viewportY,
    }
    candidates.push(
      {
        point,
        normal: { x: 0, y: -1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 1, y: 0 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: 0, y: 1 },
        progress: 0.5,
      },
      {
        point,
        normal: { x: -1, y: 0 },
        progress: 0.5,
      },
    )
  }

  let best: { position: FloatingToolbarPosition, score: number } | null = null
  for (const { point, normal, progress } of candidates) {
    const projection = Math.abs(normal.x) * toolbarSize.width / 2 + Math.abs(normal.y) * toolbarSize.height / 2
    const rawCenterX = point.x + normal.x * (projection + gap)
    const rawCenterY = point.y + normal.y * (projection + gap)
    const left = clamp(rawCenterX - toolbarSize.width / 2, padding, maxLeft)
    const top = clamp(rawCenterY - toolbarSize.height / 2, padding, maxTop)
    const rect = {
      left,
      top,
      right: left + toolbarSize.width,
      bottom: top + toolbarSize.height,
    }
    const pathCrossings = screenPoints.reduce((count, pathPoint) => count + (
      pathPoint.x >= rect.left - 6
      && pathPoint.x <= rect.right + 6
      && pathPoint.y >= rect.top - 6
      && pathPoint.y <= rect.bottom + 6
        ? 1
        : 0
    ), 0)
    const nodeOverlap = nodeRects.reduce((area, nodeRect) => {
      const width = Math.max(0, Math.min(rect.right, nodeRect.right) - Math.max(rect.left, nodeRect.left))
      const height = Math.max(0, Math.min(rect.bottom, nodeRect.bottom) - Math.max(rect.top, nodeRect.top))
      return area + width * height
    }, 0)
    const clampDistance = Math.hypot(rawCenterX - (left + toolbarSize.width / 2), rawCenterY - (top + toolbarSize.height / 2))
    const centerBias = Math.abs(progress - 0.5)
    const score = pathCrossings * 100_000 + nodeOverlap * 10 + clampDistance * 100 + centerBias
    if (!best || score < best.score) {
      best = {
        position: { left: left + toolbarSize.width / 2, top: top + toolbarSize.height / 2, centered: true },
        score,
      }
    }
  }

  return best?.position ?? null
}

export function FloatingSelectionToolbar({ hostRef, nodeIds, anchor, edgePath, companion, visible = true, children }: {
  hostRef: RefObject<HTMLDivElement | null>
  nodeIds?: string[]
  anchor?: XYPosition
  edgePath?: string
  companion?: ReactNode
  visible?: boolean
  children: ReactNode
}) {
  const { getNodesBounds } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const [viewportX, viewportY, zoom] = useViewportStore(state => state.transform)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 })
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 })
  const { nodesStore } = useReactFlowStoreApi<WhiteboardNode, WhiteboardEdge>()
  const [placementVersion, refreshPlacement] = useReducer((version: number) => version + 1, 0)
  const isEdgeToolbar = edgePath !== undefined
  const bounds = nodeIds?.length
    ? getNodesBounds(nodeIds)
    : null
  const pathSamples = useMemo(() => edgePath
    ? getEdgeToolbarPathSamples(edgePath, zoom)
    : [], [edgePath, zoom])

  useLayoutEffect(() => {
    const element = toolbarRef.current
    const host = hostRef.current
    if (!element || !host)
      return
    const updateSize = () => {
      const nextSize = { width: element.offsetWidth, height: element.offsetHeight }
      const rect = host.getBoundingClientRect()
      setToolbarSize(current => current.width === nextSize.width && current.height === nextSize.height
        ? current
        : nextSize)
      setHostSize(current => current.width === rect.width && current.height === rect.height
        ? current
        : { width: rect.width, height: rect.height })
    }
    updateSize()
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          updateSize()
        })
      }
    })
    observer.observe(element)
    observer.observe(host)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [hostRef])

  useEffect(() => {
    if (!isEdgeToolbar)
      return
    let frame = 0
    const unsubscribe = nodesStore.subscribe(() => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          refreshPlacement()
        })
      }
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [nodesStore, isEdgeToolbar])

  const host = hostRef.current
  const topPoint = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y }
    : anchor
  const bottomPoint = bounds
    ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height }
    : anchor
  const edgeNodeRects = useMemo(() => {
    if (!isEdgeToolbar)
      return []
    return Array.from(nodesStore.getState().nodeLookup.values()).filter(node => !node.hidden).map((node) => {
      const { x, y } = node.internals.positionAbsolute
      const left = x * zoom + viewportX
      const top = y * zoom + viewportY
      return {
        left,
        top,
        right: left + (node.measured.width ?? node.width ?? 0) * zoom,
        bottom: top + (node.measured.height ?? node.height ?? 0) * zoom,
      }
    })
    // eslint-disable-next-line react/exhaustive-deps -- 节点表原地更新，由订阅版本触发重算。
  }, [
    isEdgeToolbar,
    nodesStore,
    placementVersion,
    viewportX,
    viewportY,
    zoom,
  ])
  const edgePosition = anchor && edgePath
    ? getEdgeToolbarPosition({
        anchor,
        pathSamples,
        toolbarSize,
        hostSize,
        viewportX,
        viewportY,
        zoom,
        nodeRects: edgeNodeRects,
      })
    : null
  const position: FloatingToolbarPosition | null = isEdgeToolbar
    ? edgePosition
    : host && topPoint && bottomPoint
      ? (() => {
          const centerX = topPoint.x * zoom + viewportX
          const topY = topPoint.y * zoom + viewportY
          const bottomY = bottomPoint.y * zoom + viewportY
          const minCenterX = Math.min(hostSize.width / 2, toolbarSize.width / 2 + 12)
          const maxCenterX = Math.max(minCenterX, hostSize.width - toolbarSize.width / 2 - 12)
          const left = Math.min(maxCenterX, Math.max(minCenterX, centerX))
          const above = topY - toolbarSize.height - 12
          const maxTop = Math.max(12, hostSize.height - toolbarSize.height - 12)
          const top = above >= 12
            ? above
            : Math.min(maxTop, Math.max(12, bottomY + 12))
          return { left, top, centered: false }
        })()
      : null

  if (!host)
    return null
  return createPortal(
    <div
      ref={toolbarRef}
      className="nopan absolute z-20"
      aria-hidden={!visible || !position}
      style={position && visible
        ? {
            left: position.left,
            top: position.top,
            maxWidth: `${Math.max(0, hostSize.width - 24)}px`,
            pointerEvents: 'all',
            transform: position.centered
              ? 'translate(-50%, -50%)'
              : 'translateX(-50%)',
          }
        : { visibility: 'hidden', pointerEvents: 'none' }}
    >
      {children && (
        <div className={cn('canvas-tools flex items-center overflow-x-auto whitespace-nowrap', skin.container)} style={{ maxWidth: `${Math.max(0, hostSize.width - 24)}px` }}>
          <Surface variant="floating" />
          {children}
        </div>
      )}
      {companion && (
        <div className={cn('flex max-w-full justify-center', skin.container2)}>
          {companion}
        </div>
      )}
    </div>,
    host,
  )
}
