// download 域命令：PDF 下载与取消；下载后的提取编排在 app/workflows。
import type { Cmd } from '../../app/backend'
import { downloadPdf, downloadPdfFromUrl } from '../../app/workflows/downloadPdf'
import { cancelDownload } from './service'

/**
 * @description download 域 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  download_pdf: (d, a) => downloadPdf(d.download, String(a.id)),
  download_pdf_from_url: (d, a) => downloadPdfFromUrl(d.download, String(a.id), String(a.url)),
  cancel_download: (d, a) => cancelDownload(String(a.id)),
}
