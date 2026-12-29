import { join } from 'node:path'
import { type Core } from '@main/infra/core'
import { type SyncRunResult } from '@shared/sync'
import Database from 'better-sqlite3'

let activeSync: Promise<SyncRunResult> | null = null

/**
 * @description 判断同步是否持有文库快照，供需避开同步写入的本地提交判断。
 */
export function isSyncRunning(): boolean {
  return activeSync !== null
}

/**
 * @description 串行执行一项同步操作，合并定时、手动和冲突裁决触发。
 * @param operation 待执行的同步操作。
 * @param queueWhenBusy 已有同步时是否排队等待后再执行。
 * @returns 操作结果。
 */
export function runExclusive(
  operation: () => Promise<SyncRunResult>,
  queueWhenBusy = false,
): Promise<SyncRunResult> {
  if (activeSync) {
    if (!queueWhenBusy)
      return activeSync
    const current = activeSync
    return current.catch(() => undefined).then(() => runExclusive(operation, true))
  }
  activeSync = operation().finally(() => {
    activeSync = null
  })
  return activeSync
}

/**
 * @description 通过 dataDir 下的 SQLite 独占事务阻止多个进程同时同步。
 * @param core 当前文库上下文。
 * @param operation 需要互斥执行的同步操作。
 * @returns 操作结果。
 * @remarks 进程退出时 SQLite 会释放独占锁。
 */
export async function withSyncLock<T>(core: Core, operation: () => Promise<T>): Promise<T> {
  const lock = openSyncLock(core)
  try {
    return await operation()
  }
  finally {
    lock.close()
  }
}

/**
 * @description 打开并持有同步专用 SQLite 独占锁，关闭连接时释放。
 */
export function openSyncLock(core: Core): Database.Database {
  const lock = new Database(join(core.dataDir, '.sync.lock.sqlite'))
  try {
    lock.pragma('busy_timeout = 1500')
    lock.exec('BEGIN EXCLUSIVE')
  }
  catch (error) {
    lock.close()
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'SQLITE_BUSY') {
      throw new Error('此文库正在另一个 PaperBrain 进程中同步')
    }
    throw error
  }
  return lock
}
