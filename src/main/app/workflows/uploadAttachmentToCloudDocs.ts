import type { CloudDocsProvider, CloudDocsUploadResult } from '@shared/cloudDocs'
import type { Core } from '../../infra/core'
import { basename } from 'node:path'
import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs'
import { isNoteAttachment } from '@shared/lib/attachmentKinds'
import { getAttachmentByItem } from '../../domains/attachments/repos'
import { readText } from '../../domains/attachments/service'
import { FeishuMarkdownImportError, importMarkdown as importFeishuMarkdown } from '../../domains/cloudDocs/feishu/service'
import { importMarkdown as importGoogleMarkdown } from '../../domains/cloudDocs/googleDocs/service'
import { appendDocument, createDocument } from '../../domains/cloudDocs/tencentDocs/service'

/**
 * @description 查找嵌套代码块在源文档中的末尾。
 * @remarks 词法器会去掉引用和列表前缀，需按非空行匹配。
 */
function nestedCodeEnd(source: string, raw: string, cursor: number, blockEnd: number): number {
  for (const line of raw.split('\n')) {
    const text = line.trim()
    if (!text)
      continue
    const start = source.indexOf(text, cursor)
    if (start === -1 || start + text.length > blockEnd)
      return blockEnd
    cursor = start + text.length
  }
  return cursor
}

/**
 * @description 将本地 Markdown 图片替换为图注，保留其他正文和网络图片引用。
 * @remarks PaperBrain 生成的图表已有独立图注，直接移除其图片标记。
 */
async function prepareMarkdown(markdown: string): Promise<{ body: string, omittedImages: boolean }> {
  if (!markdown.includes('!['))
    return { body: markdown, omittedImages: false }

  const { MarkdownManager } = await import('@tiptap/markdown')
  const marked = new MarkdownManager({ extensions: [] }).instance
  const source = markdown.replace(/\r\n?/g, '\n')
  const blocks = marked.lexer(source)
  const edits: Array<{ start: number, end: number, text: string }> = []
  let blockCursor = 0

  for (const block of blocks) {
    const blockStart = source.indexOf(block.raw, blockCursor)
    if (blockStart === -1)
      continue
    const blockEnd = blockStart + block.raw.length
    blockCursor = blockEnd
    let cursor = blockStart

    void marked.walkTokens([block], (token) => {
      if (token.type !== 'image' && token.type !== 'code' && token.type !== 'codespan' && token.type !== 'escape')
        return
      const start = source.indexOf(token.raw, cursor)
      const end = start + token.raw.length
      if (start === -1 || end > blockEnd) {
        if (token.type === 'code')
          cursor = nestedCodeEnd(source, token.raw, cursor, blockEnd)
        return
      }
      cursor = end
      if (token.type !== 'image' || typeof token.href !== 'string' || /^https?:\/\//i.test(token.href))
        return

      const hasExportedCaption = /^\.\/\.(?:figure|table)\//.test(token.href) && source.startsWith('\n\n*', end)
      const alt: unknown = token.text
      const caption = typeof alt === 'string' && alt.trim()
      edits.push({
        start,
        end,
        text: hasExportedCaption
          ? ''
          : caption || '（本地图像）',
      })
    })
  }

  if (!edits.length)
    return { body: markdown, omittedImages: false }

  let body = ''
  let cursor = 0
  for (const edit of edits) {
    body += source.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  return { body: body + source.slice(cursor), omittedImages: true }
}

/**
 * @description 按标题长度上限截取附件名，保留末尾完整字符。
 */
function documentTitle(name: string, max: number): string {
  const fileName = basename(name)
  const title = fileName.slice(0, fileName.lastIndexOf('.')).trim() || '无标题文档'
  return title.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '')
}

/**
 * @description 将已登记的 Markdown 附件正文导入所选平台的个人根目录。
 * @param core 当前资料库的应用核心。
 * @param paperId 附件所属论文标识。
 * @param name 附件在论文目录内的相对路径。
 * @param provider 目标文档服务。
 * @returns 新建文档及正文导入状态。
 */
export async function uploadAttachmentToCloudDocs(core: Core, paperId: string, name: string, provider: CloudDocsProvider): Promise<CloudDocsUploadResult> {
  if (!isNoteAttachment(name))
    throw new Error('请选择 Markdown 附件。')
  if (!getAttachmentByItem(core.handle, paperId, name))
    throw new Error('Markdown 附件不存在。')

  const markdown = readText(core, paperId, name)
  const limit = provider === CLOUD_DOCS_PROVIDER.tencent
    ? 100_000
    : 2_000_000
  if (provider !== CLOUD_DOCS_PROVIDER.google && markdown.length > limit)
    throw new Error(`Markdown 超出该平台的 ${limit.toLocaleString()} 字符导入上限。`)
  if (provider === CLOUD_DOCS_PROVIDER.google && Buffer.byteLength(markdown, 'utf8') > 5 * 1024 * 1024)
    throw new Error('Markdown 超过 Google Docs 单次导入的 5 MB 上限。')
  const { body, omittedImages } = await prepareMarkdown(markdown)
  if (!body.trim())
    throw new Error('Markdown 附件没有可导入的正文。')

  switch (provider) {
    case CLOUD_DOCS_PROVIDER.feishu: {
      try {
        const file = await importFeishuMarkdown(core, documentTitle(name, 100), body)
        return { id: file.token, title: file.name, omittedImages }
      }
      catch (error) {
        if (!(error instanceof FeishuMarkdownImportError))
          throw error
        return {
          id: error.file.token,
          title: error.file.name,
          omittedImages,
          incomplete: error.message,
        }
      }
    }
    case CLOUD_DOCS_PROVIDER.tencent: {
      const file = await createDocument(core, documentTitle(name, 36))
      const document = {
        id: file.id,
        title: file.title,
        url: file.url,
        omittedImages,
      }
      try {
        await appendDocument(core, file.id, body)
      }
      catch (error) {
        const detail = error instanceof Error
          ? error.message
          : '请打开云文档检查。'
        return { ...document, incomplete: `智能文档已创建，但正文写入未完成：${detail}` }
      }
      return document
    }
    case CLOUD_DOCS_PROVIDER.google: {
      const file = await importGoogleMarkdown(core, documentTitle(name, 255), body)
      return { id: file.id, title: file.name, omittedImages }
    }
  }
}
