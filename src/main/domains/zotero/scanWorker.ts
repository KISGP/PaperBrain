/**
 * @description Zotero 本地库扫描 worker 入口（UtilityProcess 宿主）：四表读取与附件文件枚举不占主进程。
 */

import { deflateSync } from 'node:zlib'
import { scanZoteroLibraryCore } from '@main/domains/zotero/scanCore'
import { type ZoteroBatch } from '@main/domains/zotero/scanTypes'

interface ScanRequest { type: 'scan', directory: string }

// utility 进程的宿主消息端口（Electron 未在 NodeJS.Process 主类型上声明，显式收窄）
const parentPort = (process as unknown as {
  parentPort: {
    postMessage: (msg: unknown) => void
    on: (ev: 'message', cb: (e: { data: ScanRequest }) => void) => void
  }
}).parentPort

parentPort.on('message', (e) => {
  const msg = e.data
  if (msg?.type !== 'scan')
    return
  scanZoteroLibraryCore(msg.directory).then(
    (items) => {
      for (let i = 0; i < items.length; i += 128) {
        const rows = items.slice(i, i + 128)
        const batch: ZoteroBatch = {
          ids: rows.map(row => row.id),
          data: deflateSync(JSON.stringify(rows), { level: 1 }),
          attachments: rows.reduce((sum, row) => sum + row.files.length, 0),
        }
        parentPort.postMessage({ type: 'batch', batch })
      }
      parentPort.postMessage({ type: 'result' })
    },
  ).catch((error: unknown) => parentPort.postMessage({
    type: 'error',
    message: String((error as Error)?.message ?? error),
  }))
})
