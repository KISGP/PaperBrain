/**
 * @description download 域命令：PDF 下载与取消。
 */

import { type Cmd } from '@main/app/backend'

/**
 * @description download 域 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  download_pdf: (d, a) => d.download.start(String(a.id)),
  download_pdf_from_url: (d, a) => d.download.start(String(a.id), String(a.url)),
  cancel_download: (d, a) => {
    d.download.cancel(String(a.id))
    return { ok: true }
  },
}
