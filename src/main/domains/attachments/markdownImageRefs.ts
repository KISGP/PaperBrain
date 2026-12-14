/** @description Markdown 笔记与 JSON Canvas 白板中 `.assets` 图片引用的重写规则。 */

import { basename, dirname, resolve } from 'node:path'
import { isRecord } from '@main/infra/records'
import { isNoteAttachment, isWhiteboardAttachment } from '@shared/lib/attachmentKinds'
import { findMarkdownImageReferences, isPastedImageFileName, isRelativeImageHref, PASTED_IMAGE_FOLDER, pastedImageFileNameFromPath, relativePastedImagePath } from '@shared/lib/markdownImages'

/**
 * @description 按附件名选择图片引用的解析格式。
 * @param name 文档路径。
 * @returns 支持的文档格式，其他附件返回 null。
 */
function imageReferenceDocumentFormat(name: string): 'markdown' | 'whiteboard' | null {
  if (isNoteAttachment(name))
    return 'markdown'
  return isWhiteboardAttachment(name)
    ? 'whiteboard'
    : null
}

/**
 * @description 判断附件是否支持引用粘贴图片。
 * @param name 附件路径。
 * @returns 是否需要扫描或重写图片引用。
 */
export function isImageReferenceDocument(name: string): boolean {
  return imageReferenceDocumentFormat(name) !== null
}

/**
 * @description 收集或重写文档中的 `.assets` 图片引用。
 * @param content 文档完整内容。
 * @param documentName 文档在附件目录中的相对路径。
 * @param rewriteHref 图片链接转换函数；返回 null 时保留原链接。
 * @param imagesOnly 仅处理实际使用的图片引用，用于只收集正文引用的图片。
 * @returns 完成引用转换后的文档内容。
 */
export function rewriteDocumentImageReferences(
  content: string,
  documentName: string,
  rewriteHref: (href: string) => string | null,
  imagesOnly = false,
): string {
  const format = imageReferenceDocumentFormat(documentName)
  if (format === 'markdown')
    return rewriteMarkdownImageReferences(content, rewriteHref, imagesOnly)
  if (format !== 'whiteboard')
    return content

  const document: unknown = JSON.parse(content)
  if (!isRecord(document) || !Array.isArray(document.nodes))
    throw new TypeError('JSON Canvas 文档格式无效')

  let changed = false
  for (const node of document.nodes) {
    if (!isRecord(node))
      continue
    if (node.type === 'file' && typeof node.file === 'string' && pastedImageFileNameFromPath(node.file, documentName)) {
      const file = rewriteHref(node.file)
      if (file !== null && file !== node.file) {
        node.file = file
        changed = true
      }
    }
    if (node.type !== 'text' || typeof node.text !== 'string')
      continue
    const text = rewriteMarkdownImageReferences(node.text, rewriteHref, imagesOnly)
    if (text !== node.text) {
      node.text = text
      changed = true
    }
  }
  return changed
    ? `${JSON.stringify(document, null, 2)}\n`
    : content
}

/**
 * @description 按新文档位置重写指向论文 `.assets` 的图片相对路径。
 * @param content 文档完整内容。
 * @param oldDocumentName 文档当前附件相对路径。
 * @param newDocumentName 文档目标附件相对路径。
 * @returns 引用已按目标位置更新的文档内容。
 */
export function rebaseDocumentImageReferences(
  content: string,
  oldDocumentName: string,
  newDocumentName: string,
): string {
  return rewriteDocumentImageReferences(content, oldDocumentName, (href) => {
    const assetPath = pastedImageFileNameFromPath(href, oldDocumentName)
    return assetPath
      ? relativePastedImagePath(newDocumentName, assetPath)
      : null
  })
}

/**
 * @description 收集 Markdown 笔记、白板文本卡片和图片节点中的图片链接。
 * @param content 文档完整内容。
 * @param documentName 文档附件路径或源文件路径，用于判断文档格式。
 * @returns 按文档顺序排列的图片链接。
 */
export function collectDocumentImageReferences(
  content: string,
  documentName: string,
): string[] {
  const references: string[] = []
  rewriteDocumentImageReferences(content, documentName, (href) => {
    references.push(href)
    return null
  }, true)
  return references
}

/**
 * @description 收集文档引用的 `.assets` 粘贴图片相对路径。
 * @param content 文档完整内容。
 * @param documentName 文档附件路径或源文件路径。
 * @returns 去重后的图片附件相对路径清单。
 */
export function collectPastedImageReferences(
  content: string,
  documentName: string,
): string[] {
  const names = new Set<string>()
  for (const href of collectDocumentImageReferences(content, documentName)) {
    const name = pastedImageFileNameFromPath(href, documentName)
    if (name)
      names.add(name)
  }
  return [
    ...names,
  ]
}

/**
 * @description 将导入文档的相对图片链接解析为源 `.assets` 文件。
 * @param href Markdown 图片地址。
 * @param sourceDocumentPath 导入文档的绝对路径。
 * @returns 链接符合 `.assets/image-UUID` 约定时返回源磁盘路径和规范附件路径。
 */
export function resolveSourcePastedImageReference(
  href: string,
  sourceDocumentPath: string,
): { sourcePath: string, attachmentPath: string } | null {
  if (!isRelativeImageHref(href))
    return null

  const sourcePath = resolve(dirname(sourceDocumentPath), href)
  const imageName = basename(sourcePath)
  if (basename(dirname(sourcePath)) !== PASTED_IMAGE_FOLDER || !isPastedImageFileName(imageName))
    return null
  return {
    sourcePath,
    attachmentPath: `${PASTED_IMAGE_FOLDER}/${imageName}`,
  }
}

/**
 * @description 按源文本位置局部改写 Markdown 图片链接地址。
 * @param markdown Markdown 内容。
 * @param rewriteHref 图片链接转换函数；返回 null 时保留原链接。
 * @param imagesOnly 仅处理实际使用的图片引用。
 * @returns 完成链接转换后的 Markdown 内容。
 */
function rewriteMarkdownImageReferences(
  markdown: string,
  rewriteHref: (href: string) => string | null,
  imagesOnly = false,
): string {
  const edits: Array<{ start: number, end: number, value: string }> = []
  for (const reference of findMarkdownImageReferences(markdown, imagesOnly)) {
    const replacement = rewriteHref(reference.href)
    if (replacement && replacement !== reference.href)
      edits.push({ start: reference.start, end: reference.end, value: replacement })
  }
  if (!edits.length)
    return markdown

  let result = ''
  let cursor = 0
  for (const edit of edits) {
    result += markdown.slice(cursor, edit.start) + edit.value
    cursor = edit.end
  }
  return result + markdown.slice(cursor)
}
