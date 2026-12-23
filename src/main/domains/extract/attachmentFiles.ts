/**
 * @description extract 域的附件读取端口：实现由 app 装配层注入，本域不引用 papers/attachments 实现。
 * 附件行（id 键，含归属论文与文件名）。
 */

export interface AttachmentFileRow {
  id: string
  item_id: string
  ext: string
  file_name: string
  isMain: boolean
}

/**
 * @description 附件摘要行（论文内清单与缺省 PDF 选择用）。
 */
export interface AttachmentFileEntry {
  id: string
  ext: string
  fileName: string
  isMain: boolean
}

/**
 * @description 附件行按文件名定位的结果。
 */
export interface AttachmentFileKey {
  id: string
  ext: string
  isMain: boolean
}

/**
 * @description 生成任务持有的附件写入快照。
 */
export interface PreparedAttachment {
  attachmentId: string | null
  version: string | null
  validate: () => void
  commit: (draft: string) => void
}

/**
 * @description 提取域读取附件行的端口。
 */
export interface AttachmentFiles {
  getAttachment: (attachmentId: string) => AttachmentFileRow | null
  getAttachmentByItem: (paperId: string, fileName: string) => AttachmentFileKey | null
  listAttachments: (paperId: string) => AttachmentFileEntry[]
  pdfRepairBatch: (after: string, limit: number) => Array<{ id: string, paperId: string, fileName: string }>
  defaultPdfAttachment: (paperId: string) => AttachmentFileEntry | null
  prepareAttachment: (paperId: string, fileName: string) => PreparedAttachment
}
