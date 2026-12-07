import { hashText, stableStringify } from '@main/domains/sync/engine/codec'
import { type SqliteValue, type SyncRecord, type TableShape } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { serverTables } from '@main/infra/db/drizzle'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { getTableConfig } from 'drizzle-orm/sqlite-core'

/**
 * @description 从 SQLite 表定义读取表名、列名和主键列。
 * @param core 当前文库数据库上下文。
 * @returns 与 serverTables 顺序一致的表结构。
 */
export function getTableShapes(core: Core): TableShape[] {
  return serverTables.map((table) => {
    const config = getTableConfig(table)
    const columns = config.columns.map(column => column.name)
    const primaryKey = [
      ...config.columns.filter(column => column.primary).map(column => column.name),
      ...config.primaryKeys.flatMap(key => key.columns.map(column => column.name)),
    ]
    const uniquePrimaryKey = [
      ...new Set(primaryKey),
    ]
    if (!uniquePrimaryKey.length)
      throw new Error(`同步表缺少主键: ${config.name}`)
    const actualColumns = core.handle.raw
      .prepare(`PRAGMA table_info(${quoteIdentifier(config.name)})`)
      .all() as Array<{ name: string, pk: number }>
    if (
      actualColumns.length !== columns.length
      || columns.some(column => !actualColumns.some(entry => entry.name === column))
    ) {
      throw new Error(`同步表结构与当前数据库不一致: ${config.name}`)
    }
    return { name: config.name, columns, primaryKey: uniquePrimaryKey }
  })
}

/**
 * @description 读取所有云端域表并按主键生成同步记录。
 * @param core 当前文库数据库上下文。
 * @param shapes 已校验的表结构。
 * @returns 按稳定标识排序的本地记录。
 */
export function readLocalRecords(core: Core, shapes: TableShape[]): SyncRecord[] {
  const records: SyncRecord[] = []
  for (const shape of shapes) {
    const rows = core.handle.raw
      .prepare(`SELECT * FROM ${quoteIdentifier(shape.name)}`)
      .all() as unknown as Array<Record<string, unknown>>
    for (const rawRow of rows) {
      const row = validateRow(rawRow, shape)
      const primaryKey = shape.primaryKey.map(column => row[column])
      records.push({
        id: recordId(shape.name, primaryKey),
        table: shape.name,
        primaryKey,
        row,
      })
    }
  }
  return records.sort((left, right) => left.id.localeCompare(right.id))
}

/**
 * @description 预检合并结果中的唯一键冲突。
 * @param after 合并后的记录集合。
 * @remarks 跨设备唯一键冲突无法自动裁决；先给出可操作信息，避免整轮事务以 SQLite 约束错误回滚。
 */
function assertUniqueRows(after: Map<string, SyncRecord>): void {
  const groups = new Map<string, { label: string, value: string }[]>()
  const add = (label: string, value: string, recordId: string): void => {
    const key = `${label}\u0000${value}`
    const list = groups.get(key) ?? []
    list.push({ label, value: `${recordId}` })
    groups.set(key, list)
  }
  for (const record of after.values()) {
    const row = record.row
    if (!row)
      continue
    if (record.table === 'venues')
      add('venues.name', String(row.name ?? ''), record.id)
    if (record.table === 'tags')
      add('tags.parent+name', `${String(row.parent_id ?? '')}\u0000${String(row.name ?? '')}`, record.id)
    if (record.table === 'attachments') {
      add('attachments.item+file', `${String(row.item_id ?? '')}\u0000${String(row.file_name ?? '')}`, record.id)
      if (Number(row.is_main) === 1)
        add('attachments.main', String(row.item_id ?? ''), record.id)
    }
  }
  for (const [key, entries] of groups) {
    if (entries.length < 2)
      continue
    const [label, value] = key.split('\u0000')
    throw new Error(
      `同步唯一键冲突：${label} = ${value.replace('\u0000', ' / ')}（${entries.length} 条记录）；请先在本机或远端重命名/删除重复项后重试`,
    )
  }
}

/**
 * @description 以事务应用合并后的文库记录；先删除子表，再新增父表。
 * @param core 当前文库数据库上下文。
 * @param shapes 已校验的数据库表结构。
 * @param before 同步前的本地记录。
 * @param after 合并后的本地记录。
 */
export function applyLocalRecords(
  core: Core,
  shapes: TableShape[],
  before: Map<string, SyncRecord>,
  after: Map<string, SyncRecord>,
): void {
  assertUniqueRows(after)
  const deleteRows = core.handle.raw.transaction(() => {
    for (const shape of [...shapes].reverse()) {
      for (const [id, previous] of before) {
        if (previous.table !== shape.name || !previous.row)
          continue
        const next = after.get(id)
        if (next?.row)
          continue
        const where = shape.primaryKey.map(column => `${quoteIdentifier(column)} = ?`).join(' AND ')
        const values = shape.primaryKey.map(column => toSqliteValue(previous.row?.[column]))
        core.handle.raw.prepare(`DELETE FROM ${quoteIdentifier(shape.name)} WHERE ${where}`).run(...values)
      }
    }
    for (const shape of shapes) {
      for (const [id, next] of after) {
        if (next.table !== shape.name || !next.row)
          continue
        const previous = before.get(id)
        if (previous?.row && recordContentsEqual(previous, next))
          continue
        const columns = Object.keys(next.row)
        if (columns.length !== shape.columns.length || columns.some(column => !shape.columns.includes(column))) {
          throw new Error(`同步记录列与当前数据库不一致: ${shape.name}`)
        }
        const pk = new Set(shape.primaryKey)
        const updates = columns.filter(column => !pk.has(column))
        const sql = updates.length
          ? `INSERT INTO ${quoteIdentifier(shape.name)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT (${shape.primaryKey.map(quoteIdentifier).join(', ')}) DO UPDATE SET ${updates.map(column => `${quoteIdentifier(column)} = excluded.${quoteIdentifier(column)}`).join(', ')}`
          : `INSERT OR IGNORE INTO ${quoteIdentifier(shape.name)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
        core.handle.raw.prepare(sql).run(...columns.map(column => toSqliteValue(next.row?.[column])))
      }
    }
  })
  deleteRows()
  bumpPapersVersion()
}

/**
 * @description 校验一条远端或本地数据库记录的列名和值类型。
 * @param row 待校验记录。
 * @param shape 对应数据库表结构。
 * @returns 可用于本地数据库的记录副本。
 */
export function validateRow(row: Record<string, unknown>, shape: TableShape): Record<string, unknown> {
  const keys = Object.keys(row)
  if (
    keys.length !== shape.columns.length
    || shape.columns.some(column => !Object.hasOwn(row, column))
    || keys.some(column => !shape.columns.includes(column))
    || Object.values(row).some(value => !isSqliteValue(value))
  ) {
    throw new Error(`同步记录格式与当前数据库不一致: ${shape.name}`)
  }
  return { ...row }
}

/**
 * @description 判断数据库字段值是否处于 SQLite 支持面。
 * @param value 待检查值。
 * @returns 字符串、数字或 null 时为 true。
 */
export function isSqliteValue(value: unknown): value is SqliteValue {
  return value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
}

/**
 * @description 转换并验证 SQL 参数。
 * @param value 任意记录值。
 * @returns SQLite 可绑定值。
 */
function toSqliteValue(value: unknown): SqliteValue {
  if (!isSqliteValue(value))
    throw new Error('同步记录包含不支持的 SQLite 值')
  return value
}

/**
 * @description 使用双引号包围经 schema 确认的 SQL 标识符。
 * @param identifier 数据库表或列名。
 * @returns 转义后的 SQL 标识符。
 */
function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

/**
 * @description 计算表名和主键组成的记录标识。
 * @param table 数据库表名。
 * @param primaryKey 主键值。
 * @returns 不含用户路径片段的稳定标识。
 */
export function recordId(table: string, primaryKey: unknown[]): string {
  return hashText(`${table}\0${stableStringify(primaryKey)}`)
}

/**
 * @description 将需要共享的记录字段编码为远端对象。
 * @param record 同步记录。
 * @returns 可写入远端的记录对象。
 */
export function identityWithRow(record: SyncRecord): SyncRecord {
  return {
    id: record.id,
    table: record.table,
    primaryKey: record.primaryKey,
    row: record.row,
  }
}

/**
 * @description 比较记录内容并忽略更新时间字段。
 * @param left 左侧记录。
 * @param right 右侧记录。
 * @returns 内容相同时为 true。
 */
export function recordContentsEqual(left: SyncRecord | null, right: SyncRecord | null): boolean {
  if (!left || !right)
    return left === right
  return recordHash(left) === recordHash(right)
}

/**
 * @description 生成不包含记录内容的同步历史显示名称。
 * @param record 需要展示的文库记录。
 * @returns 论文标题、附件文件名或表名与主键。
 */
export function recordDisplayName(record: SyncRecord): string {
  const row = record.row
  const title = row?.title
  if (record.table === 'papers' && typeof title === 'string' && title.trim()) {
    return `论文 · ${title.trim()}`
  }
  const fileName = row?.file_name
  if (record.table === 'attachments' && typeof fileName === 'string' && fileName.trim()) {
    return `附件 · ${fileName.trim()}`
  }
  const file = row?.file
  if (record.table === 'figures' && typeof file === 'string' && file.trim()) {
    return `提取文件 · ${file.trim()}`
  }
  if (record.table === 'annotation_card_layouts') {
    const [attachmentId, page] = record.primaryKey
    return `批注卡片排布 · 第 ${String(page)} 页 · ${String(attachmentId)}`
  }
  return `${record.table} · ${record.primaryKey.map(String).join(' / ')}`
}

/**
 * @description 计算记录对象的稳定内容摘要。
 * @param record 待摘要记录。
 * @returns SHA-256 十六进制摘要。
 */
function recordHash(record: SyncRecord): string {
  return hashText(stableStringify(identityWithRow({
    ...record,
    row: withoutUpdatedAt(record.row),
  })))
}

/**
 * @description 计算远端记录对象的完整摘要，用于内容寻址和传输校验。
 * @param record 同步记录。
 * @returns SHA-256 十六进制摘要。
 */
export function remoteRecordHash(record: SyncRecord): string {
  return hashText(stableStringify(identityWithRow(record)))
}

/**
 * @description 删除更新时间字段以避免其单独触发同步。
 * @param row 数据库记录。
 * @returns 用于摘要的记录。
 */
function withoutUpdatedAt(
  row: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!row)
    return null
  const { updated_at: _updatedAt, ...content } = row
  return content
}

/**
 * @description 在记录集合中查找指定标识。
 * @param records 待查找记录。
 * @param id 稳定记录标识。
 * @returns 匹配记录；未找到时返回 null。
 */
export function findRecord(records: SyncRecord[], id: string): SyncRecord | null {
  return records.find(record => record.id === id) ?? null
}
