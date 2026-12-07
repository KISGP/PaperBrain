/**
 * @description 下载编排：下载成功后补齐该论文的提取任务；提取钩子由装配层注入，本域不引用 extract 实现。
 */

import { downloadPdf as serviceDownloadPdf, downloadPdfFromUrl as serviceDownloadPdfFromUrl } from '@main/domains/download/service'
import { type AttachmentSink, type PaperLocator } from '@main/domains/download/types'
import { type Emitter } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'

/**
 * @description 下载完成后需要触发的提取钩子。
 */
export interface ExtractHooks {
  onAttachmentsChanged: (paperId: string) => void
}

/**
 * @description 下载编排依赖：下载端口与提取钩子。
 */
export interface DownloadWorkflowDeps {
  emit: Emitter
  papers: PaperLocator
  attachments: AttachmentSink
  extract: ExtractHooks
}

/**
 * @description 判断下载结果是否为已落盘的成功态。
 * @param result 下载服务返回值。
 * @returns 无 error 且未取消时为 true。
 */
function isDownloaded(result: Json): boolean {
  return !('error' in result) && !('cancelled' in result)
}

/**
 * @description 下载 arXiv PDF，成功后补齐该论文的提取任务。
 * @param deps 下载编排依赖。
 * @param id 论文 id。
 * @returns 下载结果，形状与下载服务一致。
 * @remarks 仅在下载成功时触发提取补行；已有在途任务或取消不触发。
 */
export async function downloadPdf(deps: DownloadWorkflowDeps, id: string): Promise<Json> {
  const result = await serviceDownloadPdf(deps, id)
  if (isDownloaded(result))
    deps.extract.onAttachmentsChanged(id)
  return result
}

/**
 * @description 按直链下载 PDF，成功后补齐该论文的提取任务。
 * @param deps 下载编排依赖。
 * @param id 论文 id。
 * @param url PDF 直链。
 * @returns 下载结果，形状与下载服务一致。
 * @remarks 仅在下载成功时触发提取补行；已有在途任务或取消不触发。
 */
export async function downloadPdfFromUrl(
  deps: DownloadWorkflowDeps,
  id: string,
  url: string,
): Promise<Json> {
  const result = await serviceDownloadPdfFromUrl(deps, id, url)
  if (isDownloaded(result))
    deps.extract.onAttachmentsChanged(id)
  return result
}
