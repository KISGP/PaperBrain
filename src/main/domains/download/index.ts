// download 域出口门面：PDF 下载（含提取编排）、取消与端口类型在此收敛，其他域不得深入本域内部模块。
export {
  cancelAllDownloads,
  cancelDownload,
} from './service'
export type { AttachmentSink, DownloadDeps, PaperLocator } from './types'
export {
  downloadPdf,
  downloadPdfFromUrl,
  type DownloadWorkflowDeps,
  type ExtractHooks,
} from './workflows'
