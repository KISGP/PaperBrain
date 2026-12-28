import { type CanvasDocument, type CanvasSnapshot, type WhiteboardClipboardPayload, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { type XYPosition } from '@xyflow/react'
import { WHITEBOARD_CLIPBOARD_ATTRIBUTE, WHITEBOARD_CLIPBOARD_MAX_LENGTH } from './constants'
import { parseCanvasDocument, serializeCanvasDocument } from './document'
import { getAbsolutePosition, getNodeSize, orderParentsBeforeChildren } from './geometry'
import { asRecord } from './guards'

/**
 * @description 读取粘贴图片的尺寸并释放临时对象地址。
 */
export async function readImageSize(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height)
      throw new Error('图片尺寸无效')
    const scale = Math.min(1, 480 / width, 360 / height)
    return { width: width * scale, height: height * scale }
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * @description 为粘贴内容分配新标识并将选区中心移到目标坐标。
 */
export function positionClipboardSnapshot(snapshot: CanvasSnapshot, center: XYPosition): CanvasSnapshot {
  const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const bounds = snapshot.nodes.map((node) => {
    const position = getAbsolutePosition(node, nodesById)
    const size = getNodeSize(node)
    return {
      left: position.x,
      top: position.y,
      right: position.x + size.width,
      bottom: position.y + size.height,
    }
  })
  if (!bounds.length)
    return snapshot

  const sourceCenter = {
    x: (Math.min(...bounds.map(bound => bound.left)) + Math.max(...bounds.map(bound => bound.right))) / 2,
    y: (Math.min(...bounds.map(bound => bound.top)) + Math.max(...bounds.map(bound => bound.bottom))) / 2,
  }
  const offset = { x: center.x - sourceCenter.x, y: center.y - sourceCenter.y }
  const ids = new Map(snapshot.nodes.map(node => [
    node.id,
    crypto.randomUUID(),
  ]))
  const mapId = (id: string) => {
    const next = ids.get(id)
    if (!next)
      throw new TypeError('白板剪贴板节点 ID 无效')
    return next
  }
  return {
    nodes: snapshot.nodes.map((node) => {
      const parentId = node.parentId
        ? mapId(node.parentId)
        : undefined
      return {
        ...node,
        id: mapId(node.id),
        parentId,
        position: node.parentId
          ? node.position
          : { x: node.position.x + offset.x, y: node.position.y + offset.y },
        selected: true,
      }
    }),
    edges: snapshot.edges.map(edge => ({
      ...edge,
      id: crypto.randomUUID(),
      source: mapId(edge.source),
      target: mapId(edge.target),
      selected: false,
    })),
  }
}

/**
 * @description 收集选中节点及需要随分组复制的子节点。
 */
export function collectClipboardNodes(nodes: WhiteboardNode[]): WhiteboardNode[] {
  const childrenByParent = new Map<string, WhiteboardNode[]>()
  for (const node of nodes) {
    if (!node.parentId)
      continue
    const children = childrenByParent.get(node.parentId) ?? []
    children.push(node)
    childrenByParent.set(node.parentId, children)
  }

  const includedIds = new Set(nodes.filter(node => node.selected).map(node => node.id))
  const groups = nodes.filter(node => node.selected && node.type === 'group').map(node => node.id)
  const visitedGroups = new Set<string>()
  while (groups.length) {
    const groupId = groups.pop()
    if (groupId === undefined)
      continue
    if (visitedGroups.has(groupId))
      continue
    visitedGroups.add(groupId)
    for (const child of childrenByParent.get(groupId) ?? []) {
      includedIds.add(child.id)
      if (child.type === 'group')
        groups.push(child.id)
    }
  }
  return nodes.filter(node => includedIds.has(node.id))
}

/**
 * @description 按节点类型提取可粘贴到普通文本编辑器的内容。
 */
export function getClipboardPlainText(nodes: WhiteboardNode[]): string {
  return nodes.map(node => node.type === 'group'
    ? node.data.label
    : node.data.file ?? node.data.text).filter(Boolean).join('\n\n')
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * @description 将白板快照和父子关系编码到剪贴板 HTML 中。
 */
export function createClipboardHtml(nodes: WhiteboardNode[], edges: WhiteboardEdge[], positionNodes: WhiteboardNode[]): string {
  const ids = new Set(nodes.map(node => node.id))
  const payload: WhiteboardClipboardPayload = {
    version: 1,
    // 剪贴板使用论文根目录，允许同一论文下不同层级的白板共享图片。
    document: JSON.parse(serializeCanvasDocument(nodes, edges, '', positionNodes)) as CanvasDocument,
    parents: nodes.flatMap((node) => {
      if (!node.parentId || !ids.has(node.parentId))
        return []
      return [
        {
          id: node.id,
          parentId: node.parentId,
        },
      ]
    }),
  }
  const encoded = encodeURIComponent(JSON.stringify(payload))
  const plainText = escapeHtmlText(getClipboardPlainText(nodes)).replace(/\r?\n/g, '<br>')
  return `<div ${WHITEBOARD_CLIPBOARD_ATTRIBUTE}="${encoded}">${plainText}</div>`
}

/**
 * @description 识别白板剪贴板并还原节点、连线和分组关系。
 */
export function parseClipboardHtml(html: string): CanvasSnapshot | null {
  if (!html.includes(WHITEBOARD_CLIPBOARD_ATTRIBUTE))
    return null
  const document = new DOMParser().parseFromString(html, 'text/html')
  const encoded = document.querySelector(`[${WHITEBOARD_CLIPBOARD_ATTRIBUTE}]`)?.getAttribute(WHITEBOARD_CLIPBOARD_ATTRIBUTE)
  if (!encoded || encoded.length > WHITEBOARD_CLIPBOARD_MAX_LENGTH)
    return null
  const payload = asRecord(JSON.parse(decodeURIComponent(encoded)))
  const canvasDocument = asRecord(payload?.document)
  if (!payload || payload.version !== 1 || !canvasDocument || !Array.isArray(payload.parents))
    throw new TypeError('白板剪贴板格式无效')
  const serializedDocument = JSON.stringify(canvasDocument)
  if (!serializedDocument)
    throw new TypeError('白板剪贴板文档无效')
  const snapshot = parseCanvasDocument(serializedDocument)
  if (!snapshot.nodes.length)
    return null

  const parents = new Map<string, string>()
  const nodeIds = new Set(snapshot.nodes.map(node => node.id))
  for (const value of payload.parents) {
    const parent = asRecord(value)
    if (
      !parent
      || typeof parent.id !== 'string'
      || typeof parent.parentId !== 'string'
      || !nodeIds.has(parent.id)
      || !nodeIds.has(parent.parentId)
      || parent.id === parent.parentId
      || parents.has(parent.id)
    ) {
      throw new TypeError('白板剪贴板分组关系无效')
    }
    parents.set(parent.id, parent.parentId)
  }
  const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const positionsById = new Map<string, XYPosition>()
  for (const value of canvasDocument.nodes as unknown[]) {
    const node = asRecord(value)
    if (!node || typeof node.id !== 'string' || !Number.isFinite(node.x) || !Number.isFinite(node.y))
      continue
    positionsById.set(node.id, {
      x: Number(node.x),
      y: Number(node.y),
    })
  }
  const nodes = snapshot.nodes.map((node) => {
    const position = positionsById.get(node.id)
    if (!position)
      throw new TypeError('白板剪贴板节点位置无效')
    const parentId = parents.get(node.id)
    if (!parentId)
      return { ...node, parentId: undefined, position }
    const parent = nodesById.get(parentId)
    const parentPosition = positionsById.get(parentId)
    if (parent?.type !== 'group' || !parentPosition)
      throw new TypeError('白板剪贴板分组关系无效')
    return {
      ...node,
      parentId,
      position: { x: position.x - parentPosition.x, y: position.y - parentPosition.y },
    }
  })
  return {
    nodes: orderParentsBeforeChildren(nodes),
    edges: snapshot.edges,
  }
}
