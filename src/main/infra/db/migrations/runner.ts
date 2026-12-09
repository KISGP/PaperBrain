/**
 * @description 数据库版本迁移引擎：三库共用 PRAGMA user_version 递增迁移、升级前热备份与启动期结构核对。
 * 新库直接按 drizzle 当前定义建到最新版；已受管老库逐级执行迁移步骤；版本高于应用或未受管旧库一律阻断，
 * 绝不以残缺结构继续运行。
 */

import type Database from 'better-sqlite3'
import { type DbHandle } from '@main/infra/db/client'
import { generateSchemaSql } from '@main/infra/db/ddl'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import log from 'electron-log/main'
import { existsSync, unlinkSync } from 'fs-extra'

const sqliteLog = log.scope('sqlite')

/**
 * @description 单级结构迁移步骤；步骤按 version 严格递增且连续，每个步骤在独立事务中提交。
 */
export interface MigrationStep {
  // 目标版本号，须为上一版本 + 1。
  version: number
  // 步骤说明，进入日志与失败提示。
  description: string
  // 迁移体：同步执行 SQL 与数据回填。
  up: (raw: Database.Database) => void
  // 步骤涉及表重建（改外键/改列约束/删被引用列）时设为 false：事务外关闭外键检查，提交前强制 foreign_key_check。
  foreignKeys?: boolean
}

/**
 * @description 结构门禁阻断：版本高于应用、未受管旧库或迁移失败，不得以残缺状态继续启动。
 */
export class SchemaGateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SchemaGateError'
  }
}

/**
 * @description 打开库后确保结构与版本就绪：空库建到最新版、老库逐级迁移、版本不符时阻断。
 * @param handle 目标库句柄。
 * @param tables 本库 drizzle 表集合（同时用于未受管旧库判定与结构核对）。
 * @param migrations 本库迁移步骤序列。
 * @param targetVersion 本库最新结构版本。
 * @param extraSchemaSql 表定义之外的透传语句：表达式索引与读视图（仅 server 集合携带）。
 * @throws SchemaGateError 库版本高于应用、存在未受管旧库、备份失败或迁移失败时抛出。
 */
export function ensureSchema(
  handle: DbHandle,
  tables: SQLiteTable[],
  migrations: readonly MigrationStep[],
  targetVersion: number,
  extraSchemaSql: string[] = [],
): void {
  const { raw } = handle
  const version = readUserVersion(raw)
  if (version === targetVersion) {
    verifySchema(raw, tables, extraSchemaSql)
    return
  }
  if (version > targetVersion) {
    throw new SchemaGateError(
      `数据库结构版本高于当前应用：${raw.name} 当前为 v${version}，本应用最高支持 v${targetVersion}。请升级 PaperBrain 后再打开。`,
    )
  }
  if (version === 0 && hasAnyTable(raw, tables)) {
    throw new SchemaGateError(
      `数据库 ${raw.name} 已有业务表，当前为 v0，目标为 v${targetVersion}。请保留库文件，核对备份与结构版本后再打开。`,
    )
  }
  if (version === 0) {
    raw.transaction(() => {
      raw.exec(generateSchemaSql(tables, extraSchemaSql))
      verifySchema(raw, tables, extraSchemaSql)
      raw.pragma(`user_version = ${targetVersion}`)
    }).immediate()
    sqliteLog.info(`已按 v${targetVersion} 新建数据库结构: ${raw.name}`)
    return
  }
  migrateSchema(handle, tables, migrations, version, targetVersion, extraSchemaSql)
}

/**
 * @description 按迁移步骤序列把库从当前版本逐级升级到目标版本。
 * @remarks 升级前生成同源版本热备份；任一步骤失败即回滚该步事务并抛出携带备份路径的门禁错误。
 */
function migrateSchema(
  handle: DbHandle,
  tables: SQLiteTable[],
  migrations: readonly MigrationStep[],
  fromVersion: number,
  targetVersion: number,
  extraSchemaSql: string[],
): void {
  const steps = migrations.filter(step => step.version > fromVersion)
  if (
    steps.length === 0
    || steps[0].version !== fromVersion + 1
    || steps[steps.length - 1].version !== targetVersion
    || steps.some((step, index) => index > 0 && step.version !== steps[index - 1].version + 1)
  ) {
    throw new SchemaGateError(
      `迁移步骤序列与库版本不衔接：${handle.raw.name} 当前 v${fromVersion}，目标 v${targetVersion}，已配置 ${steps.length} 步。`,
    )
  }
  const backupPath = createMigrationBackup(handle.raw, fromVersion)
  sqliteLog.info(`数据库升级 v${fromVersion} → v${targetVersion}（${steps.length} 步），备份: ${backupPath}`)
  for (const step of steps) {
    try {
      applyMigrationStep(handle.raw, step, () => {
        if (step.version === targetVersion)
          verifySchema(handle.raw, tables, extraSchemaSql)
      })
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      throw new SchemaGateError(
        `数据库升级失败（${handle.raw.name} 从 v${fromVersion} 升级到 v${targetVersion} 的第 ${step.version} 步「${step.description}」）：${message}。此步骤已回滚，升级前备份位于 ${backupPath}。`,
      )
    }
  }
}

/**
 * @description 在独立事务中执行单个迁移步骤并递增版本号。
 * @remarks 表重建步骤在事务外关闭外键检查（SQLite 中该 PRAGMA 事务内是 no-op），提交前在事务内
 *          强制 foreign_key_check 零违例，违例随事务一起回滚。
 */
function applyMigrationStep(raw: Database.Database, step: MigrationStep, verify: () => void): void {
  const fkOff = step.foreignKeys === false
  if (fkOff)
    raw.pragma('foreign_keys = OFF')
  try {
    raw.transaction(() => {
      if (readUserVersion(raw) !== step.version - 1)
        throw new Error('数据库版本已改变，请重新打开数据库')
      step.up(raw)
      if (fkOff) {
        const violations = raw.pragma('foreign_key_check') as unknown[]
        if (violations.length)
          throw new Error(`表重建后 foreign_key_check 发现 ${violations.length} 条外键违例`)
      }
      verify()
      raw.pragma(`user_version = ${step.version}`)
    }).immediate()
  }
  finally {
    if (fkOff)
      raw.pragma('foreign_keys = ON')
  }
}

/**
 * @description 升级前用 VACUUM INTO 生成自洽单文件热备份；同一来源版本覆盖旧备份。
 * @returns 备份文件路径。
 * @throws SchemaGateError 旧备份删除失败或快照生成失败（含磁盘空间不足）时抛出。
 */
function createMigrationBackup(raw: Database.Database, fromVersion: number): string {
  const backupPath = `${raw.name}.v${fromVersion}.bak`
  try {
    if (existsSync(backupPath))
      unlinkSync(backupPath)
    raw.exec(`VACUUM INTO '${backupPath.replaceAll('\'', '\'\'')}'`)
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    throw new SchemaGateError(
      `数据库升级前备份失败（${backupPath}）：${message}。升级已中止，请检查磁盘空间与写入权限后重试。`,
    )
  }
  return backupPath
}

/**
 * @description 核对表、列、索引与视图是否存在，列按名称比对。
 * @throws SchemaGateError 结构核对失败时抛出。
 */
function verifySchema(raw: Database.Database, tables: SQLiteTable[], extraSchemaSql: string[]): void {
  const problems: string[] = []
  const hasObject = raw.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?')
  for (const table of tables) {
    const config = getTableConfig(table)
    if (!hasObject.get('table', config.name)) {
      problems.push(`${config.name}: 缺少表`)
      continue
    }
    const actualColumns = raw
      .prepare(`PRAGMA table_info(${quoteIdentifier(config.name)})`)
      .all() as Array<{ name: string }>
    const actualNames = actualColumns.map(column => column.name).sort().join(',')
    const expectedNames = config.columns.map(column => column.name).sort().join(',')
    if (actualNames !== expectedNames)
      problems.push(`${config.name}: 列不匹配（库内 ${actualNames}，定义 ${expectedNames}）`)
    for (const index of config.indexes) {
      if (!hasObject.get('index', index.config.name))
        problems.push(`${config.name}: 缺少索引 ${index.config.name}`)
    }
  }
  for (const sql of extraSchemaSql) {
    const object = /^\s*CREATE\s+(?:UNIQUE\s+)?(INDEX|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/iu.exec(sql)
    if (!object)
      throw new SchemaGateError(`无法读取附加结构名称（${raw.name}）：${sql}`)
    const [, kind, name] = object
    if (!hasObject.get(kind.toLowerCase(), name)) {
      problems.push(`缺少${kind.toLowerCase() === 'view'
        ? '视图'
        : '索引'} ${name}`)
    }
  }
  if (problems.length) {
    throw new SchemaGateError(
      `数据库结构与当前定义不一致（${raw.name}）：\n${problems.join('\n')}`,
    )
  }
}

/**
 * @description 判定库中是否已存在传入表集合中的任意业务表。
 */
function hasAnyTable(raw: Database.Database, tables: SQLiteTable[]): boolean {
  const names = tables.map(table => getTableConfig(table).name)
  const placeholders = names.map(() => '?').join(', ')
  const rows = raw
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${placeholders})`)
    .all(...names)
  return rows.length > 0
}

/**
 * @description 读取库的 PRAGMA user_version。
 */
function readUserVersion(raw: Database.Database): number {
  const value = raw.pragma('user_version', { simple: true })
  return Number(value)
}

/**
 * @description SQL 标识符加双引号转义。
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
