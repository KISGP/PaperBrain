import { join } from 'node:path'
import { type AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import { type Core } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { serialWorker } from '@main/infra/serialWorker'
import { type FormulaRegionRect } from '@shared/types'
import { type CropJob } from './cropWorker'

const crop = serialWorker<CropJob, { data: string, mimeType: string }>(join(__dirname, 'cropWorker.js'))

/**
 * @description 「添加到聊天」区域截图：按论文附件 + 页码 + pt 矩形现场渲染裁剪。
 * @param core 存储上下文。
 * @param files 附件行读取端口。
 * @throws 附件不存在、非 PDF、文件缺失或区域无效时抛错。
 */
export async function cropChatImage(
  core: Core,
  files: AttachmentFiles,
  args: { paperId: string, fileName: string, page: number, rect: FormulaRegionRect },
): Promise<{ data: string, mimeType: string }> {
  const view = files.getAttachmentByItem(args.paperId, args.fileName)
  if (!view)
    throw new Error('PDF 附件不存在')
  if (String(view.ext).toLowerCase() !== 'pdf')
    throw new Error('仅支持 PDF 页面区域截图')
  const att = files.getAttachment(view.id)
  if (!att)
    throw new Error('PDF 附件不存在')
  const pdfPath = attachmentPath(core, args.paperId, String(att.file_name))
  return crop({ pdfPath, page: args.page, rect: args.rect })
}
