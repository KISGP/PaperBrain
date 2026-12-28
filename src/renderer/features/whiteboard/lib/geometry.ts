import { type CanvasSide, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { Position, type XYPosition } from '@xyflow/react'
import { DEFAULT_GROUP_SIZE, DEFAULT_TEXT_SIZE, SIDE_NAMES } from './constants'

/**
 * @description 按样式、节点尺寸和测量结果的优先级确定节点大小。
 */
export function getNodeSize(node: WhiteboardNode) {
  return {
    width: Number(node.style?.width ?? node.width ?? node.measured?.width ?? (node.type === 'group'
      ? DEFAULT_GROUP_SIZE.width
      : DEFAULT_TEXT_SIZE.width)),
    height: Number(node.style?.height ?? node.height ?? node.measured?.height ?? (node.type === 'group'
      ? DEFAULT_GROUP_SIZE.height
      : DEFAULT_TEXT_SIZE.height)),
  }
}

/**
 * @description 按画布渲染要求将父节点排在子节点之前。
 */
export function orderParentsBeforeChildren(nodes: WhiteboardNode[]): WhiteboardNode[] {
  const ordered: WhiteboardNode[] = []
  const pending = [...nodes]
  while (pending.length) {
    const index = pending.findIndex(node => !node.parentId || ordered.some(parent => parent.id === node.parentId))
    if (index < 0)
      throw new TypeError('JSON Canvas 分组嵌套无效')
    ordered.push(pending.splice(index, 1)[0])
  }
  return ordered
}

/**
 * @description 沿父节点链计算画布坐标并防止循环引用。
 */
export function getAbsolutePosition(node: WhiteboardNode, nodesById: Map<string, WhiteboardNode>, seen = new Set<string>()): { x: number, y: number } {
  if (!node.parentId || seen.has(node.id))
    return node.position
  seen.add(node.id)
  const parent = nodesById.get(node.parentId)
  if (!parent)
    return node.position
  const parentPosition = getAbsolutePosition(parent, nodesById, seen)
  return { x: parentPosition.x + node.position.x, y: parentPosition.y + node.position.y }
}

/**
 * @description 根据指针到矩形各边的距离选择连接边。
 */
export function getNearestCardSide(rect: DOMRect, x: number, y: number) {
  const distances = {
    left: x - rect.left,
    right: rect.right - x,
    top: y - rect.top,
    bottom: rect.bottom - y,
  }
  const side = SIDE_NAMES.reduce((closest, side) => distances[side] < distances[closest]
    ? side
    : closest)
  return { side, distance: distances[side] }
}

/**
 * @description 从指针命中目标定位白板卡片。
 */
export function getCardAtPointer(target: Element, x: number, y: number): HTMLElement | null {
  const flow = target.closest('.react-flow')
  if (!flow)
    return null
  return target.ownerDocument.elementsFromPoint(x, y)
    .map(element => element.closest<HTMLElement>('.pb-whiteboard-card'))
    .find(card => card?.closest('.react-flow') === flow) ?? null
}

/**
 * @description 计算卡片指定边的连接点坐标。
 */
export function getCardHandlePoint(card: HTMLElement, side: CanvasSide): XYPosition {
  const rect = card.getBoundingClientRect()
  if (side === 'left')
    return { x: rect.left, y: rect.top + rect.height / 2 }
  if (side === 'right')
    return { x: rect.right, y: rect.top + rect.height / 2 }
  if (side === 'top')
    return { x: rect.left + rect.width / 2, y: rect.top }
  return { x: rect.left + rect.width / 2, y: rect.bottom }
}

/**
 * @description 将白板连接边映射到 React Flow 手柄位置。
 */
export function getHandlePosition(side: CanvasSide): Position {
  if (side === 'left')
    return Position.Left
  if (side === 'right')
    return Position.Right
  if (side === 'top')
    return Position.Top
  return Position.Bottom
}
