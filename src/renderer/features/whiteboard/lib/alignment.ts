import { type AlignmentAxis, type AlignmentBounds, type AlignmentDrag, type AlignmentGuide, type AlignmentTargets, type CardAlignment, type ResizeAlignmentTarget, type ResizeAlignmentTargets, type ResizeDimensionGuide, type ResizeHandleSides, type ResizeSession, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { type ResizeDragEvent, type ResizeParamsWithDirection, type XYPosition } from '@xyflow/react'
import { ALIGNMENT_ANCHORS, ALIGNMENT_AXES, CARD_SNAP_DISTANCE, CARD_SNAP_NEIGHBOR_DISTANCE, GROUP_HORIZONTAL_INSET, MIN_TEXT_HEIGHT, MIN_TEXT_WIDTH } from './constants'
import { getAbsolutePosition, getNodeSize } from './geometry'

interface HorizontalCardAlignmentSelection {
  cards: WhiteboardNode[]
  left: number
  right: number
}

/**
 * @description 计算可横向对齐的选区及其边界。
 */
export function getHorizontalCardAlignmentSelection(nodes: WhiteboardNode[], selectedNodes: WhiteboardNode[]): HorizontalCardAlignmentSelection | null {
  const selectedCards = selectedNodes.filter(node => node.type !== 'group')
  const group = selectedNodes.length === 1 && selectedNodes[0].type === 'group'
    ? selectedNodes[0]
    : null
  const cards = selectedCards.length >= 2
    ? selectedCards
    : group
      ? nodes.filter(node => node.type !== 'group' && node.parentId === group.id)
      : []
  if (cards.length < 2)
    return null

  const byId = new Map(nodes.map(node => [node.id, node]))
  if (group) {
    const groupPosition = getAbsolutePosition(group, byId)
    const groupSize = getNodeSize(group)
    const left = groupPosition.x + GROUP_HORIZONTAL_INSET
    return {
      cards,
      left,
      right: Math.max(left, groupPosition.x + groupSize.width - GROUP_HORIZONTAL_INSET),
    }
  }

  const bounds = cards.map((card) => {
    const position = getAbsolutePosition(card, byId)
    return {
      left: position.x,
      right: position.x + getNodeSize(card).width,
    }
  })
  return {
    cards,
    left: Math.min(...bounds.map(bound => bound.left)),
    right: Math.max(...bounds.map(bound => bound.right)),
  }
}

/**
 * @description 按坐标索引拖动吸附的候选锚点。
 */
export function indexAlignmentTargets(bounds: AlignmentBounds[]): AlignmentTargets {
  const indexAxis = (axis: AlignmentAxis, crossAxis: AlignmentAxis) => ALIGNMENT_ANCHORS.map(anchor => bounds.map(({ origin, size }) => ({
    coordinate: origin[axis] + size[axis] * anchor,
    from: origin[crossAxis],
    to: origin[crossAxis] + size[crossAxis],
    anchor,
  })).sort((a, b) => a.coordinate - b.coordinate))

  return {
    x: indexAxis('x', 'y'),
    y: indexAxis('y', 'x'),
  }
}

function firstAnchorAtOrAfter<T extends { coordinate: number }>(targets: T[], coordinate: number): number {
  let low = 0
  let high = targets.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (targets[mid].coordinate < coordinate)
      low = mid + 1
    else
      high = mid
  }
  return low
}

/**
 * @description 根据缩放比例和拖动位置计算卡片吸附位置与参考线。
 */
export function getCardAlignment({ size, targets }: AlignmentDrag, origin: XYPosition, zoom: number): CardAlignment {
  const tolerance = CARD_SNAP_DISTANCE / zoom
  const maxGap = CARD_SNAP_NEIGHBOR_DISTANCE / zoom
  const alignment: CardAlignment = {
    position: { ...origin },
  }

  for (const axis of ALIGNMENT_AXES) {
    const crossAxis = axis === 'x'
      ? 'y'
      : 'x'
    const from = origin[crossAxis]
    const to = from + size[crossAxis]
    let bestDistance = Infinity
    let bestGap = Infinity

    for (const [index, anchor] of ALIGNMENT_ANCHORS.entries()) {
      const offset = size[axis] * anchor
      const coordinate = origin[axis] + offset
      const candidates = targets[axis][index]
      for (let i = firstAnchorAtOrAfter(candidates, coordinate - tolerance); i < candidates.length; i += 1) {
        const candidate = candidates[i]
        if (candidate.coordinate > coordinate + tolerance)
          break
        const distance = Math.abs(candidate.coordinate - coordinate)
        const gap = Math.max(candidate.from - to, from - candidate.to, 0)
        if (gap > maxGap || distance > bestDistance || (distance === bestDistance && gap >= bestGap))
          continue
        bestDistance = distance
        bestGap = gap
        alignment.position[axis] = candidate.coordinate - offset
        alignment[axis] = {
          coordinate: candidate.coordinate,
          from: Math.min(from, candidate.from),
          to: Math.max(to, candidate.to),
          anchor,
        }
      }
    }
  }
  return alignment
}

/**
 * @description 识别当前缩放手柄控制的边。
 */
export function getResizeHandleSides(event: ResizeDragEvent): ResizeHandleSides {
  const target = event.sourceEvent.target
  const control = target instanceof Element
    ? target.closest('.react-flow__resize-control')
    : null
  const classes = control?.classList
  return {
    x: classes?.contains('left')
      ? 'left'
      : classes?.contains('right')
        ? 'right'
        : null,
    y: classes?.contains('top')
      ? 'top'
      : classes?.contains('bottom')
        ? 'bottom'
        : null,
  }
}

/**
 * @description 为尺寸调整建立其他节点的吸附目标索引。
 */
export function indexResizeTargets(nodes: WhiteboardNode[], nodeId: string): ResizeAlignmentTargets {
  const targets: ResizeAlignmentTargets = {
    xEdges: [],
    yEdges: [],
    widths: [],
    heights: [],
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  for (const node of nodes) {
    if (node.id === nodeId || node.type === 'group')
      continue
    const origin = getAbsolutePosition(node, byId)
    const size = getNodeSize(node)
    const right = origin.x + size.width
    const bottom = origin.y + size.height
    targets.xEdges.push(
      { coordinate: origin.x, from: origin.y, to: bottom },
      { coordinate: right, from: origin.y, to: bottom },
    )
    targets.yEdges.push(
      { coordinate: origin.y, from: origin.x, to: right },
      { coordinate: bottom, from: origin.x, to: right },
    )
    targets.widths.push({ coordinate: size.width, from: origin.y, to: bottom })
    targets.heights.push({ coordinate: size.height, from: origin.x, to: right })
  }
  const collections: ResizeAlignmentTarget[][] = [
    targets.xEdges,
    targets.yEdges,
    targets.widths,
    targets.heights,
  ]
  for (const entries of collections)
    entries.sort((left, right) => left.coordinate - right.coordinate)
  return targets
}

interface ResizeAxisSnap {
  start: number
  size: number
  kind: 'edge' | 'size'
  gap: number
  guide?: AlignmentGuide
}

function getResizeAxisSnap(
  axis: AlignmentAxis,
  side: 'start' | 'end',
  start: number,
  size: number,
  crossStart: number,
  crossSize: number,
  targets: ResizeAlignmentTargets,
  tolerance: number,
  maxGap: number,
  minSize: number,
): ResizeAxisSnap | null {
  const isX = axis === 'x'
  const edges = isX
    ? targets.xEdges
    : targets.yEdges
  const sizes = isX
    ? targets.widths
    : targets.heights
  const active = side === 'start'
    ? start
    : start + size
  const fixed = side === 'start'
    ? start + size
    : start
  const crossEnd = crossStart + crossSize
  let best: ResizeAxisSnap | null = null
  let bestDistance = Infinity

  const consider = (target: ResizeAlignmentTarget, kind: 'edge' | 'size') => {
    const gap = Math.max(target.from - crossEnd, crossStart - target.to, 0)
    if (gap > maxGap)
      return
    const nextSize = kind === 'size'
      ? target.coordinate
      : side === 'start'
        ? fixed - target.coordinate
        : target.coordinate - fixed
    if (nextSize < minSize)
      return
    const nextActive = side === 'start'
      ? fixed - nextSize
      : fixed + nextSize
    const distance = Math.abs(nextActive - active)
    if (distance > tolerance)
      return
    const hasPriority = distance < bestDistance
      || (distance === bestDistance && kind === 'edge' && best?.kind === 'size')
      || (distance === bestDistance && kind === best?.kind && gap < (best?.gap ?? Infinity))
    if (!hasPriority)
      return
    bestDistance = distance
    best = {
      start: side === 'start'
        ? nextActive
        : fixed,
      size: nextSize,
      kind,
      gap,
      ...(kind === 'edge'
        ? {
            guide: {
              coordinate: target.coordinate,
              from: Math.min(crossStart, target.from),
              to: Math.max(crossEnd, target.to),
              anchor: side === 'start'
                ? 0
                : 1,
            },
          }
        : {}),
    }
  }

  const edgeLow = active - tolerance
  const edgeHigh = active + tolerance
  for (let index = firstAnchorAtOrAfter(edges, edgeLow); index < edges.length; index += 1) {
    const target = edges[index]
    if (target.coordinate > edgeHigh)
      break
    consider(target, 'edge')
  }
  const sizeLow = size - tolerance
  const sizeHigh = size + tolerance
  for (let index = firstAnchorAtOrAfter(sizes, sizeLow); index < sizes.length; index += 1) {
    const target = sizes[index]
    if (target.coordinate > sizeHigh)
      break
    consider(target, 'size')
  }
  return best
}

/**
 * @description 计算缩放后的节点边界和尺寸参考线。
 */
export function getResizeAlignment(session: ResizeSession, params: ResizeParamsWithDirection, zoom: number) {
  const tolerance = CARD_SNAP_DISTANCE / zoom
  const maxGap = CARD_SNAP_NEIGHBOR_DISTANCE / zoom
  const left = session.parentOrigin.x + params.x
  const top = session.parentOrigin.y + params.y
  let nextLeft = left
  let nextTop = top
  let nextWidth = params.width
  let nextHeight = params.height
  let xSnap: ResizeAxisSnap | null = null
  let ySnap: ResizeAxisSnap | null = null

  if (session.handle.x) {
    xSnap = getResizeAxisSnap(
      'x',
      session.handle.x === 'left'
        ? 'start'
        : 'end',
      left,
      params.width,
      top,
      params.height,
      session.targets,
      tolerance,
      maxGap,
      MIN_TEXT_WIDTH,
    )
    if (xSnap) {
      nextLeft = xSnap.start
      nextWidth = xSnap.size
    }
  }
  if (session.handle.y) {
    ySnap = getResizeAxisSnap(
      'y',
      session.handle.y === 'top'
        ? 'start'
        : 'end',
      top,
      params.height,
      left,
      params.width,
      session.targets,
      tolerance,
      maxGap,
      MIN_TEXT_HEIGHT,
    )
    if (ySnap) {
      nextTop = ySnap.start
      nextHeight = ySnap.size
    }
  }

  const dimensions: ResizeDimensionGuide[] = []
  if (xSnap?.kind === 'size') {
    dimensions.push({
      axis: 'x',
      coordinate: nextTop - 16 / zoom,
      from: nextLeft,
      to: nextLeft + nextWidth,
      value: nextWidth,
    })
  }
  if (ySnap?.kind === 'size') {
    dimensions.push({
      axis: 'y',
      coordinate: nextLeft - 16 / zoom,
      from: nextTop,
      to: nextTop + nextHeight,
      value: nextHeight,
    })
  }

  return {
    x: nextLeft - session.parentOrigin.x,
    y: nextTop - session.parentOrigin.y,
    width: nextWidth,
    height: nextHeight,
    snapped: !!xSnap || !!ySnap,
    alignment: {
      position: { x: nextLeft, y: nextTop },
      ...(xSnap?.guide
        ? { x: xSnap.guide }
        : {}),
      ...(ySnap?.guide
        ? { y: ySnap.guide }
        : {}),
    } satisfies CardAlignment,
    dimensions,
  }
}

/**
 * @description 只在命中吸附目标的轴上替换坐标。
 */
export function withCardAlignment(position: XYPosition, alignment: CardAlignment | null): XYPosition {
  if (!alignment)
    return position
  return {
    x: alignment.x ? alignment.position.x : position.x,
    y: alignment.y ? alignment.position.y : position.y,
  }
}

/**
 * @description 统一提取鼠标或触摸事件的视口坐标。
 */
export function getDragPoint(event: MouseEvent | TouchEvent): XYPosition | undefined {
  const point = 'changedTouches' in event
    ? event.changedTouches[0] ?? event.touches[0]
    : event
  if (point)
    return { x: point.clientX, y: point.clientY }
}
