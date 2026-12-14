/**
 * @description 检索 worker 入口（UtilityProcess 宿主）：local.sqlite 读写 + server.sqlite 只读，
 * 承载本地文库全文索引的扫描、查询与拼写词表。主进程经 postMessage 请求-响应驱动，
 * spawn 参数为 <dataDir>。
 */

import { join } from 'node:path'
import { LibrarySearch } from '@main/domains/search/local/library'
import { type WorkerRequest, type WorkerResponse } from '@main/domains/search/local/protocol'
import { closeSqlite, type DbHandle, openLocalConn, openSqlite } from '@main/infra/db/client'

// utility 进程的宿主消息端口（Electron 未在 NodeJS.Process 主类型上声明，显式收窄）
const parentPort = (process as unknown as {
  parentPort: {
    postMessage: (msg: WorkerResponse) => void
    on: (ev: 'message', cb: (e: { data: WorkerRequest }) => void) => void
  }
}).parentPort

const dataDir = process.argv[2] ?? ''
if (!dataDir) {
  console.error('检索 worker 缺少启动参数（dataDir）')
  process.exit(1)
}

let serverDb: DbHandle['raw'] | undefined
let localDb: DbHandle['raw']
try {
  serverDb = openSqlite(join(dataDir, 'server.sqlite'), true).raw
  localDb = openLocalConn(dataDir, { createDir: false }).raw
}
catch (error) {
  if (serverDb)
    closeSqlite(serverDb)
  console.error(`检索 worker 打开数据库失败: ${String((error as Error)?.message ?? error)}`)
  process.exit(1)
}

const search = new LibrarySearch(serverDb, localDb, dataDir, msg => parentPort.postMessage(msg))

parentPort.on('message', (e) => {
  const msg = e.data
  switch (msg.type) {
    case 'search': {
      try {
        const r = search.search(msg.query, msg.cursor, msg.limit)
        parentPort.postMessage({
          type: 'search:ok',
          reqId: msg.reqId,
          items: r.items,
          has_more: r.has_more,
          next: r.next,
          progress: r.progress,
        })
      }
      catch (error) {
        parentPort.postMessage({
          type: 'search:err',
          reqId: msg.reqId,
          message: error instanceof Error
            ? error.message
            : String(error),
        })
      }
      return
    }
    case 'refresh':
      try {
        parentPort.postMessage({
          type: 'refresh:ok',
          reqId: msg.reqId,
          progress: search.refresh(msg.rebuild),
        })
      }
      catch (error) {
        const message = error instanceof Error
          ? error.message
          : String(error)
        parentPort.postMessage({
          type: 'refresh:ok',
          reqId: msg.reqId,
          progress: {
            indexing: false,
            total: 0,
            completed: 0,
            failed: 0,
            error: message,
          },
        })
      }
      return
    case 'dirty':
      search.markDirty()
  }
})
