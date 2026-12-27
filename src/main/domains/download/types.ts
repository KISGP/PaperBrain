/**
 * @description download 域端口：论文定位与附件落点由 app 装配层实现，本域不引用 papers/attachments 实现。
 */

import { type Emitter } from '@main/infra/core'

/**
 * @description 下载所需的论文定位面。
 */
export interface PaperLocator {
  /**
   * @description 按 id 取论文的标题与来源链接。
   * @param id 论文 id。
   * @returns 标题与来源链接；论文不存在返回 null。
   */
  getPaper: (id: string) => { title?: string | null, url?: string | null } | null
}

/**
 * @description 下载落点与附件登记面。
 */
export interface AttachmentSink {
  /**
   * @description 论文附件目录，下载临时文件与正式文件都落在此目录。
   * @param itemId 论文 id。
   * @returns 附件目录绝对路径。
   */
  folderFor: (itemId: string) => string
  /**
   * @description 记录下载目标并返回完成时的提交函数。
   * @param itemId 论文 id。
   * @param fileName 附件相对路径。
   * @remarks 旧行删除与新行插入在同一事务内完成，新行沿用旧行的主附件标记。
   */
  preparePdfDownload: (itemId: string, fileName: string) => (draft: string) => void
}

/**
 * @description PDF 下载依赖：事件广播、论文定位与附件落点。
 */
export interface DownloadDeps {
  emit: Emitter
  papers: PaperLocator
  attachments: AttachmentSink
  /** 附件成功提交后补齐提取任务。 */
  onAttachmentsChanged: (paperId: string) => void
}
