/**
 * @description 附件域端口：标签占用判定与跨域副作用由 app 装配层实现，本域不引用 extract/tabs 实现。
 */

import { type Core, type Emitter } from '@main/infra/core'
import { type DbHandle } from '@main/infra/db/client'

/**
 * @description 附件读取标签占用判定面。
 */
export interface AttachmentUsage {
  /**
   * @description 判断附件是否被阅读标签或 LaTeX 工作区占用。
   * @param paperId 论文 id。
   * @param fileName 附件相对路径。
   * @param ignoredLatexWorkspaceRoot 本次操作发起方的 LaTeX 工作区目录，不作为占用项。
   */
  isDocTabOpen: (paperId: string, fileName: string, ignoredLatexWorkspaceRoot?: string) => boolean
}

/**
 * @description 附件操作引发的跨域副作用面。
 */
export interface AttachmentHooks {
  /**
   * @description 取消附件在途提取任务。
   * @param paperId 论文 id。
   * @param fileName 附件相对路径。
   * @returns 命中的附件 id；附件不存在返回 null。
   */
  cancelForFile: (paperId: string, fileName: string) => string | null
  /**
   * @description 附件清单变化后补齐提取任务。
   * @param paperId 论文 id。
   */
  onAttachmentsChanged: (paperId: string) => void
  /**
   * @description 清理附件对应的图表截图目录。
   * @param core 存储上下文。
   * @param paperId 论文 id。
   * @param attachmentId 附件 id。
   */
  removeSourceDir: (core: Core, paperId: string, attachmentId: string) => void
  /**
   * @description 把提取任务中的单个 PDF 绝对路径改写到新位置。
   * @param localHandle 本机库句柄。
   * @param from 旧路径。
   * @param to 新路径。
   */
  rewritePdfPath: (localHandle: DbHandle, from: string, to: string) => void
  /**
   * @description 把提取任务中的 PDF 绝对路径前缀改写到新目录。
   * @param localHandle 本机库句柄。
   * @param from 旧前缀。
   * @param to 新前缀。
   */
  rewritePdfPathPrefix: (localHandle: DbHandle, from: string, to: string) => void
}

/**
 * @description 附件业务依赖：存储上下文、事件广播、端口与跨域副作用入口。
 */
export interface AttachmentDeps {
  core: Core
  emit: Emitter
  usage: AttachmentUsage
  hooks: AttachmentHooks
  // 本机提取数据清理（extract_tasks/layout_page_cache 跨库无 FK）。
  extractor: { purgeAttachmentData: (attachmentId: string) => void }
  // 翻译编排取消。
  trans: { cancel: (attachmentId: string) => void }
}
