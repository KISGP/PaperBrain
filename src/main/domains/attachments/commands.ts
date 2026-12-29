/**
 * @description 附件域命令：入库复制、清单、PDF 读取、文本附件读写和新建、打开/显示、
 * 改名/移动/删除（含子文件夹）与主附件切换；入库后的提取编排在 app/workflows。
 */

import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { type Cmd } from '@main/app/backend'
import { attachFiles, copyAttachment } from '@main/app/workflows/attachFiles'
import { recordItemAccess } from '@main/app/workflows/recordItemAccess'
import { uploadAttachmentToCloudDocs } from '@main/app/workflows/uploadAttachmentToCloudDocs'
import { coverStorage, readCover, writeCover } from '@main/domains/attachments/coverCache'
import { createNamedAttachment, restoreDocument } from '@main/domains/attachments/naming'
import { reconcileOnFocus } from '@main/domains/attachments/reconcile'
import { paperExists } from '@main/domains/attachments/repos'
import { latestPreview } from '@main/domains/latex'
import { type Core } from '@main/infra/core'
import { fileVersion } from '@main/infra/files/version'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { isCloudDocsProvider } from '@shared/cloudDocs/provider'
import { TEXT_ATTACHMENT_KINDS } from '@shared/lib/attachmentKinds'
import { coverVersion } from '@shared/lib/coverVersion'
import { type AttachmentSource } from '@shared/types'
import log from 'electron-log/main'
import { cancelAttachmentCopy } from './import'
import { deleteAttachment, deleteAttachmentFolder, moveAttachment, renameAttachment, renameAttachmentFolder } from './operations'
import { savePastedImage } from './pastedImages'
import {
  coverPdf,
  createTextAttachment,
  defaultFile,
  listAttachments,
  openAttachment,
  readPdf,
  readText,
  resolveAttachmentDrag,
  revealAttachment,
  setMainAttachment,
  writeText,
} from './service'

const uploadLog = log.scope('cloud-docs-upload')

/**
 * @description 保留指定的主 PDF，优先用编译预览代替项目内的普通 PDF 素材。
 */
function coverSource(core: Core, id: string) {
  const pdf = coverPdf(core, id)
  if (pdf?.isMain)
    return pdf
  const preview = latestPreview(core, id)
  return preview === undefined
    ? pdf ?? undefined
    : preview
}

/**
 * @description 校验附件入库 IPC 载荷的来源路径字段。
 * @param value invoke 参数中的来源清单。
 * @returns 结构合法的附件来源清单。
 */
function parseAttachmentSources(value: unknown): AttachmentSource[] {
  if (!Array.isArray(value))
    throw new TypeError('附件来源格式无效')
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new TypeError('附件来源格式无效')
    const source = entry as Record<string, unknown>
    if (typeof source.sourcePath !== 'string' || typeof source.relativePath !== 'string')
      throw new TypeError('附件来源格式无效')
    return { sourcePath: source.sourcePath, relativePath: source.relativePath }
  })
}

/**
 * @description 校验附件导入载荷中的目录相对路径。
 * @param value invoke 参数中的目录清单。
 * @returns 结构合法的目录相对路径清单。
 */
function parseAttachmentDirectories(value: unknown): string[] {
  if (value == null)
    return []
  if (!Array.isArray(value) || value.some(path => typeof path !== 'string'))
    throw new TypeError('附件目录格式无效')
  return value as string[]
}

/**
 * @description 可选参数收敛：只把非字符串值视为未传。
 * @param v IPC 参数包中的原始值。
 * @returns 字符串原样返回，其余为 undefined。
 */
function optionalString(v: unknown): string | undefined {
  return typeof v === 'string'
    ? v
    : undefined
}

/**
 * @description 校验剪贴板图片字节载荷。
 * @param value invoke 参数中的图片数据。
 * @returns 非空字节数组。
 */
function parseImageBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength === 0)
    throw new TypeError('图片数据无效')
  return value
}

/**
 * @description 附件域 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  default_attachment: (d, a) => {
    if (typeof a.id !== 'string' || !a.id)
      throw new TypeError('论文标识无效')
    return defaultFile(d.core, a.id)
  },
  cover_cache_read: async (d, a) => {
    if (typeof a.id !== 'string' || !a.id)
      throw new TypeError('论文标识无效')
    const source = coverSource(d.core, a.id)
    if (source === undefined)
      return { pdf: null, epoch: null, bytes: null }
    const pdf = Array.isArray(source)
      ? null
      : source
    try {
      const cached = await readCover(a.id, Array.isArray(source)
        ? source
        : coverVersion(source))
      return { pdf, ...cached }
    }
    catch (error) {
      log.scope('cover-cache').warn('磁盘缓存不可用，直接渲染首页', error)
      return { pdf, epoch: null, bytes: null }
    }
  },
  cover_cache_write: (d, a) => {
    const { id, version, epoch, bytes } = a
    if (typeof id !== 'string' || !id || typeof version !== 'string' || !version
      || typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || !(bytes instanceof Uint8Array)) {
      throw new TypeError('封面写入参数无效')
    }
    return writeCover(id, version, epoch, bytes, () => {
      const pdf = coverSource(d.core, id)
      return pdf && !Array.isArray(pdf)
        ? coverVersion(pdf)
        : null
    })
  },
  cover_cache_size: () => coverStorage(false),
  cover_cache_clear: async (d) => {
    await coverStorage(true)
    d.emit('cover-cache-cleared', null)
  },
  list_attachments: (d, a) => listAttachments(d.core, String(a.id)),
  resolve_attachment_drag: (d, a) => resolveAttachmentDrag(d.core, String(a.path ?? '')),
  attach_file: (d, a) => attachFiles(
    d,
    String(a.id),
    parseAttachmentSources(a.sources),
    parseAttachmentDirectories(a.directories),
  ),
  copy_attachment: (d, a) => copyAttachment(
    d,
    String(a.sourcePaperId ?? ''),
    String(a.sourceName ?? ''),
    String(a.targetPaperId ?? ''),
    String(a.targetFolderName ?? ''),
  ),
  save_pasted_image: async (d, a) => {
    if (typeof a.id !== 'string' || !a.id || typeof a.mimeType !== 'string')
      throw new TypeError('图片附件参数无效')
    const result = await savePastedImage(d.core, a.id, a.mimeType, parseImageBytes(a.data))
    d.emit('attachments-changed', {
      paperId: a.id,
      fileNames: [result.fileName],
    })
    return result
  },
  cancel_attachment_copy: (_d, a) => cancelAttachmentCopy(String(a.batchId)),
  read_pdf: (d, a) => readPdf(d.core, String(a.id), String(a.name)),
  attachment_version: async (d, a) => {
    if (typeof a.id !== 'string' || !a.id || typeof a.name !== 'string' || !a.name)
      throw new Error('附件参数无效')
    const path = attachmentPath(d.core, a.id, a.name)
    const moves = await reconcileOnFocus(d.core, a.id)
    if (moves.some(move => move.from === a.name))
      return null
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat?.isFile()
      ? fileVersion(path)
      : ''
  },
  read_text: (d, a) => readText(d.core, String(a.id), String(a.name)),
  upload_attachment_to_cloud_docs: async (d, a) => {
    if (typeof a.id !== 'string' || typeof a.name !== 'string' || !isCloudDocsProvider(a.provider)) {
      uploadLog.warn('Markdown 附件上传失败：参数无效')
      throw new TypeError('Markdown 上传参数无效。')
    }
    const startedAt = performance.now()
    const upload = {
      uploadId: randomUUID(),
      paperId: a.id,
      fileName: a.name,
      provider: a.provider,
    }
    uploadLog.info('开始上传 Markdown 附件', upload)
    try {
      const result = await uploadAttachmentToCloudDocs(d.core, a.id, a.name, a.provider)
      const completed = {
        ...upload,
        elapsedMs: Math.round(performance.now() - startedAt),
        documentId: result.id,
        omittedImages: result.omittedImages,
      }
      if (result.incomplete)
        uploadLog.warn('云文档已创建，正文写入未完成', { ...completed, reason: result.incomplete })
      else
        uploadLog.info('Markdown 附件上传成功', completed)
      return result
    }
    catch (error) {
      uploadLog.error('Markdown 附件上传失败', {
        ...upload,
        elapsedMs: Math.round(performance.now() - startedAt),
        reason: error instanceof Error
          ? error.message
          : '未知错误',
      })
      throw error
    }
  },
  write_text: (d, a) => {
    const expectedContent = a.expectedContent
    if (typeof expectedContent !== 'string')
      throw new TypeError('预期文档内容无效')
    return writeText(
      d.core,
      String(a.id),
      String(a.name),
      String(a.content ?? ''),
      expectedContent,
    )
  },
  recover_document: (d, a) => {
    const { paperId, fileName, content, copy } = a
    if (typeof paperId !== 'string' || typeof fileName !== 'string' || typeof content !== 'string' || typeof copy !== 'boolean' || !paperExists(d.core.handle, paperId))
      throw new Error('无效的恢复请求')
    const folders = fileName.split('/').slice(0, -1)
    const root = resolveFolder(d.core, paperId)
    const parents = [
      root,
      ...folders.map((_, i) => attachmentPath(d.core, paperId, folders.slice(0, i + 1).join('/'))),
    ]
    const valid = parents.every(parent => lstatSync(parent, { throwIfNoEntry: false })?.isDirectory())
    let name = fileName
    if (copy) {
      if (!lstatSync(root).isDirectory())
        throw new Error('附件目录不可用')
      const leaf = fileName.split('/').at(-1) ?? ''
      const preferred = [
        ...(valid
          ? folders
          : []),
        `副本-${leaf}`,
      ].join('/')
      name = createNamedAttachment(d.core, paperId, preferred, { text: content })
    }
    else {
      if (!valid)
        throw new Error('原目录已不存在，请另存副本')
      restoreDocument(d.core, paperId, fileName, content)
    }
    d.emit('attachments-changed', {
      paperId,
      fileNames: [name],
    })
    return name
  },
  create_text_attachment: (d, a) => {
    const kind = TEXT_ATTACHMENT_KINDS.find(value => value === a.kind)
    if (!kind)
      throw new TypeError('文本附件类型无效')
    return createTextAttachment(d.core, String(a.id), kind)
  },
  open_attachment: async (d, a) => {
    const id = String(a.id)
    await openAttachment(d.core, id, String(a.name))
    recordItemAccess(d, id)
  },
  rename_attachment: (d, a) =>
    renameAttachment(d.core, String(a.id), String(a.oldName), String(a.newName)),
  move_attachment: (d, a) =>
    moveAttachment(
      d.attachmentDeps,
      String(a.id),
      String(a.oldName),
      String(a.folderName),
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  rename_attachment_folder: (d, a) =>
    renameAttachmentFolder(
      d.attachmentDeps,
      String(a.id),
      String(a.folderName),
      String(a.newName),
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  delete_attachment_folder: (d, a) =>
    deleteAttachmentFolder(
      d.attachmentDeps,
      String(a.id),
      String(a.folderName),
      a.permanent === true,
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  delete_attachment: (d, a) =>
    deleteAttachment(d.attachmentDeps, String(a.id), String(a.name), a.permanent === true),
  reveal_attachment: (d, a) =>
    revealAttachment(
      d.core,
      String(a.id),
      String(a.name ?? ''),
      a.target === 'directory'
        ? 'directory'
        : 'file',
    ),
  set_main_attachment: (d, a) =>
    setMainAttachment(d.attachmentDeps, String(a.id), String(a.attachmentId)),
}
