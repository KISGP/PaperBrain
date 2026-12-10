/**
 * @description 附件行原生文件拖放使用的预览生成与来源还原。
 */

import { type DragEvent as ReactDragEvent } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 以系统文件拖放方式导出附件，并生成桌面文件样式预览。
 * @param event 当前附件拖动事件。
 * @param paperId 附件所属论文 id。
 * @param fileName 附件根目录内的相对路径。
 */
export function setAttachmentDrag(
  event: ReactDragEvent<HTMLElement>,
  paperId: string,
  fileName: string,
): void {
  event.preventDefault()
  try {
    const previewDataUrl = createDragPreviewImage(event.currentTarget, fileName)
    void window.api.startAttachmentDrag(paperId, fileName, previewDataUrl)
      .catch(error => toast.error(String((error as Error)?.message || error)))
  }
  catch (error) {
    toast.error(String((error as Error)?.message || error))
  }
}

function createDragPreviewImage(source: HTMLElement, fileName: string): string {
  const width = 112
  const height = 110
  const scale = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  const context = canvas.getContext('2d')
  if (!context)
    throw new Error('无法生成附件拖动预览')

  context.scale(scale, scale)
  const theme = getComputedStyle(document.documentElement)
  context.beginPath()
  context.roundRect(0.5, 0.5, width - 1, height - 1, 9)
  context.shadowColor = 'rgba(0, 0, 0, .26)'
  context.shadowBlur = 13
  context.shadowOffsetY = 5
  context.fillStyle = theme.getPropertyValue('--color-panel-soft').trim() || '#202124'
  context.globalAlpha = 0.84
  context.fill()
  context.shadowColor = 'transparent'
  context.shadowBlur = 0
  context.globalAlpha = 0.55
  context.strokeStyle = theme.getPropertyValue('--color-hairline').trim() || '#45484d'
  context.stroke()
  context.globalAlpha = 1

  const label = fileName.split(/[\\/]/).at(-1) ?? fileName
  const fontFamily = getComputedStyle(source).fontFamily
  context.font = `11px ${fontFamily}`
  context.fillStyle = getComputedStyle(source).color
  context.textAlign = 'center'
  context.textBaseline = 'top'
  const lines = wrapPreviewLabel(context, label, 96)
  const lineHeight = 15
  const contentHeight = 36 + 8 + lines.length * lineHeight
  const contentTop = (height - contentHeight) / 2
  const icon = source.querySelector('img')
  if (icon instanceof HTMLImageElement && icon.complete && icon.naturalWidth > 0) {
    context.drawImage(icon, (width - 36) / 2, contentTop, 36, 36)
  }
  else {
    drawFallbackFileIcon(context, (width - 30) / 2, contentTop + 2, context.fillStyle.toString())
  }

  lines.forEach((line, index) => {
    context.fillText(line, width / 2, contentTop + 36 + 8 + index * lineHeight, 96)
  })
  return canvas.toDataURL('image/png')
}

function wrapPreviewLabel(
  context: CanvasRenderingContext2D,
  label: string,
  maxWidth: number,
): string[] {
  const lines: string[] = []
  let line = ''
  const words = label.split(/\s+/).filter(Boolean)
  for (const word of words) {
    const candidate = line
      ? `${line} ${word}`
      : word
    if (context.measureText(candidate).width <= maxWidth) {
      line = candidate
      continue
    }
    if (line) {
      lines.push(line)
      line = ''
      if (lines.length === 2) {
        lines[1] = truncatePreviewLine(context, lines[1], maxWidth)
        break
      }
    }
    let part = ''
    for (const character of word) {
      if (context.measureText(part + character).width <= maxWidth || !part) {
        part += character
        continue
      }
      lines.push(part)
      part = character
      if (lines.length === 2)
        break
    }
    if (lines.length === 2) {
      lines[1] = truncatePreviewLine(context, lines[1], maxWidth)
      return lines
    }
    line = part
  }
  if (line && lines.length < 2)
    lines.push(line)
  if (lines.length > 2) {
    lines.length = 2
    lines[1] = truncatePreviewLine(context, lines[1], maxWidth)
  }
  if (lines.length === 0)
    return ['']
  return lines
}

function truncatePreviewLine(
  context: CanvasRenderingContext2D,
  line: string,
  maxWidth: number,
): string {
  let value = line
  while (value && context.measureText(`${value}…`).width > maxWidth)
    value = [...value].slice(0, -1).join('')
  return `${value}…`
}

function drawFallbackFileIcon(
  context: CanvasRenderingContext2D,
  left: number,
  top: number,
  color: string,
): void {
  context.save()
  context.strokeStyle = color
  context.lineWidth = 1.8
  context.lineJoin = 'round'
  context.beginPath()
  context.moveTo(left + 5, top + 1)
  context.lineTo(left + 19, top + 1)
  context.lineTo(left + 27, top + 9)
  context.lineTo(left + 27, top + 32)
  context.lineTo(left + 5, top + 32)
  context.closePath()
  context.moveTo(left + 19, top + 1)
  context.lineTo(left + 19, top + 9)
  context.lineTo(left + 27, top + 9)
  context.moveTo(left + 10, top + 16)
  context.lineTo(left + 22, top + 16)
  context.moveTo(left + 10, top + 22)
  context.lineTo(left + 22, top + 22)
  context.stroke()
  context.restore()
}

/**
 * @description 从原生文件拖放还原附件来源。
 * @param transfer 当前拖放载荷。
 * @returns 已登记附件来源；外部文件或无效载荷返回 null。
 */
export async function resolveAttachmentDragFromTransfer(
  transfer: DataTransfer,
): Promise<{ paperId: string, fileName: string } | null> {
  const file = transfer.files[0]
  if (!file)
    return null
  const path = window.api.pathForFile(file)
  return path
    ? window.api.resolveAttachmentDrag(path)
    : null
}
