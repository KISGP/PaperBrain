import { collectClipboardNodes, createClipboardHtml, getClipboardPlainText, parseClipboardHtml, readImageSize } from '@renderer/features/whiteboard/lib/clipboard'
import { type CanvasSnapshot, type WhiteboardCanvasProps, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { logger } from '@renderer/lib/logger'
import { MAX_PASTED_IMAGE_BYTES, pastedImageExtension } from '@shared/lib/markdownImages'
import { useReactFlow, type XYPosition } from '@xyflow/react'
import { type RefObject } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 在白板内复制选区并按内容类型粘贴节点、图片或文本。
 */
export function useWhiteboardClipboard({ nodes, edges, paperId, expandedCardId, hostRef, lastPointerPositionRef, addCardAt, pasteClipboardSnapshot }: Pick<WhiteboardCanvasProps, 'nodes' | 'edges' | 'paperId'> & {
  expandedCardId: string | null
  hostRef: RefObject<HTMLDivElement | null>
  lastPointerPositionRef: RefObject<XYPosition | null>
  addCardAt: (x: number, y: number, text: string, image?: { file: string, width: number, height: number }) => void
  pasteClipboardSnapshot: (snapshot: CanvasSnapshot, center: XYPosition) => void
}) {
  const { screenToFlowPosition } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const pasteImage = async (file: File, point: XYPosition) => {
    const host = hostRef.current
    try {
      if (!pastedImageExtension(file.type))
        throw new Error('不支持此图片格式')
      if (file.size > MAX_PASTED_IMAGE_BYTES)
        throw new Error('图片不能超过 32 MiB')
      const size = await readImageSize(file)
      if (!host || host !== hostRef.current)
        return
      const data = new Uint8Array(await file.arrayBuffer())
      const saved = await window.api.savePastedImage(paperId, file.type, data)
      if (host === hostRef.current)
        addCardAt(point.x, point.y, '', { ...size, file: saved.fileName })
    }
    catch (error) {
      logger().error('[canvas] 粘贴图片失败', error)
      toast.error(error instanceof Error
        ? error.message
        : '粘贴图片失败')
    }
  }

  const onCopy = (event: React.ClipboardEvent) => {
    if (expandedCardId)
      return
    const target = event.target
    const isEditableTarget = target instanceof Element
      && target.closest('input, textarea, [contenteditable="true"], [role="textbox"]')
    if (isEditableTarget || window.getSelection()?.toString())
      return
    const clipboardNodes = collectClipboardNodes(nodes)
    if (!clipboardNodes.length)
      return
    const ids = new Set(clipboardNodes.map(node => node.id))
    const clipboardEdges = edges.filter(edge => ids.has(edge.source) && ids.has(edge.target))
    event.clipboardData.setData('text/html', createClipboardHtml(clipboardNodes, clipboardEdges, nodes))
    event.clipboardData.setData('text/plain', getClipboardPlainText(clipboardNodes))
    event.preventDefault()
  }
  const onPaste = (event: React.ClipboardEvent) => {
    if (expandedCardId)
      return
    const target = event.target
    const isEditableTarget = target instanceof Element
      && target.closest('input, textarea, [contenteditable="true"], [role="textbox"]')
    const isWhiteboardTarget = target === hostRef.current
      || (target instanceof Element && !!hostRef.current?.contains(target))
    const isCanvasTarget = target === hostRef.current
      || (target instanceof Element && target.closest('.react-flow'))
    if (isEditableTarget || !isWhiteboardTarget)
      return

    let snapshot: CanvasSnapshot | null = null
    try {
      snapshot = parseClipboardHtml(event.clipboardData.getData('text/html'))
    }
    catch (error) {
      logger().warn('[canvas] 无法读取白板节点剪贴板', error)
    }
    const image = !snapshot && isCanvasTarget
      ? Array.from(event.clipboardData.files).find(file => file.type.startsWith('image/'))
      : undefined
    if (snapshot || image) {
      const rect = hostRef.current?.getBoundingClientRect()
      if (!rect)
        return
      const pointer = lastPointerPositionRef.current ?? {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      }
      event.preventDefault()
      const point = screenToFlowPosition(pointer, { snapToGrid: false })
      if (snapshot)
        pasteClipboardSnapshot(snapshot, point)
      else if (image)
        void pasteImage(image, point)
      return
    }

    if (!isCanvasTarget || nodes.some(node => node.selected) || edges.some(edge => edge.selected))
      return

    const text = event.clipboardData.getData('text/plain')
    if (!text.trim())
      return

    const rect = hostRef.current?.getBoundingClientRect()
    if (!rect)
      return

    event.preventDefault()
    const point = screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    })
    addCardAt(point.x, point.y, text)
  }

  return { onCopy, onPaste }
}
