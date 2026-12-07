import { type Cmd } from '@main/app/backend'
import { closeTencentDocsEditors, openTencentDocsEditor } from '@main/domains/cloudDocs/tencentDocs/editor'
import {
  appendDocument,
  connectionStatus,
  createDocument,
  disconnect,
  documentUrl,
  finishAuthorization,
  isSmartDocument,
  listDocuments,
  openDocument,
  startAuthorization,
} from '@main/domains/cloudDocs/tencentDocs/service'

/**
 * @description 校验腾讯文档跨进程标识。
 */
function readId(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\s\p{Cc}]{1,512}$/u.test(value))
    throw new TypeError('腾讯文档标识无效。')
  return value
}

/**
 * @description 腾讯文档授权、目录和编辑命令。
 */
export const commands: Record<string, Cmd> = {
  tencent_docs_status: d => connectionStatus(d.core),
  tencent_docs_authorize: d => startAuthorization(d.core),
  tencent_docs_finish_authorization: d => finishAuthorization(d.core),
  tencent_docs_disconnect: async (d) => {
    await closeTencentDocsEditors(d.editorTabs)
    disconnect(d.core)
  },
  tencent_docs_list: (d, a) => {
    const { start = 0, folderId } = a
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0)
      throw new TypeError('腾讯文档分页位置无效。')
    return listDocuments(d.core, folderId === undefined
      ? undefined
      : readId(folderId), start)
  },
  tencent_docs_create: (d, a) => {
    const title = typeof a.title === 'string'
      ? a.title.trim()
      : ''
    if (!title || title.length > 36)
      throw new TypeError('请输入 1 至 36 字的腾讯文档标题。')
    return createDocument(d.core, title, a.folderId === undefined
      ? undefined
      : readId(a.folderId))
  },
  tencent_docs_is_smart_document: (d, a) => isSmartDocument(d.core, readId(a.fileId)),
  tencent_docs_append: (d, a) => {
    if (typeof a.content !== 'string' || !a.content.trim() || a.content.length > 100_000)
      throw new TypeError('请输入有效的腾讯文档正文。')
    return appendDocument(d.core, readId(a.fileId), a.content)
  },
  tencent_docs_open: (_d, a) => openDocument(a.url),
  tencent_docs_open_editor: (d, a) => {
    const url = documentUrl(a.url)
    if (!url)
      throw new TypeError('腾讯文档地址无效。')
    if (typeof a.title !== 'string')
      throw new TypeError('腾讯文档标题无效。')
    const title = a.title.trim().slice(0, 256) || '腾讯文档'
    return openTencentDocsEditor(d.editorTabs, readId(a.fileId), url, title)
  },
}
