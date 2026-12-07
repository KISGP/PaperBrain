/**
 * @description 存储位置配置：独立小文件落在 userData 根（storage 之外），切换存储根后仍能读回。
 * dataDir = 生效根；previousDir = 待移入回收站的旧副本；pendingCopy = 复制中的目标（崩溃残留清理）。
 */

import { isAbsolute, join, resolve } from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'
import { readFileSync, renameSync, writeFileSync } from 'fs-extra'

const cfgLog = log.scope('storage')

/**
 * @description 存储位置配置：生效根必填，迁移状态字段可选。
 */
export interface StorageConfig {
  dataDir: string
  previousDir?: string
  pendingCopy?: string
}

/**
 * @description 配置读取结果：区分缺失、无法读取、内容无效与有效配置。
 */
export type StorageConfigRead
  = | { kind: 'missing' }
    | { kind: 'unreadable', error: Error }
    | { kind: 'invalid', reason: string }
    | { kind: 'ok', config: StorageConfig }

/**
 * @description 配置文件绝对路径（userData/storage-location.json）。
 */
export function storageConfigPath(): string {
  return join(app.getPath('userData'), 'storage-location.json')
}

/**
 * @description 首次设置完成标记的绝对路径。
 * @returns 位于 userData 根目录的标记文件路径。
 */
function storageSetupMarkerPath(): string {
  return join(app.getPath('userData'), 'storage-setup-complete')
}

/**
 * @description 读取首次存储设置完成标记。
 * @returns 标记存在、缺失或无法读取的状态。
 */
export function readStorageSetupMarker():
  | { kind: 'complete' }
  | { kind: 'missing' }
  | { kind: 'unreadable', error: Error } {
  try {
    readFileSync(storageSetupMarkerPath(), 'utf8')
    return { kind: 'complete' }
  }
  catch (err) {
    const error = err instanceof Error
      ? err
      : new Error(String(err))
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unreadable', error }
  }
}

/**
 * @description 创建首次存储设置完成标记；标记已存在时保持原样。
 */
export function writeStorageSetupMarker(): void {
  try {
    writeFileSync(storageSetupMarkerPath(), 'complete', { encoding: 'utf8', flag: 'wx' })
  }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST')
      throw err
  }
}

/**
 * @description 设置页可选的标准存储根（userData/storage）。
 */
export function defaultDataDir(): string {
  return join(app.getPath('userData'), 'storage')
}

/**
 * @description 读取并校验存储位置配置，保留文件系统错误与内容错误的区别。
 * @returns 文件状态或包含绝对路径的有效配置。
 */
export function readStorageConfig(): StorageConfigRead {
  const file = storageConfigPath()
  let contents: string
  try {
    contents = readFileSync(file, 'utf8')
  }
  catch (err) {
    const error = err instanceof Error
      ? err
      : new Error(String(err))
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing' }
    }
    cfgLog.warn(`存储位置配置无法读取: ${error.message}`)
    return { kind: 'unreadable', error }
  }

  let raw: unknown
  try {
    raw = JSON.parse(contents) as unknown
  }
  catch (err) {
    const reason = err instanceof Error
      ? err.message
      : String(err)
    cfgLog.warn(`存储位置配置格式无效: ${reason}`)
    return { kind: 'invalid', reason }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    cfgLog.warn('存储位置配置结构无效：顶层必须是对象')
    return { kind: 'invalid', reason: '配置顶层必须是对象。' }
  }

  const value = raw as Record<string, unknown>
  const requiredPath = value.dataDir
  if (
    typeof requiredPath !== 'string'
    || !requiredPath
    || !isAbsolute(requiredPath)
  ) {
    cfgLog.warn('存储位置配置结构无效：dataDir 必须是非空绝对路径')
    return { kind: 'invalid', reason: 'dataDir 必须是非空绝对路径。' }
  }
  const optionalPath = (key: 'previousDir' | 'pendingCopy'): string | undefined => {
    const path = value[key]
    if (path === undefined)
      return undefined
    if (typeof path !== 'string' || !path || !isAbsolute(path)) {
      throw new Error(`${key} 必须是非空绝对路径。`)
    }
    return resolve(path)
  }
  try {
    return {
      kind: 'ok',
      config: {
        dataDir: resolve(requiredPath),
        previousDir: optionalPath('previousDir'),
        pendingCopy: optionalPath('pendingCopy'),
      },
    }
  }
  catch (err) {
    const reason = err instanceof Error
      ? err.message
      : String(err)
    cfgLog.warn(`存储位置配置结构无效: ${reason}`)
    return { kind: 'invalid', reason }
  }
}

/**
 * @description 原子写入绝对存储路径及迁移状态。
 * @param config 生效根与可选迁移状态。
 * @remarks 所有持久化路径必须是绝对路径。
 */
export function writeStorageConfig(config: StorageConfig): void {
  if (!isAbsolute(config.dataDir)) {
    throw new Error('存储位置必须是绝对路径')
  }
  const next: StorageConfig = {
    dataDir: resolve(config.dataDir),
  }
  if (config.previousDir) {
    if (!isAbsolute(config.previousDir))
      throw new Error('旧存储位置必须是绝对路径')
    next.previousDir = resolve(config.previousDir)
  }
  if (config.pendingCopy) {
    if (!isAbsolute(config.pendingCopy))
      throw new Error('迁移目标必须是绝对路径')
    next.pendingCopy = resolve(config.pendingCopy)
  }
  const file = storageConfigPath()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(next), 'utf8')
  renameSync(tmp, file)
}
