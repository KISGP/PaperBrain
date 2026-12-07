/**
 * @description Zotero 扫描 worker 的主进程侧客户端：单次 spawn，结果/错误/超时三路结算后回收进程。
 */

import type { ZoteroItem } from '@main/domains/zotero/scanTypes'
import { join } from 'node:path'
import { utilityProcess } from 'electron'

/** 扫描整体超时：大库四表读取通常数秒，超时视为异常并回收 worker。 */
const SCAN_TIMEOUT_MS = 120_000

/**
 * @description 在 UtilityProcess 中只读扫描 Zotero 数据目录。
 * @param directory Zotero 数据目录。
 * @returns 扫描条目列表。
 * @remarks 同步 SQLite 全表读取与附件目录枚举移出主进程，避免大库扫描冻结窗口；worker 侧抛错转 reject。
 */
export function scanZoteroInWorker(directory: string): Promise<ZoteroItem[]> {
  return new Promise((resolve, reject) => {
    let settled = false
    const child = utilityProcess.fork(join(__dirname, 'zoteroScanWorker.js'), [], {
      serviceName: 'zotero-scan-worker',
    })
    const timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      child.kill()
      reject(new Error('Zotero 扫描超时，请重试'))
    }, SCAN_TIMEOUT_MS)
    const finish = (fn: () => void) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      try {
        child.kill()
      }
      catch { /* 已退出 */ }
      fn()
    }
    child.on('message', (msg: unknown) => {
      const m = msg as { type?: string, items?: ZoteroItem[], message?: string }
      if (m?.type === 'result')
        finish(() => resolve(m.items ?? []))
      else if (m?.type === 'error')
        finish(() => reject(new Error(m.message || 'Zotero 扫描失败')))
    })
    child.once('exit', (code) => {
      if (!settled)
        finish(() => reject(new Error(`Zotero 扫描进程异常退出（code=${code ?? 'unknown'}）`)))
    })
    try {
      child.postMessage({ type: 'scan', directory })
    }
    catch (error) {
      finish(() => reject(error instanceof Error
        ? error
        : new Error(String(error))))
    }
  })
}
