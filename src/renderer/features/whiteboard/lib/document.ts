import { type CanvasDocument, type CanvasSnapshot, type WhiteboardEdge, type WhiteboardNode, type WhiteboardNodeData } from '@renderer/features/whiteboard/types'
import { pastedImageFileNameFromPath, relativePastedImagePath } from '@shared/lib/markdownImages'
import { MarkerType } from '@xyflow/react'
import { DEFAULT_GROUP_SIZE, DEFAULT_TEXT_SIZE } from './constants'
import { getAbsolutePosition, getNodeSize, orderParentsBeforeChildren } from './geometry'
import { asRecord, isBorderStyle, isCanvasLineType, isCanvasSide } from './guards'

/**
 * @description 校验 JSON Canvas 数据并恢复可编辑的节点和连线。
 */
export function parseCanvasDocument(content: string, documentName = ''): CanvasSnapshot {
  const parsed: unknown = JSON.parse(content)
  const document = asRecord(parsed)
  if (!document || !Array.isArray(document.nodes) || !Array.isArray(document.edges))
    throw new TypeError('JSON Canvas 文档格式无效')

  const rawNodes = document.nodes.map((value) => {
    const node = asRecord(value)
    if (!node || typeof node.id !== 'string' || !['text', 'file', 'group'].includes(String(node.type)))
      throw new TypeError('JSON Canvas 包含不支持的节点类型')
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y))
      throw new TypeError('JSON Canvas 节点位置无效')
    if (node.borderStyle !== undefined && !isBorderStyle(node.borderStyle))
      throw new TypeError('JSON Canvas 节点边框样式无效')
    const width = node.width === undefined
      ? (node.type === 'group'
          ? DEFAULT_GROUP_SIZE.width
          : DEFAULT_TEXT_SIZE.width)
      : Number(node.width)
    const height = node.height === undefined
      ? (node.type === 'group'
          ? DEFAULT_GROUP_SIZE.height
          : DEFAULT_TEXT_SIZE.height)
      : Number(node.height)
    if (!Number.isFinite(width) || !Number.isFinite(height) || (node.type === 'file'
      ? width <= 0 || height <= 0
      : width < 80 || height < 64)) {
      throw new TypeError('JSON Canvas 节点尺寸无效')
    }
    if (node.type === 'text' && typeof node.text !== 'string')
      throw new TypeError('JSON Canvas 文本卡片内容无效')
    if (node.type === 'group' && node.label !== undefined && typeof node.label !== 'string')
      throw new TypeError('JSON Canvas 分组名称无效')
    return {
      node,
      id: node.id,
      type: node.type as 'text' | 'file' | 'group',
      x: Number(node.x),
      y: Number(node.y),
      width,
      height,
    }
  })
  if (new Set(rawNodes.map(item => item.id)).size !== rawNodes.length)
    throw new TypeError('JSON Canvas 节点 ID 重复')

  const rawGroups = rawNodes.filter(item => item.type === 'group')
  const nodes = rawNodes.map((item): WhiteboardNode => {
    const color = typeof item.node.color === 'string'
      ? item.node.color
      : undefined
    const file = item.type === 'file' && typeof item.node.file === 'string'
      ? pastedImageFileNameFromPath(item.node.file, documentName)
      : null
    if (item.type === 'file' && !file)
      throw new TypeError('JSON Canvas 图片路径无效')
    const data: WhiteboardNodeData = {
      ...(file
        ? { file }
        : {}),
      text: typeof item.node.text === 'string'
        ? item.node.text
        : '',
      label: typeof item.node.label === 'string'
        ? item.node.label
        : '',
      ...(color
        ? { color }
        : {}),
      ...(isBorderStyle(item.node.borderStyle)
        ? { borderStyle: item.node.borderStyle }
        : {}),
    }
    if (item.type === 'group') {
      return {
        id: item.id,
        type: 'group',
        position: { x: item.x, y: item.y },
        width: item.width,
        height: item.height,
        style: { width: item.width, height: item.height },
        data,
        zIndex: -1,
      }
    }
    const centerX = item.x + item.width / 2
    const centerY = item.y + item.height / 2
    const parent = rawGroups
      .filter(group =>
        centerX >= group.x
        && centerX <= group.x + group.width
        && centerY >= group.y
        && centerY <= group.y + group.height,
      )
      .sort((left, right) => left.width * left.height - right.width * right.height)[0]
    return {
      id: item.id,
      type: item.type,
      position: parent
        ? { x: item.x - parent.x, y: item.y - parent.y }
        : { x: item.x, y: item.y },
      ...(parent
        ? { parentId: parent.id }
        : {}),
      width: item.width,
      height: item.height,
      style: { width: item.width, height: item.height },
      data,
    }
  })

  const nodeIds = new Set(nodes.map(node => node.id))
  const edges = document.edges.map((value): WhiteboardEdge => {
    const edge = asRecord(value)
    if (
      !edge
      || typeof edge.id !== 'string'
      || typeof edge.fromNode !== 'string'
      || typeof edge.toNode !== 'string'
      || !nodeIds.has(edge.fromNode)
      || !nodeIds.has(edge.toNode)
      || edge.fromNode === edge.toNode
      || (edge.fromSide !== undefined && !isCanvasSide(edge.fromSide))
      || (edge.toSide !== undefined && !isCanvasSide(edge.toSide))
      || (edge.label !== undefined && typeof edge.label !== 'string')
      || (edge.lineType !== undefined && !isCanvasLineType(edge.lineType))
    ) {
      throw new TypeError('JSON Canvas 连线数据无效')
    }
    const color = typeof edge.color === 'string'
      ? edge.color
      : undefined
    const hasArrow = edge.toEnd === 'arrow'
    return {
      id: edge.id,
      source: edge.fromNode,
      target: edge.toNode,
      ...(isCanvasSide(edge.fromSide)
        ? { sourceHandle: edge.fromSide }
        : {}),
      ...(isCanvasSide(edge.toSide)
        ? { targetHandle: edge.toSide }
        : {}),
      ...(typeof edge.label === 'string'
        ? { label: edge.label }
        : {}),
      ...(edge.fromEnd === 'arrow'
        ? {
            markerStart: { type: MarkerType.ArrowClosed },
          }
        : {}),
      ...(hasArrow
        ? {
            markerEnd: { type: MarkerType.ArrowClosed },
          }
        : {}),
      data: {
        ...(color
          ? { color }
          : {}),
        lineType: isCanvasLineType(edge.lineType)
          ? edge.lineType
          : 'curve',
      },
      type: 'default',
    }
  })
  if (new Set(edges.map(edge => edge.id)).size !== edges.length)
    throw new TypeError('JSON Canvas 连线 ID 重复')
  return {
    nodes: orderParentsBeforeChildren(nodes),
    edges,
  }
}

/**
 * @description 将节点和连线写成 JSON Canvas 文档并转换附件相对路径。
 */
export function serializeCanvasDocument(nodes: WhiteboardNode[], edges: WhiteboardEdge[], documentName: string, positionNodes = nodes): string {
  const byId = new Map(positionNodes.map(node => [node.id, node]))
  const canvasNodes = nodes.map((node) => {
    const position = getAbsolutePosition(node, byId)
    const { width, height } = getNodeSize(node)
    const color = node.data.color
    const borderStyle = node.data.borderStyle
    return node.type === 'group'
      ? {
          id: node.id,
          type: 'group',
          x: position.x,
          y: position.y,
          width,
          height,
          label: node.data.label,
          ...(color
            ? { color }
            : {}),
          ...(borderStyle
            ? { borderStyle }
            : {}),
        }
      : {
          id: node.id,
          type: node.type,
          x: position.x,
          y: position.y,
          width,
          height,
          ...(node.type === 'file'
            ? {
                file: relativePastedImagePath(documentName, node.data.file!),
              }
            : { text: node.data.text }),
          ...(color
            ? { color }
            : {}),
          ...(borderStyle
            ? { borderStyle }
            : {}),
        }
  })
  const canvasEdges = edges.map((edge) => {
    const color = edge.data?.color
    const lineType = edge.data?.lineType
    const targetMarker = edge.markerEnd as { type?: string } | undefined
    const sourceMarker = edge.markerStart as { type?: string } | undefined
    return {
      id: edge.id,
      fromNode: edge.source,
      toNode: edge.target,
      ...(isCanvasSide(edge.sourceHandle)
        ? { fromSide: edge.sourceHandle }
        : {}),
      ...(isCanvasSide(edge.targetHandle)
        ? { toSide: edge.targetHandle }
        : {}),
      ...(targetMarker?.type
        ? { toEnd: 'arrow' }
        : {}),
      ...(sourceMarker?.type
        ? { fromEnd: 'arrow' }
        : {}),
      ...(typeof edge.label === 'string' && edge.label
        ? { label: edge.label }
        : {}),
      ...(color
        ? { color }
        : {}),
      ...(lineType && lineType !== 'curve'
        ? { lineType }
        : {}),
    }
  })
  const document: CanvasDocument = { nodes: canvasNodes, edges: canvasEdges }
  return `${JSON.stringify(document, null, 2)}\n`
}
