import { type DbHandle } from './client'

/**
 * @description 在写入恢复记录时临时启用 SQLite 的完整同步模式。
 * @remarks 须在开启目标连接事务前调用。
 */
export function writeDurably<T>(handle: DbHandle, write: () => T): T {
  if (handle.raw.inTransaction)
    throw new Error('持久化写入必须在事务开始前进入')
  const previous = handle.raw.pragma('synchronous', { simple: true }) as number
  if (previous >= 2)
    return write()
  handle.raw.pragma('synchronous = FULL')
  try {
    return write()
  }
  finally {
    handle.raw.pragma(`synchronous = ${previous}`)
  }
}
