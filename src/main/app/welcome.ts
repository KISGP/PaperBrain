import { isAbsolute, join, resolve } from 'node:path'
import { type DbHandle, openLocalConn, openServerConn } from '@main/infra/db/client'
import { extraSchemaSql, localTables, serverSchemaTables } from '@main/infra/db/drizzle'
import { ensureSchema, LOCAL_SCHEMA_VERSION, localMigrations, SERVER_SCHEMA_VERSION, serverMigrations } from '@main/infra/db/migrations'
import { readStorageConfig, readStorageSetupMarker, type StorageConfig, storageConfigPath, writeStorageConfig, writeStorageSetupMarker } from '@main/infra/storageConfig'
import { type WelcomeStatus } from '@shared/types'
import Database from 'better-sqlite3'
import { app, shell } from 'electron'
import log from 'electron-log/main'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs-extra'

const stLog = log.scope('storage')

/**
 * @description 已检查可启动的存储根及待回收的迁移旧副本。
 */
export interface WelcomeStorage { dataDir: string, previousDir?: string }

/**
 * @description 存储检查的内部结果。
 */
export type WelcomeStorageResolution
  = | { kind: 'ready', storage: WelcomeStorage }
    | Exclude<WelcomeStatus, { kind: 'starting' }>

/**
 * @description 存储目录与数据库检查结果。
 */
type StorageInspection
  = | { kind: 'usable' }
    | { kind: 'missing' }
    | { kind: 'not-folder' }
    | { kind: 'no-database', empty: boolean }
    | { kind: 'unavailable', error: Error }
    | { kind: 'corrupt', detail: string }

/**
 * @description 将未知异常转换为 Error。
 * @param value 捕获到的异常。
 * @returns 可记录和展示的错误对象。
 */
function toError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error(String(value))
}

/**
 * @description 隐去配置文件的绝对路径，避免路径进入启动界面错误文本。
 * @param message 原始错误消息。
 * @param configPath 配置文件绝对路径。
 * @returns 不含配置文件绝对路径的错误消息。
 */
function hideConfigPath(message: string, configPath: string): string {
  return message.replaceAll(configPath, '配置文件')
}

/**
 * @description 读取异常中的系统或 SQLite 错误码。
 * @param value 捕获到的异常。
 * @returns 可用错误码；异常不带错误码时返回 undefined。
 */
function errorCode(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('code' in value))
    return undefined
  const code = (value as { code?: unknown }).code
  return typeof code === 'string'
    ? code
    : undefined
}

/**
 * @description 判断路径检查异常是否表示路径不存在。
 * @param value 捕获到的异常。
 * @returns 异常码为 ENOENT 或 ENOTDIR 时返回 true。
 */
function isMissingPathError(value: unknown): boolean {
  const code = errorCode(value)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * @description 判断 SQLite 异常是否表示文件损坏或不是 SQLite 数据库。
 * @param value 捕获到的异常。
 * @returns 异常码或错误信息指向数据库损坏时返回 true。
 */
function isCorruptDatabaseError(value: unknown): boolean {
  const code = errorCode(value)
  const message = toError(value).message
  return (
    code === 'SQLITE_NOTADB'
    || code === 'SQLITE_FORMAT'
    || code?.startsWith('SQLITE_CORRUPT') === true
    || /database disk image is malformed/i.test(message)
  )
}

/**
 * @description 把 SQLite 文件错误映射为损坏或读写不可用状态。
 * @param value SQLite 打开或完整性检查异常。
 * @returns 可展示的存储状态。
 */
function inspectDatabaseError(value: unknown): StorageInspection {
  const error = toError(value)
  return isCorruptDatabaseError(value)
    ? { kind: 'corrupt', detail: error.message }
    : { kind: 'unavailable', error }
}

/**
 * @description 仅复用同一文件未变化时的完整性检查结果。存在未合并日志时始终重新检查。
 */
function inspectionKey(file: string): string | null {
  if (statSync(`${file}-wal`, { throwIfNoEntry: false })?.size || existsSync(`${file}-journal`))
    return null
  const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true })
  return JSON.stringify([
    file,
    String(dev),
    String(ino),
    String(size),
    String(mtimeNs),
    String(ctimeNs),
  ])
}

/**
 * @description 只读检查 SQLite 完整性与 PaperBrain 表结构。
 * @param file 数据库文件绝对路径。
 * @param startup 已配置库启动时允许复用最近一天的检查结果，手动选库始终完整检查。
 * @returns 数据库可用、损坏或无法读取的状态。
 */
function inspectDatabase(file: string, startup: boolean): StorageInspection {
  let db: Database.Database | undefined
  let result: StorageInspection = { kind: 'usable' }
  try {
    const key = startup
      ? inspectionKey(file)
      : null
    const marker = join(app.getPath('userData'), 'sqlite-quick-check')
    let verified = false
    if (key) {
      try {
        const age = Date.now() - statSync(marker).mtimeMs
        verified = age >= 0 && age < 86_400_000 && readFileSync(marker, 'utf8') === key
      }
      catch (error) {
        if (!isMissingPathError(error))
          stLog.warn('读取完整性检查标记失败', error)
      }
    }
    db = new Database(file, { fileMustExist: true, readonly: true })
    const rows = verified
      ? []
      : db.pragma('quick_check(1)') as Array<{ quick_check?: unknown }>
    const issues = rows
      .map(row => String(row.quick_check ?? ''))
      .filter(issue => issue !== 'ok')
    if (!verified && (!rows.length || issues.length)) {
      result = { kind: 'corrupt', detail: issues.join('\n') || 'SQLite 未返回完整性检查结果。' }
    }
    else if (
      !db
        .prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=\'papers\'')
        .get()
    ) {
      result = { kind: 'corrupt', detail: '数据库中未找到 PaperBrain 论文表。' }
    }
    else if (!verified && key && key === inspectionKey(file)) {
      try {
        writeFileSync(marker, key, 'utf8')
      }
      catch (error) {
        stLog.warn('保存完整性检查标记失败', error)
      }
    }
  }
  catch (err) {
    result = inspectDatabaseError(err)
  }
  if (db?.open) {
    try {
      db.close()
    }
    catch (err) {
      result = inspectDatabaseError(err)
    }
  }
  return result
}

/**
 * @description 检查目录是否为可用的 PaperBrain 存储目录。
 * @param dir 待检查目录。
 * @returns 分类后的目录与数据库状态。
 */
function inspectDataDir(dir: string, startup = false): StorageInspection {
  try {
    if (!statSync(dir).isDirectory())
      return { kind: 'not-folder' }
  }
  catch (err) {
    if (isMissingPathError(err))
      return { kind: 'missing' }
    return {
      kind: 'unavailable',
      error: toError(err),
    }
  }

  const databaseFile = join(dir, 'server.sqlite')
  try {
    if (!statSync(databaseFile).isFile()) {
      return { kind: 'corrupt', detail: 'server.sqlite 不是普通文件。' }
    }
  }
  catch (err) {
    if (errorCode(err) === 'ENOENT') {
      try {
        return { kind: 'no-database', empty: readdirSync(dir).length === 0 }
      }
      catch (readErr) {
        return {
          kind: 'unavailable',
          error: toError(readErr),
        }
      }
    }
    return {
      kind: 'unavailable',
      error: toError(err),
    }
  }
  return inspectDatabase(databaseFile, startup)
}

/**
 * @description 把内部目录状态转换为启动界面状态。
 * @param path 已检查的目录。
 * @param state 目录检查结果。
 * @param configured 该目录是否来自有效配置。
 * @returns 可交给引导界面展示的状态。
 */
function toStartupStatus(
  path: string,
  state: StorageInspection,
  configured: boolean,
): WelcomeStorageResolution {
  switch (state.kind) {
    case 'missing':
      return { kind: 'directory-missing', path, configured }
    case 'not-folder':
      return { kind: 'directory-not-folder', path, configured }
    case 'no-database':
      return {
        kind: 'directory-no-database',
        path,
        empty: state.empty,
        configured,
      }
    case 'unavailable':
      stLog.warn(`存储位置无法读写: ${path}: ${state.error.message}`)
      return {
        kind: 'directory-unavailable',
        path,
        error: state.error.message,
        configured,
      }
    case 'corrupt':
      stLog.warn(`存储数据库损坏或无法识别: ${path}: ${state.detail}`)
      return {
        kind: 'database-corrupt',
        path,
        databaseFile: join(path, 'server.sqlite'),
        detail: state.detail,
        configured,
      }
    case 'usable':
      throw new Error('可用目录不应转换为错误状态')
  }
}

/**
 * @description 初始化用户明确确认的新存储目录。
 * @param dir 用户确认用于新库的目录。
 * @returns 初始化失败时返回错误；成功时返回 null。
 */
function initializeNewStore(dir: string): Error | null {
  let server: DbHandle | undefined
  let local: DbHandle | undefined
  let error: Error | null = null
  try {
    server = openServerConn(dir, { createDir: false })
    ensureSchema(server, serverSchemaTables, serverMigrations, SERVER_SCHEMA_VERSION, extraSchemaSql)
    local = openLocalConn(dir, { createDir: false })
    ensureSchema(local, localTables, localMigrations, LOCAL_SCHEMA_VERSION)
  }
  catch (err) {
    error = toError(err)
  }
  for (const h of [server, local]) {
    if (h?.raw.open) {
      try {
        h.raw.close()
      }
      catch (err) {
        error ??= toError(err)
      }
    }
  }
  return error
}

/**
 * @description 检查配置并返回存储状态，不触发任何原生消息窗口。
 * @returns 可启动的存储根或引导界面需要展示的恢复状态。
 */
export function inspectWelcomeStorage(): WelcomeStorageResolution {
  const result = readStorageConfig()
  const configPath = storageConfigPath()
  if (result.kind === 'missing') {
    const marker = readStorageSetupMarker()
    if (marker.kind === 'missing')
      return { kind: 'setup-required' }
    if (marker.kind === 'unreadable') {
      stLog.warn(`首次设置标记无法读取，按恢复流程处理: ${marker.error.message}`)
    }
    return { kind: 'config-missing', configPath }
  }
  if (result.kind === 'unreadable') {
    return {
      kind: 'config-unreadable',
      configPath,
      error: hideConfigPath(result.error.message, configPath),
    }
  }
  if (result.kind === 'invalid') {
    return { kind: 'config-invalid', configPath, reason: result.reason }
  }

  let config = result.config
  const setupMarker = readStorageSetupMarker()
  if (setupMarker.kind === 'unreadable') {
    stLog.warn(`首次设置标记无法读取，现有配置证明已完成设置: ${setupMarker.error.message}`)
  }
  if (setupMarker.kind === 'missing') {
    try {
      writeStorageSetupMarker()
    }
    catch (err) {
      const error = toError(err)
      stLog.warn(`首次设置标记无法保存: ${error.message}`)
      return {
        kind: 'setup-marker-write-error',
        dataDir: resolve(config.dataDir),
        error: hideConfigPath(
          error.message,
          join(app.getPath('userData'), 'storage-setup-complete'),
        ),
      }
    }
  }
  if (config.pendingCopy && config.pendingCopy !== config.dataDir) {
    try {
      rmSync(config.pendingCopy, { recursive: true, force: true })
      stLog.warn(`清理未完成的迁移副本: ${config.pendingCopy}`)
    }
    catch (err) {
      stLog.warn(`未完成的迁移副本清理失败（可手动删除）: ${config.pendingCopy}: ${toError(err).message}`)
    }
    config = { dataDir: config.dataDir, previousDir: config.previousDir }
    try {
      writeStorageConfig(config)
    }
    catch (err) {
      const error = toError(err)
      stLog.warn(`存储位置配置无法写入: ${error.message}`)
      return {
        kind: 'config-write-error',
        configPath,
        dataDir: config.dataDir,
        error: hideConfigPath(error.message, configPath),
      }
    }
  }

  const dataDir = resolve(config.dataDir)
  const state = inspectDataDir(dataDir, true)
  if (state.kind !== 'usable')
    return toStartupStatus(dataDir, state, true)
  return {
    kind: 'ready',
    storage: { dataDir, previousDir: config.previousDir },
  }
}

/**
 * @description 检查用户输入的存储目录，不保存配置、不创建数据库或启动后端。
 * @param selectedPath 用户输入或系统选择的目录。
 * @returns 可用目录状态或需要在引导界面展示的原因。
 */
export function inspectWelcomeDirectory(selectedPath: string): WelcomeStorageResolution {
  if (!isAbsolute(selectedPath.trim())) {
    return {
      kind: 'directory-invalid-path',
      path: selectedPath,
      configured: false,
    }
  }
  const dataDir = resolve(selectedPath.trim())
  const config = readStorageConfig()
  const configured
    = config.kind === 'ok' && resolve(config.config.dataDir) === dataDir
  const state = inspectDataDir(dataDir)
  if (state.kind === 'usable')
    return { kind: 'directory-ready', path: dataDir }
  return toStartupStatus(dataDir, state, configured)
}

/**
 * @description 校验所选现有目录，必要时按用户确认创建新库并保存路径。
 * @param selectedPath 用户输入或系统选择的目录。
 * @param createConfirmed 是否已明确确认在空目录中新建数据库。
 * @returns 可启动的存储根或需要在引导界面显示的状态。
 * @remarks 目录必须已存在；只有完全空的目录可以用于新建数据库。
 */
export function resolveWelcomeDirectory(
  selectedPath: string,
  createConfirmed: boolean,
): WelcomeStorageResolution {
  if (!isAbsolute(selectedPath.trim())) {
    return {
      kind: 'directory-invalid-path',
      path: selectedPath,
      configured: false,
    }
  }
  const dataDir = resolve(selectedPath.trim())
  let state = inspectDataDir(dataDir)
  if (state.kind === 'no-database' && createConfirmed && state.empty) {
    const error = initializeNewStore(dataDir)
    if (error) {
      stLog.warn(`新建存储数据库失败: ${dataDir}: ${error.message}`)
      return {
        kind: 'directory-unavailable',
        path: dataDir,
        error: error.message,
        configured: false,
      }
    }
    state = inspectDataDir(dataDir)
  }
  if (state.kind !== 'usable')
    return toStartupStatus(dataDir, state, false)

  const current = readStorageConfig()
  const previousDir
    = current.kind === 'ok' && resolve(current.config.dataDir) === dataDir
      ? current.config.previousDir
      : undefined
  const config: StorageConfig = previousDir
    ? { dataDir, previousDir }
    : { dataDir }
  try {
    writeStorageConfig(config)
  }
  catch (err) {
    const error = toError(err)
    stLog.warn(`存储位置配置无法写入: ${error.message}`)
    const configPath = storageConfigPath()
    return {
      kind: 'config-write-error',
      configPath,
      dataDir,
      error: hideConfigPath(error.message, configPath),
    }
  }
  try {
    writeStorageSetupMarker()
  }
  catch (err) {
    const error = toError(err)
    stLog.warn(`首次设置标记无法保存: ${error.message}`)
    return {
      kind: 'setup-marker-write-error',
      dataDir,
      error: hideConfigPath(
        error.message,
        join(app.getPath('userData'), 'storage-setup-complete'),
      ),
    }
  }
  return {
    kind: 'ready',
    storage: { dataDir, previousDir },
  }
}

/**
 * @description 启动收尾：把迁移前的旧副本移入系统回收站并从配置中清除该字段。
 * @param storage 启动解析结果。
 * @remarks 旧副本已不存在或配置已改变时只清字段不删除；回收站失败时保留字段供下次启动重试。
 */
export async function cleanupPreviousDir(storage: WelcomeStorage): Promise<void> {
  const prev = storage.previousDir
  if (!prev)
    return
  const result = readStorageConfig()
  if (result.kind !== 'ok') {
    stLog.warn('无法读取存储位置配置，跳过旧目录回收')
    return
  }
  const cfg = result.config
  if (cfg.dataDir !== storage.dataDir)
    return
  const clear = (): void => {
    if (cfg.previousDir !== prev)
      return
    try {
      writeStorageConfig({ dataDir: cfg.dataDir })
    }
    catch (err) {
      stLog.warn(`清除旧存储位置配置失败: ${toError(err).message}`)
    }
  }
  if (prev === storage.dataDir || !existsSync(prev)) {
    clear()
    return
  }
  if (!existsSync(join(prev, 'server.sqlite'))) {
    stLog.warn(`旧位置不是存储目录，跳过回收: ${prev}`)
    clear()
    return
  }
  try {
    await shell.trashItem(prev)
    clear()
    stLog.info(`旧存储位置已移入回收站: ${prev}`)
  }
  catch (err) {
    stLog.warn(`旧存储位置移入回收站失败（下次启动重试）: ${prev}: ${toError(err).message}`)
  }
}
