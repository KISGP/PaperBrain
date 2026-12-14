import { join } from 'node:path'
import { type AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import { type Core } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { serialWorker } from '@main/infra/serialWorker'
import { type PaperTextSource } from '@shared/types'
import { type TextJob } from './textWorker'

const readRange = serialWorker<TextJob, Awaited<ReturnType<PaperTextSource['readPages']>>>(join(__dirname, 'textWorker.js'))

/**
 * @description 装配 PaperTextSource：按论文主 PDF 附件定位文件并提取区间页文本。
 * @param core 存储上下文（附件路径经统一守卫构造）。
 * @param files 附件行读取端口。
 */
export function createPaperTextSource(core: Core, files: AttachmentFiles): PaperTextSource {
  return {
    async readPages(paperId, fromPage, toPage) {
      const att = files.defaultPdfAttachment(paperId)
      if (!att)
        throw new Error('该论文没有 PDF 附件')
      const path = attachmentPath(core, paperId, String(att.fileName))
      return readRange({ path, fromPage, toPage })
    },
  }
}
