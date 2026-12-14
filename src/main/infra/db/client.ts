/**
 * @description 连接层：打开 SQLite 句柄（better-sqlite3）+ drizzle 同步包装。
 * raw 供 schema 自愈/建库（DDL 域）使用，db 供领域 repo 做类型化查询。
 */

import { join } from 'node:path'
import { normalizeDoiKey, normalizePaperTitle } from '@shared/lib/paperDuplicateKeys'
import Database from 'better-sqlite3'
import { type BetterSQLite3Database, drizzle } from 'drizzle-orm/better-sqlite3'
import log from 'electron-log/main'
import { mkdirSync } from 'fs-extra'
import { customAlphabet } from 'nanoid'

export type Json = Record<string, unknown>

/**
 * @description nanoid：21 字符 URL-safe（约 126 bit 熵），items 与 attachments 同机制。
 */
const nanoid = customAlphabet('useandom-26T198340PX75pxJACKVERYMINDBUSHOLFWOLFGUIZQ', 21)
/**
 * @description 全局主键生成：21 字符 nanoid（items 与 attachments 同机制）。
 */
export function newId(): string {
  return nanoid()
}

/**
 * @description 毫秒时间戳字符串（SQLite 统一以 TEXT 存时间）。
 */
export function nowTs(): string {
  return String(Date.now())
}

export interface DbHandle {
  raw: Database.Database
  db: BetterSQLite3Database
}

/**
 * @description drizzle 同步事务回调的入参类型，供在同事务内复用的写入语句声明参数。
 */
export type Tx = Parameters<Parameters<DbHandle['db']['transaction']>[0]>[0]

/**
 * @description 过滤正则编译缓存（pattern → RegExp，非法为 null）；上限内复用，超出整体清空。
 */
const REGEX_CACHE = new Map<string, RegExp | null>()

/**
 * @description 编译并缓存不区分大小写的过滤正则。
 * @param pattern 正则源串。
 * @returns 编译结果；语法非法时返回 null。
 */
function compileFilterRegex(pattern: string): RegExp | null {
  const cached = REGEX_CACHE.get(pattern)
  if (cached !== undefined)
    return cached
  let re: RegExp | null = null
  try {
    re = new RegExp(pattern, 'i')
  }
  catch {
    re = null
  }
  if (REGEX_CACHE.size >= 128)
    REGEX_CACHE.clear()
  REGEX_CACHE.set(pattern, re)
  return re
}

/**
 * @description 打开主库（server.sqlite，云端域）连接并装配 DbHandle。
 * @param dataDir 存储根目录。
 * @param options 连接选项；createDir=false 时要求目录已存在。
 */
export function openServerConn(dataDir: string, options: { createDir?: boolean } = {}): DbHandle {
  if (options.createDir !== false)
    mkdirSync(dataDir, { recursive: true })
  return openSqlite(join(dataDir, 'server.sqlite'))
}

/**
 * @description 打开本机库（local.sqlite，设备域）连接并装配 DbHandle。
 * @param dataDir 存储根目录。
 * @param options 连接选项；createDir=false 时要求目录已存在。
 */
export function openLocalConn(dataDir: string, options: { createDir?: boolean } = {}): DbHandle {
  if (options.createDir !== false)
    mkdirSync(dataDir, { recursive: true })
  return openSqlite(join(dataDir, 'local.sqlite'))
}

/**
 * @description 打开单个 SQLite 库并做统一装配：WAL、外键开启、注册论文判重键和正则函数。
 * @param file 库文件路径（目录须已存在）。
 * @param readonly 只读消费者要求文件已存在，沿用写连接配置的日志模式。
 * @returns 数据库句柄。
 * @remarks 打开或装配失败时关闭连接后原样抛出。
 */
export function openSqlite(file: string, readonly = false): DbHandle {
  const raw = new Database(file, { readonly, fileMustExist: readonly })
  try {
    if (!readonly)
      raw.pragma('journal_mode = WAL')
    raw.pragma('synchronous = NORMAL')
    raw.pragma('cache_size = -65536')
    raw.pragma('mmap_size = 268435456')
    raw.pragma('temp_store = MEMORY')
    raw.pragma('foreign_keys = ON')
    raw.function('doi_key', { deterministic: true }, normalizeDoiKey)
    raw.function('paper_title_key', { deterministic: true }, normalizePaperTitle)
    // 注册 SQLite regexp：SQL 中 `值 REGEXP 模式` 走此函数（不区分大小写，非法模式返回 0）
    raw.function('regexp', { deterministic: true }, (pattern: unknown, value: unknown) => {
      if (typeof pattern !== 'string' || typeof value !== 'string')
        return 0
      // 超长输入不参与匹配：封顶灾难性回溯的耗时上界，防主进程同步查询被拖死
      if (value.length > 20_000)
        return 0
      const re = compileFilterRegex(pattern)
      return re && re.test(value)
        ? 1
        : 0
    })
    return {
      raw,
      db: drizzle(raw),
    }
  }
  catch (err) {
    closeSqlite(raw)
    throw err
  }
}

/**
 * @description 同时检测当前连接写入和其他连接提交，仅在同一连接内比较。
 */
export function changeStamp(handle: DbHandle): string {
  const own = handle.raw.prepare('SELECT total_changes()').pluck().get() as number
  const external = handle.raw.pragma('data_version', { simple: true }) as number
  return `${own}:${external}`
}

/**
 * @description 关闭 SQLite 连接；关闭失败记日志，供调用方继续清理其余资源。
 */
export function closeSqlite(raw: DbHandle['raw']): void {
  try {
    if (raw.open)
      raw.close()
  }
  catch (error) {
    log.scope('sqlite').error(`关闭 SQLite 连接失败: ${raw.name}`, error)
  }
}
