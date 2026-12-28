import { pastedImageFileNameFromPath, relativePastedImagePath } from '@shared/lib/markdownImages'
import { figureResourceUrl, parsePbimgUrl, pastedImageUrl } from '@shared/lib/pbimg'
import { type JSONContent } from '@tiptap/core'
import { type Editor } from '@tiptap/react'

interface BlockOutput {
  json: JSONContent
  text: string
  previous?: JSONContent
  index: number
}

const outputs = new WeakMap<Editor, {
  paperId: string
  documentName: string
  blocks: WeakMap<object, BlockOutput>
}>()

/**
 * @description 按 ProseMirror 不可变顶层节点复用序列化结果。连续空段依赖前一节点，图片依赖文档路径。
 */
export function currentMarkdown(editor: Editor, paperId = '', documentName = ''): string {
  const markdown = editor.markdown
  if (!markdown)
    return editor.getMarkdown()
  let cache = outputs.get(editor)
  if (!cache || cache.paperId !== paperId || cache.documentName !== documentName) {
    cache = {
      paperId,
      documentName,
      blocks: new WeakMap(),
    }
    outputs.set(editor, cache)
  }
  const { blocks } = cache
  const content: JSONContent[] = []
  const parent = { type: 'doc', content }
  const parts: string[] = []
  editor.state.doc.forEach((node, _offset, index) => {
    const previous = content[index - 1]
    const saved = blocks.get(node)
    const json = saved?.json ?? mapImageSources(
      node.toJSON() as JSONContent,
      src => markdownImageSourceFromEditor(src, paperId, documentName),
    )
    content.push(json)
    if (saved && saved.previous === previous && saved.index === index) {
      parts.push(saved.text)
      return
    }
    const text = markdown.renderNodes(json, parent, '', index)
    blocks.set(node, { json, text, previous, index })
    parts.push(text)
  })
  // 与 Document 的段间分隔及 MarkdownManager 的空文档规则保持一致。
  return parts.some(part => part.replaceAll('&nbsp;', '').replaceAll('\u00A0', '').trim())
    ? parts.join('\n\n')
    : ''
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
