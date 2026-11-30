// 附件域命令：入库复制、清单、PDF 读取、文本附件读写、笔记/画布新建、打开/显示、
// 改名/移动/删除（含子文件夹）与主附件切换；入库后的提取编排在 app/workflows。
import type { AttachmentSource } from '@shared/types'
import type { Cmd } from '../../app/backend'
import { attachFiles } from '../../app/workflows/attachFiles'
import * as attachments from './service'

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
 * @description 附件域 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  list_attachments: (d, a) => attachments.listAttachments(d.core, String(a.id)),
  attach_file: (d, a) => attachFiles(
    d,
    String(a.id),
    parseAttachmentSources(a.sources),
    parseAttachmentDirectories(a.directories),
  ),
  cancel_attachment_copy: (_d, a) => attachments.cancelAttachmentCopy(String(a.batchId)),
  read_pdf: (d, a) => attachments.readPdf(d.core, String(a.id), String(a.name)),
  read_text: (d, a) => attachments.readText(d.core, String(a.id), String(a.name)),
  write_text: (d, a) =>
    attachments.writeText(d.core, String(a.id), String(a.name), String(a.content ?? '')),
  create_note: (d, a) => attachments.createNote(d.core, String(a.id)),
  create_canvas: (d, a) => attachments.createCanvas(d.core, String(a.id)),
  open_attachment: (d, a) => attachments.openAttachment(d.core, String(a.id), String(a.name)),
  rename_attachment: (d, a) =>
    attachments.renameAttachment(d.core, String(a.id), String(a.oldName), String(a.newName)),
  move_attachment: (d, a) =>
    attachments.moveAttachment(
      d.attachmentDeps,
      String(a.id),
      String(a.oldName),
      String(a.folderName),
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  rename_attachment_folder: (d, a) =>
    attachments.renameAttachmentFolder(
      d.attachmentDeps,
      String(a.id),
      String(a.folderName),
      String(a.newName),
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  delete_attachment_folder: (d, a) =>
    attachments.deleteAttachmentFolder(
      d.attachmentDeps,
      String(a.id),
      String(a.folderName),
      a.permanent === true,
      optionalString(a.ignoreLatexWorkspaceRoot),
    ),
  delete_attachment: (d, a) =>
    attachments.deleteAttachment(d.attachmentDeps, String(a.id), String(a.name), a.permanent === true),
  reveal_attachment: (d, a) =>
    attachments.revealAttachment(
      d.core,
      String(a.id),
      String(a.name ?? ''),
      a.target === 'directory'
        ? 'directory'
        : 'file',
    ),
  set_main_attachment: (d, a) =>
    attachments.setMainAttachment(d.attachmentDeps, String(a.id), String(a.attachmentId)),
}
