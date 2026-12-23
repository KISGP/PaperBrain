/**
 * @description 数据库迁移链路自检（npm run db:check，主进程 --db-check 无窗分支）：
 * 在临时文件库中从 v1 冻结基线逐级迁移，与新装库比较列约束、索引、外键与视图。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { chatMessages, chatRecoveryMarkers, chatSessions, createChatSession, getChatSession, renameChatSession, setAutomaticChatTitle } from '@main/domains/agent'
import { closeSqlite, openSqlite } from '@main/infra/db/client'
import { generateSchemaSql } from '@main/infra/db/ddl'
import { extraSchemaSql, localTables, serverSchemaTables } from '@main/infra/db/drizzle'
import {
  BASELINE_SCHEMA_VERSION,
  CHATS_SCHEMA_VERSION,
  chatsMigrations,
  ensureSchema,
  LOCAL_SCHEMA_VERSION,
  localMigrations,
  type MigrationStep,
  SERVER_SCHEMA_VERSION,
  serverMigrations,
} from '@main/infra/db/migrations'
import { CHATS_BASELINE_SQL } from '@main/infra/db/migrations/chats/v1'
import { LOCAL_BASELINE_SQL } from '@main/infra/db/migrations/local/v1'
import { SERVER_BASELINE_SQL } from '@main/infra/db/migrations/server/v1'
import Database from 'better-sqlite3'
import { integer, sqliteTable, type SQLiteTable, text } from 'drizzle-orm/sqlite-core'
import log from 'electron-log/main'

const checkLog = log.scope('db-check')

/**
 * @description 单个库的自检规格。
 */
interface DbCheckSpec {
  // 展示名。
  label: string
  // 本库 drizzle 表集合。
  tables: SQLiteTable[]
  // 本库迁移步骤。
  migrations: readonly MigrationStep[]
  // 最新结构版本。
  targetVersion: number
  // 表定义之外的透传语句。
  extraSchemaSql: string[]
  // v1 冻结建库基线。
  baselineSql: string
}

/**
 * @description 执行三库迁移链路自检。
 * @returns 全部库结构等价时为 true；任一差异或异常为 false。
 */
function runDatabaseSelfCheck(scratchDir: string): boolean {
  const specs: DbCheckSpec[] = [
    {
      label: 'server.sqlite',
      tables: serverSchemaTables,
      migrations: serverMigrations,
      targetVersion: SERVER_SCHEMA_VERSION,
      extraSchemaSql,
      baselineSql: SERVER_BASELINE_SQL,
    },
    {
      label: 'local.sqlite',
      tables: localTables,
      migrations: localMigrations,
      targetVersion: LOCAL_SCHEMA_VERSION,
      extraSchemaSql: [],
      baselineSql: LOCAL_BASELINE_SQL,
    },
    {
      label: 'chats.sqlite',
      tables: [chatSessions, chatMessages, chatRecoveryMarkers],
      migrations: chatsMigrations,
      targetVersion: CHATS_SCHEMA_VERSION,
      extraSchemaSql: [],
      baselineSql: CHATS_BASELINE_SQL,
    },
  ]
  let pass = true
  for (const spec of specs) {
    const { raw: fresh } = openSqlite(':memory:')
    try {
      fresh.exec(generateSchemaSql(spec.tables, spec.extraSchemaSql))
      const migrated = openSqlite(join(scratchDir, spec.label))
      try {
        migrated.raw.exec(spec.baselineSql)
        migrated.raw.pragma(`user_version = ${BASELINE_SCHEMA_VERSION}`)
        ensureSchema(migrated, spec.tables, spec.migrations, spec.targetVersion, spec.extraSchemaSql)
        const diffs = compareDatabases(migrated.raw, fresh)
        if (diffs.length)
          throw new Error(`迁移终点与新装库不一致：\n${diffs.map(diff => `  - ${diff}`).join('\n')}`)
        checkLog.info(`[db:check] ${spec.label} 通过（v1 基线 → v${spec.targetVersion} 与新装库等价）`)
      }
      finally {
        closeSqlite(migrated.raw)
      }
    }
    catch (error) {
      pass = false
      checkLog.error(`[db:check] ${spec.label} 自检异常：${error instanceof Error
        ? error.message
        : String(error)}`)
    }
    finally {
      closeSqlite(fresh)
    }
  }
  try {
    checkMigrationRecovery(join(scratchDir, 'recovery.sqlite'))
    checkLog.info('[db:check] 迁移备份、数据回填、失败回滚与重启续跑通过')
  }
  catch (error) {
    pass = false
    checkLog.error('[db:check] 迁移恢复验证失败', error)
  }
  try {
    checkChatTitleUpdates()
    checkLog.info('[db:check] 会话标题来源与更新规则通过')
  }
  catch (error) {
    pass = false
    checkLog.error('[db:check] 会话标题更新验证失败', error)
  }
  return pass
}

/**
 * @description 验证临时标题、ACP 更新和手动命名的优先级。
 */
function checkChatTitleUpdates(): void {
  const handle = openSqlite(':memory:')
  try {
    ensureSchema(handle, [chatSessions, chatMessages, chatRecoveryMarkers], chatsMigrations, CHATS_SCHEMA_VERSION)
    const row = createChatSession(handle, 'codex', '')
    assert.equal(row.titleSource, 'default')
    assert.equal(setAutomaticChatTitle(handle, row.id, '首条消息', 'message')?.titleSource, 'message')
    assert.equal(setAutomaticChatTitle(handle, row.id, '第二条消息', 'message'), null)
    assert.equal(setAutomaticChatTitle(handle, row.id, '生成标题', 'agent')?.title, '生成标题')
    assert.equal(setAutomaticChatTitle(handle, row.id, '更新标题', 'agent')?.title, '更新标题')
    assert.equal(setAutomaticChatTitle(handle, row.id, '更新标题', 'agent'), null)
    renameChatSession(handle, row.id, '更新标题')
    assert.equal(setAutomaticChatTitle(handle, row.id, '后续标题', 'agent'), null)
    assert.equal(getChatSession(handle, row.id)?.titleSource, 'manual')
    assert.equal(getChatSession(handle, row.id)?.title, '更新标题')
  }
  finally {
    closeSqlite(handle.raw)
  }
}

/**
 * @description 在仓库临时目录内运行自检，并清理临时库与备份。
 */
export function runIsolatedDatabaseSelfCheck(): boolean {
  const tmp = join(process.cwd(), '.tmp')
  mkdirSync(tmp, { recursive: true })
  const scratchDir = mkdtempSync(join(tmp, 'db-check-'))
  try {
    return runDatabaseSelfCheck(scratchDir)
  }
  finally {
    rmSync(scratchDir, { recursive: true })
  }
}

/**
 * @description 验证磁盘库从中间版本续跑，以及最终结构核对失败时保留可恢复的库和备份。
 */
function checkMigrationRecovery(path: string): void {
  const table = sqliteTable('entries', {
    id: integer('id').primaryKey(),
    title: text('title').notNull(),
  })
  const view = 'CREATE VIEW entry_titles AS SELECT title FROM entries'
  const steps: MigrationStep[] = [
    {
      version: 2,
      description: '回填标题',
      up: raw => raw.exec('ALTER TABLE entries ADD COLUMN title TEXT NOT NULL DEFAULT \'\'; UPDATE entries SET title = \'paper\''),
    },
    {
      version: 3,
      description: '创建标题视图',
      up: raw => raw.exec(view),
    },
  ]
  const initial = openSqlite(path)
  try {
    initial.raw.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY); INSERT INTO entries VALUES (1); PRAGMA user_version = 1')
    assert.throws(
      () => ensureSchema(initial, [table], [
        steps[0],
        {
          ...steps[1],
          up: raw => raw.exec('DELETE FROM entries'),
        },
      ], 3, [view]),
      /缺少视图/u,
    )
    assert.equal(initial.raw.pragma('user_version', { simple: true }), 2)
  }
  finally {
    closeSqlite(initial.raw)
  }
  const reopened = openSqlite(path)
  let backup: Database.Database | undefined
  try {
    backup = new Database(`${path}.v1.bak`, { readonly: true, fileMustExist: true })
    assert.equal(backup.pragma('user_version', { simple: true }), 1)
    assert.deepEqual(backup.prepare('SELECT * FROM entries').all(), [
      { id: 1 },
    ])
    ensureSchema(reopened, [table], steps, 3, [view])
    assert.equal(reopened.raw.pragma('user_version', { simple: true }), 3)
    assert.deepEqual(reopened.raw.prepare('SELECT title FROM entry_titles').all(), [
      { title: 'paper' },
    ])
    reopened.raw.exec('DROP VIEW entry_titles')
    assert.throws(() => ensureSchema(reopened, [table], steps, 3, [view]), /缺少视图/u)
  }
  finally {
    if (backup)
      closeSqlite(backup)
    closeSqlite(reopened.raw)
  }
}

/**
 * @description 比对两个库的表、列、命名索引、外键与视图结构。
 * @returns 差异描述列表；完全等价时为空。
 */
function compareDatabases(left: Database.Database, right: Database.Database): string[] {
  const diffs: string[] = []
  const leftTables = userTableNames(left)
  const rightTables = userTableNames(right)
  for (const table of leftTables.filter(name => !rightTables.includes(name)))
    diffs.push(`表仅在迁移终点存在: ${table}`)
  for (const table of rightTables.filter(name => !leftTables.includes(name)))
    diffs.push(`表仅在新装库存在: ${table}`)
  for (const table of leftTables.filter(name => rightTables.includes(name))) {
    const leftColumns = columnDefinitions(left, table)
    const rightColumns = columnDefinitions(right, table)
    if (leftColumns !== rightColumns)
      diffs.push(`列不一致 ${table}: 迁移终点 (${leftColumns}) / 新装库 (${rightColumns})`)
    const leftKeys = foreignKeys(left, table)
    const rightKeys = foreignKeys(right, table)
    if (leftKeys !== rightKeys)
      diffs.push(`外键不一致 ${table}: 迁移终点 ${leftKeys} / 新装库 ${rightKeys}`)
  }
  const leftIndexes = namedIndexes(left)
  const rightIndexes = namedIndexes(right)
  for (const index of leftIndexes) {
    if (!rightIndexes.includes(index))
      diffs.push(`索引仅在迁移终点存在: ${index}`)
  }
  for (const index of rightIndexes) {
    if (!leftIndexes.includes(index))
      diffs.push(`索引仅在新装库存在: ${index}`)
  }
  const leftViews = userViews(left)
  const rightViews = userViews(right)
  for (const view of leftViews) {
    if (!rightViews.includes(view))
      diffs.push(`视图不一致: ${view.split('\u0000')[0]}`)
  }
  for (const view of rightViews) {
    if (!leftViews.includes(view))
      diffs.push(`视图不一致: ${view.split('\u0000')[0]}`)
  }
  return diffs
}

/**
 * @description 读取库内用户表名（排除 SQLite 内部表）。
 */
function userTableNames(raw: Database.Database): string[] {
  return (raw
    .prepare('SELECT name FROM sqlite_master WHERE type=\'table\' AND name NOT LIKE \'sqlite_%\' ORDER BY name')
    .all() as Array<{ name: string }>)
    .map(row => row.name)
}

/**
 * @description 读取列类型、默认值、非空约束和主键顺序，按列名比较。
 */
function columnDefinitions(raw: Database.Database, table: string): string {
  return (raw
    .prepare(`PRAGMA table_info(${quoteIdentifier(table)})`)
    .all() as Array<{ name: string, type: string, notnull: number, dflt_value: string | null, pk: number }>)
    .map(row => JSON.stringify([
      row.name,
      row.type.toUpperCase(),
      row.notnull,
      row.dflt_value,
      row.pk,
    ]))
    .sort()
    .join(',')
}

/**
 * @description 读取表外键（排序后拼接：目标表/本方列/对方列/ON DELETE）。
 */
function foreignKeys(raw: Database.Database, table: string): string {
  return (raw
    .prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`)
    .all() as Array<{ table: string, from: string, to: string | null, on_update: string, on_delete: string }>)
    .map(key => `${key.table}:${key.from}>${key.to ?? ''}:${key.on_update}:${key.on_delete}`)
    .sort()
    .join('|')
}

/**
 * @description 读取命名索引定义，保留唯一性、索引表达式和筛选条件。
 */
function namedIndexes(raw: Database.Database): string[] {
  return (raw
    .prepare('SELECT sql FROM sqlite_schema WHERE type=\'index\' AND sql IS NOT NULL ORDER BY name')
    .all() as Array<{ sql: string }>)
    .map(row => row.sql.trim())
}

/**
 * @description 读取用户视图（名称 + 规范化定义拼接）。
 */
function userViews(raw: Database.Database): string[] {
  return (raw
    .prepare('SELECT name, sql FROM sqlite_master WHERE type=\'view\' ORDER BY name')
    .all() as Array<{ name: string, sql: string }>)
    .map(row => `${row.name}\u0000${row.sql.replaceAll(/\s+/gu, ' ').trim()}`)
    .sort()
}

/**
 * @description SQL 标识符加双引号转义。
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
