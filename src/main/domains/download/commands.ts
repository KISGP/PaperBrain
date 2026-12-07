/**
 * @description download 域命令：PDF 下载与取消；下载编排（成功后补提取任务）在域内 workflows。
 */

import type { Cmd } from '@main/app/backend'
import { cancelDownload } from '@main/domains/download/service'
import { downloadPdf, downloadPdfFromUrl } from '@main/domains/download/workflows'

/**
 * @description download 域 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  download_pdf: (d, a) => downloadPdf(d.download, String(a.id)),
  download_pdf_from_url: (d, a) => downloadPdfFromUrl(d.download, String(a.id), String(a.url)),
  cancel_download: (d, a) => cancelDownload(String(a.id)),
}
