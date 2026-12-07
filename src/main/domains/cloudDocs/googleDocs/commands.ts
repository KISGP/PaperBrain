import type { Cmd } from '@main/app/backend'
import { cancelConnect, connect, connectionStatus, disconnect, listDocuments, openDocument, setClientId } from '@main/domains/cloudDocs/googleDocs/service'

/**
 * @description 校验可选的 Google Drive 分页标记。
 * @param value IPC 传入的分页标记。
 * @returns 合法的分页标记；未传入时返回 undefined。
 */
function optionalPageToken(value: unknown): string | undefined {
  if (value == null)
    return undefined
  if (typeof value !== 'string' || !value || value.length > 4096)
    throw new TypeError('Google Docs 分页标记无效。')
  return value
}

/**
 * @description 校验跨进程传入的 Google Drive 文件标识。
 * @param value IPC 传入的文件标识。
 * @returns 可用于构造 Google Docs 地址的文件标识。
 */
function readFileId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,256}$/.test(value))
    throw new TypeError('Google Docs 文件标识无效。')
  return value
}

/**
 * @description 校验跨进程传入的 Google OAuth Client ID 字符串。
 * @param value IPC 传入的客户端标识。
 * @returns 已去除首尾空白的客户端标识。
 */
function readClientId(value: unknown): string {
  if (typeof value !== 'string' || value.length > 256)
    throw new TypeError('Google OAuth Client ID 无效。')
  return value.trim()
}

/**
 * @description Google Docs 授权与文档列表命令。
 */
export const commands: Record<string, Cmd> = {
  google_docs_status: d => connectionStatus(d.core),
  google_docs_set_client_id: (d, a) => {
    const { clientSecret } = a
    if (clientSecret !== undefined && typeof clientSecret !== 'string')
      throw new TypeError('Google OAuth Client Secret 无效。')
    return setClientId(d.core, readClientId(a.clientId), clientSecret?.trim())
  },
  google_docs_connect: d => connect(d.core),
  google_docs_cancel: () => cancelConnect(),
  google_docs_disconnect: d => disconnect(d.core),
  google_docs_list: (d, a) => listDocuments(d.core, optionalPageToken(a.pageToken)),
  google_docs_open: (_d, a) => openDocument(readFileId(a.fileId)),
}
