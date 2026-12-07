/**
 * @description 本机缓存：dataDir/cache.json，顶层按命名空间分段，只存与用户数据无关的本机信息（如 agent 探测结果）。
 * 读写经 lowdb（原子写）；文件损坏或结构异常时降级为空缓存并记日志，下次写入覆盖。
 */

import { join } from 'node:path'
import log from 'electron-log/main'
import { Low } from 'lowdb'
import { JSONFile } from 'lowdb/node'

const cacheLog = log.scope('cache')

/**
 * @description 缓存文件顶层结构：命名空间键 → 该段的任意 JSON 值。
 */
export type CacheShape = Record<string, unknown>

let cacheDir = ''
let dbPromise: Promise<Low<CacheShape>> | null = null

/**
 * @description 绑定缓存根目录（装配后端时调用一次；dataDir 已由 openConn 建好）。
 * @param dataDir 存储根目录（userData/storage）。
 */
export function initCache(dataDir: string): void {
  cacheDir = dataDir
  dbPromise = null
}

/**
 * @description 缓存文件绝对路径；未初始化则抛错。
 */
function cacheFile(): string {
  if (!cacheDir)
    throw new Error('cache 未初始化：initCache 尚未调用')
  return join(cacheDir, 'cache.json')
}

/**
 * @description 打开（首次惰性、进程内复用）缓存库；文件损坏时重置为空库。
 */
async function openDb(): Promise<Low<CacheShape>> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = new Low<CacheShape>(new JSONFile<CacheShape>(cacheFile()), {})
      try {
        await db.read()
      }
      catch (err) {
        cacheLog.warn(`缓存文件读取失败，重置为空缓存: ${String((err as Error)?.message ?? err)}`)
        db.data = {}
      }
      return db
    })()
  }
  return dbPromise
}

/**
 * @description 读取某命名空间段的缓存值。
 * @param key 命名空间键。
 * @returns 该段的值；不存在或读取失败返回 undefined。
 */
export async function readCacheSection<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb()
    return db.data[key] as T | undefined
  }
  catch (err) {
    cacheLog.warn(`读取缓存段失败 key=${key}: ${String((err as Error)?.message ?? err)}`)
    return undefined
  }
}

/**
 * @description 写入某命名空间段的缓存值（整体覆盖该段，原子写）。
 * @param key 命名空间键。
 * @param value 该段的 JSON 值。
 */
export async function writeCacheSection(key: string, value: unknown): Promise<void> {
  const db = await openDb()
  db.data[key] = value
  await db.write()
}
