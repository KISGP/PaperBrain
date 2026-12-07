/**
 * @description download 域出口门面：PDF 下载（含提取编排）、取消与端口类型在此收敛，其他域不得深入本域内部模块。
 */

export { commands } from './commands'
export {
  cancelAllDownloads,
  cancelDownload,
} from '@main/domains/download/service'
export type { AttachmentSink, DownloadDeps, PaperLocator } from '@main/domains/download/types'

export {
  downloadPdf,
  downloadPdfFromUrl,
  type DownloadWorkflowDeps,
  type ExtractHooks,
} from '@main/domains/download/workflows'
