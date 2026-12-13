import { pastedImageFileNameFromPath, relativePastedImagePath } from '@shared/lib/markdownImages'
import { figureResourceUrl, parsePbimgUrl, pastedImageUrl } from '@shared/lib/pbimg'
import { type JSONContent } from '@tiptap/core'
import { type Editor } from '@tiptap/react'

/**
 * @description 文档是否含图片节点：无图片时按普通序列化走，避免每次击键都复制整棵 JSON。
 * @param editor 目标编辑器。
 * @returns 存在图片节点时为 true。
 */
function documentContainsImage(editor: Editor): boolean {
  let found = false
  editor.state.doc.descendants((node) => {
    if (found)
      return false
    if (node.type.name === 'image')
      found = true
    return !found
  })
  return found
}

/**
 * @description 导出 Markdown，并还原当前论文的图片相对路径。
 */
export function currentMarkdown(editor: Editor, paperId = '', documentName = ''): string {
  const markdown = editor.markdown
  if (!markdown || !documentContainsImage(editor))
    return editor.getMarkdown()

  const content = mapImageSources(
    editor.getJSON(),
    src => markdownImageSourceFromEditor(src, paperId, documentName),
  )
  return markdown.serialize(content)
}

/**
 * @description 加载 Markdown 并解析图片地址，不触发更新回调。
 */
export function setMarkdownContent(editor: Editor, source: string, paperId: string, documentName: string): void {
  const markdown = editor.markdown
  if (!markdown) {
    editor.commands.setContent(source, { contentType: 'markdown', emitUpdate: false })
    return
  }

  const content = mapImageSources(
    markdown.parse(source),
    src => resolveImageSource(src, paperId, documentName),
    true,
  )
  editor.commands.setContent(content, { emitUpdate: false })
}

function mapImageSources(
  content: JSONContent,
  mapSource: (src: string) => string,
  ensureImageKeyId = false,
): JSONContent {
  const mapped = { ...content }
  if (content.type === 'image') {
    const attrs = content.attrs ?? {}
    const src = typeof attrs.src === 'string'
      ? attrs.src
      : ''
    const mappedAttrs: NonNullable<JSONContent['attrs']> = {
      ...attrs,
      src: mapSource(src),
    }
    if (ensureImageKeyId && !attrs.keyId)
      mappedAttrs.keyId = crypto.randomUUID()
    mapped.attrs = mappedAttrs
  }
  if (content.content) {
    const hasInlineContent = ['paragraph', 'heading'].includes(content.type ?? '')
      && content.content.some(child => child.type !== 'image')
    mapped.content = content.content.map((child) => {
      const mappedChild = mapImageSources(child, mapSource, ensureImageKeyId)
      if (child.type !== 'image' || child.attrs?.display != null)
        return mappedChild
      const attrs = mappedChild.attrs ?? {}
      return {
        ...mappedChild,
        attrs: {
          ...attrs,
          display: hasInlineContent
            ? 'inline'
            : 'block',
        },
      }
    })
  }
  return mapped
}

/**
 * @description 将当前论文的图片资源地址还原为文档相对路径。
 */
export function markdownImageSourceFromEditor(src: string, paperId: string, documentName: string): string {
  if (!src.startsWith('pbimg://'))
    return src

  const resource = parsePbimgUrl(src)
  if (!resource || resource.paperId !== paperId)
    return src
  if (resource.kind === 'attachment')
    return relativePastedImagePath(documentName, resource.file)
  return `./.${resource.kind}/${resource.attachmentId}/${resource.file}`
}

/**
 * @description 把 Markdown 中的粘贴图片与图表相对路径映射到受校验的 pbimg 地址。
 * @param src Markdown 图片路径。
 * @param paperId 当前论文 id。
 * @param documentName 当前编辑内容所在的附件相对路径。
 * @returns 阅读窗使用的图片地址。
 */
export function resolveImageSource(src: string, paperId: string, documentName: string): string {
  if (!paperId)
    return src
  const pastedImageFileName = pastedImageFileNameFromPath(src, documentName)
  if (pastedImageFileName)
    return pastedImageUrl(paperId, pastedImageFileName)
  const match = /^\.?\/\.(figure|table)\/([^/]+)\/([^/]+)$/.exec(src)
  if (!match)
    return src
  return figureResourceUrl(match[1] === 'table'
    ? 'table'
    : 'figure', match[2], match[3], { paper: paperId })
}
