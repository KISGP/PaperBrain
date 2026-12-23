import { errorMessage, stableStringify } from '@main/domains/sync/engine/codec'
import { decodeBaselineRecord, identityWithRow, isSqliteValue, recordId, remoteRecordHash } from '@main/domains/sync/engine/records'
import { type ConflictFileChange, type ConflictResolutionPlan, type FileCheckpoint, type RemoteRebuildPlan, type SyncBaseline, type SyncRecord, type TableShape } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { type DbHandle } from '@main/infra/db/client'
import { writeDurably } from '@main/infra/db/durability'
import { isRecord } from '@main/infra/records'
import { SYNC_MODE_OPTIONS, SYNC_TARGET_OPTIONS, type SyncConflict, type SyncConflictValue, type SyncHistoryEntry, type SyncHistoryItem, type SyncProgress, type SyncSchemaGate } from '@shared/sync'
import log from 'electron-log/main'

const syncLog = log.scope('sync')
// 内容损坏时，保存新基准不能再依赖旧行的摘要跳过写入。
const invalidBaselines = new WeakMap<DbHandle, Set<string>>()
const SYNC_HISTORY_KEY = 'sync-history'
const SYNC_HISTORY_LIMIT = 50
const CONFLICT_RESOLUTION_KEY = 'sync-conflict-resolution'
const REBUILD_PLAN_PREFIX = 'sync-remote-rebuild:'
const MISSING_ATTACHMENTS_KEY = 'sync-intentionally-missing-attachments'

/**
 * @description 设备域保存的同步中断恢复状态。
 */
export interface SyncJournal {
  // 运行中状态在进程异常退出后用于启动恢复；失败状态等待手动触发。
  status: 'running' | 'failed'
  // 最近保存的阶段、项目和传输计数。
  progress: SyncProgress
  // 最近一次捕获错误。
  error: string | null
  // 远端文库结构版本过旧的待覆盖升级状态；失败轮携带，其余轮次清除。
  schemaGate?: SyncSchemaGate | null
}

/**
 * @description 读取目标对应的中断恢复记录。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @returns 已校验的恢复记录；缺失或损坏时返回 null。
 */
export function readSyncJournal(core: Core, targetId: string): SyncJournal | null {
  const value = readSetting(core, `sync-journal:${targetId}`)
  if (!value)
    return null
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRecord(parsed) || (parsed.status !== 'running' && parsed.status !== 'failed')) {
      throw new Error('同步恢复记录状态无效')
    }
    const progress = parsed.progress
    if (
      !isRecord(progress)
      || typeof progress.runId !== 'string'
      || ![
        'reading',
        'merging',
        'applying',
        'preparingFiles',
        'transferringRecords',
        'transferringFiles',
        'publishing',
      ].includes(String(progress.phase))
      || !(progress.currentItem === null || typeof progress.currentItem === 'string')
      || !Number.isSafeInteger(progress.completed) || Number(progress.completed) < 0
      || !Number.isSafeInteger(progress.total) || Number(progress.total) < 0
      || typeof progress.bytesUp !== 'number' || !Number.isFinite(progress.bytesUp) || progress.bytesUp < 0
      || typeof progress.bytesDown !== 'number' || !Number.isFinite(progress.bytesDown) || progress.bytesDown < 0
      || typeof progress.updatedAt !== 'number' || !Number.isFinite(progress.updatedAt)
      || !(parsed.error === null || typeof parsed.error === 'string')
      || !isValidSchemaGate(parsed.schemaGate)
    ) {
      throw new Error('同步恢复记录字段无效')
    }
    return parsed as unknown as SyncJournal
  }
  catch (error) {
    syncLog.error(`本机同步恢复记录损坏: ${errorMessage(error)}`)
    return null
  }
}

/**
 * @description 校验恢复记录中的远端结构版本门禁状态。
 * @param value 未信任的 schemaGate 字段值。
 * @returns 缺失、null 或字段完整的门禁状态时为 true。
 */
function isValidSchemaGate(value: unknown): boolean {
  if (value === undefined || value === null)
    return true
  return isRecord(value)
    && typeof value.remoteSchemaVersion === 'number'
    && Number.isSafeInteger(value.remoteSchemaVersion)
    && value.remoteSchemaVersion >= 0
    && typeof value.localSchemaVersion === 'number'
    && Number.isSafeInteger(value.localSchemaVersion)
    && value.localSchemaVersion >= 0
}

/**
 * @description 保存当前同步进度，供应用重启后恢复。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param journal 当前进度及运行状态。
 */
export function writeSyncJournal(core: Core, targetId: string, journal: SyncJournal): void {
  writeSetting(core, `sync-journal:${targetId}`, JSON.stringify(journal))
}

/**
 * @description 删除已经完成同步的恢复记录。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 */
export function clearSyncJournal(core: Core, targetId: string): void {
  core.localHandle.raw.prepare('DELETE FROM settings WHERE key = ?').run(`sync-journal:${targetId}`)
}

/**
 * @description 返回目标对应的待处理冲突。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @returns 已校验的冲突列表。
 */
export function getPendingConflicts(core: Core, targetId: string): SyncConflict[] {
  const value = readSetting(core, `sync-conflicts:${targetId}`)
  if (!value)
    return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || !parsed.every(isSyncConflict)) {
      throw new Error('冲突数据结构无效')
    }
    return parsed
  }
  catch (error) {
    syncLog.error(`本机同步冲突数据损坏: ${errorMessage(error)}`)
    return []
  }
}

/**
 * @description 从 SQLite 设备设置行读取同步共同基准。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @returns 可用的共同基准；缺失或损坏时返回 null。
 */
export function readBaseline(core: Core, targetId: string, shapes: TableShape[]): SyncBaseline | null {
  const value = readSetting(core, `sync-baseline:${targetId}`)
  if (!value)
    return null
  try {
    const meta: unknown = JSON.parse(value)
    if (!isRecord(meta) || meta.storage !== 'rows')
      return parseBaseline(meta, shapes)
    const records: SyncRecord[] = []
    const rows = core.localHandle.raw.prepare(
      'SELECT record_id, hash, payload FROM sync_baseline_records WHERE target_id = ? ORDER BY record_id',
    ).iterate(targetId) as Iterable<{ record_id: string, hash: string, payload: string }>
    for (const row of rows) {
      const record = decodeBaselineRecord(row.payload, row.hash)
      if (record.id !== row.record_id)
        throw new Error('共同基准记录校验失败')
      records.push(record)
    }
    if (records.length !== meta.count)
      throw new Error('共同基准记录数量不符')
    return parseBaseline({ ...meta, records }, shapes)
  }
  catch (error) {
    const invalid = invalidBaselines.get(core.localHandle) ?? new Set<string>()
    invalid.add(targetId)
    invalidBaselines.set(core.localHandle, invalid)
    syncLog.error(`本机同步共同基准损坏，按首次接入重新比较: ${errorMessage(error)}`)
    return null
  }
}

/**
 * @description 校验已持久化的共同基准并补齐可省略的裁决集合。
 */
function parseBaseline(parsed: unknown, shapes: TableShape[]): SyncBaseline {
  if (
    !isRecord(parsed)
    || !Array.isArray(parsed.records)
    || !parsed.records.every(record => isBaselineRecord(record, shapes))
    || !isRecord(parsed.files)
    || typeof parsed.manifestHash !== 'string'
    || !(parsed.forceLocalIds === undefined || (Array.isArray(parsed.forceLocalIds) && parsed.forceLocalIds.every(id => typeof id === 'string')))
    || !(parsed.forceLocalFields === undefined || (
      Array.isArray(parsed.forceLocalFields) && parsed.forceLocalFields.every(entry =>
        isForcedLocalField(entry, parsed.records, shapes),
      )
    ))
    || !(parsed.forceLocalFiles === undefined || (
      Array.isArray(parsed.forceLocalFiles) && parsed.forceLocalFiles.every(key => typeof key === 'string')
    ))
    || Object.values(parsed.files).some(file =>
      !isRecord(file)
      || typeof file.hash !== 'string'
      || !/^[a-f0-9]{64}$/u.test(file.hash)
      || typeof file.size !== 'number'
      || !Number.isSafeInteger(file.size)
      || file.size < 0
      || typeof file.mtimeMs !== 'number'
      || !Number.isFinite(file.mtimeMs),
    )
  ) {
    throw new Error('共同基准数据结构无效')
  }
  return {
    records: parsed.records,
    files: parsed.files as Record<string, FileCheckpoint>,
    manifestHash: parsed.manifestHash,
    forceLocalIds: parsed.forceLocalIds ?? [],
    forceLocalFields: parsed.forceLocalFields ?? [],
    forceLocalFiles: parsed.forceLocalFiles ?? [],
  }
}

/**
 * @description 判断指定目标是否有待核实的远端覆盖升级提交。
 */
export function hasRemoteRebuildPlan(core: Core, targetId: string): boolean {
  return !!core.localHandle.raw.prepare('SELECT 1 FROM settings WHERE key = ?').get(`${REBUILD_PLAN_PREFIX}${targetId}`)
}

/**
 * @description 读取与已确认发布匹配的覆盖升级基准；只用发布版本的表结构解析匹配的计划。
 */
export function readRemoteRebuildBaseline(
  core: Core,
  targetId: string,
  published: { schemaUpgradeId?: string, schemaVersion: number },
  shapes: TableShape[],
): SyncBaseline | null {
  const value = readSetting(core, `${REBUILD_PLAN_PREFIX}${targetId}`)
  if (value === null)
    return null
  const parsed: unknown = JSON.parse(value)
  if (!isRecord(parsed) || typeof parsed.upgradeId !== 'string' || !/^[0-9a-f-]{36}$/u.test(parsed.upgradeId)
    || typeof parsed.schemaVersion !== 'number' || !Number.isSafeInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) {
    throw new Error('本机覆盖升级恢复计划无效')
  }
  if (parsed.schemaVersion !== published.schemaVersion || parsed.upgradeId !== published.schemaUpgradeId)
    return null
  return parseBaseline(parsed.baseline, shapes)
}

/**
 * @description 在更新远端指针前持久化本机收尾所需的快照。
 */
export function writeRemoteRebuildPlan(core: Core, targetId: string, plan: RemoteRebuildPlan): void {
  writeDurableConflictState(core.localHandle, () => writeSetting(core, `${REBUILD_PLAN_PREFIX}${targetId}`, JSON.stringify(plan)))
}

/**
 * @description 清除已完成或已确认未发布的覆盖升级恢复计划。
 */
export function clearRemoteRebuildPlan(core: Core, targetId: string): void {
  core.localHandle.raw.prepare('DELETE FROM settings WHERE key = ?').run(`${REBUILD_PLAN_PREFIX}${targetId}`)
}

/**
 * @description 在同一设备库事务内提交覆盖升级基准、清空冲突并移除恢复计划。
 */
export function completeRemoteRebuild(core: Core, targetId: string, baseline: SyncBaseline): void {
  writeDurableConflictState(core.localHandle, () => core.localHandle.raw.transaction(() => {
    writeBaseline(core, targetId, baseline)
    writeConflicts(core, targetId, [])
    clearRemoteRebuildPlan(core, targetId)
  })())
}

/**
 * @description 判断设备库是否有裁决恢复记录。
 */
export function hasConflictResolutionPlan(core: Core): boolean {
  return !!core.localHandle.raw.prepare('SELECT 1 FROM settings WHERE key = ?').get(CONFLICT_RESOLUTION_KEY)
}

/**
 * @description 读取裁决恢复计划，损坏时阻止继续访问文库。
 */
export function readConflictResolutionPlan(core: Core, shapes: TableShape[]): ConflictResolutionPlan {
  const value = readSetting(core, CONFLICT_RESOLUTION_KEY)
  const parsed: unknown = value && JSON.parse(value)
  if (
    !isRecord(parsed)
    || typeof parsed.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(parsed.id)
    || typeof parsed.targetId !== 'string' || !parsed.targetId
    || typeof parsed.finished !== 'boolean'
    || !Array.isArray(parsed.conflictIds) || !parsed.conflictIds.every(id => typeof id === 'string')
    || !Array.isArray(parsed.conflicts) || !parsed.conflicts.every(isSyncConflict)
    || !Array.isArray(parsed.files) || !parsed.files.every((file: unknown): file is ConflictFileChange =>
      isRecord(file)
      && typeof file.path === 'string'
      && (file.key === null || typeof file.key === 'string')
      && (file.attachment === undefined || (file.attachment === true && typeof file.key === 'string'))
      && (file.hash === null || (typeof file.hash === 'string' && /^[a-f0-9]{64}$/u.test(file.hash)))
      && (file.before === null || typeof file.before === 'string')
      && (file.sourceBefore === undefined || typeof file.sourceBefore === 'string')
      && (file.targetBefore === undefined || file.targetBefore === null || typeof file.targetBefore === 'string')
      && (file.installed === undefined || typeof file.installed === 'string')
      && (file.from === undefined || (typeof file.from === 'string' && file.from.length > 0 && typeof file.hash === 'string')),
    )
  ) {
    throw new Error('本机同步裁决恢复记录损坏')
  }
  return {
    id: parsed.id,
    targetId: parsed.targetId,
    finished: parsed.finished,
    conflictIds: parsed.conflictIds,
    conflicts: parsed.conflicts,
    files: parsed.files,
    baseline: parseBaseline(parsed.baseline, shapes),
  }
}

/**
 * @description 读取内容被明确移除、但需要保留登记行的附件标识。
 */
export function readIntentionallyMissingAttachments(core: Core): Set<string> {
  const value = readSetting(core, MISSING_ATTACHMENTS_KEY)
  if (value === null)
    return new Set()
  const ids: unknown = JSON.parse(value)
  if (!Array.isArray(ids) || !ids.every((id: unknown): id is string => typeof id === 'string'))
    throw new Error('同步附件缺失状态损坏')
  return new Set(ids)
}

/**
 * @description 保存内容已裁决为缺失的登记附件标识。
 */
export function writeIntentionallyMissingAttachments(core: Core, ids: Set<string>): void {
  writeSetting(core, MISSING_ATTACHMENTS_KEY, JSON.stringify([...ids]))
}

/**
 * @description 使用 FULL 同步模式落盘裁决事务，随后恢复连接设置。
 * @remarks 在目标连接开启事务前调用。
 */
export function writeDurableConflictState<T>(handle: DbHandle, write: () => T): T {
  return writeDurably(handle, write)
}

/**
 * @description 保存裁决恢复计划及其完成状态。
 */
export function writeConflictResolutionPlan(core: Core, plan: ConflictResolutionPlan): void {
  writeSetting(core, CONFLICT_RESOLUTION_KEY, JSON.stringify(plan))
}

/**
 * @description 清除已撤销或已完成的裁决恢复计划。
 */
export function clearConflictResolutionPlan(core: Core): void {
  core.localHandle.raw.prepare('DELETE FROM settings WHERE key = ?').run(CONFLICT_RESOLUTION_KEY)
}

/**
 * @description 保存指定目标的共同基准。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param baseline 已确认的本地基准。
 */
export function writeBaseline(core: Core, targetId: string, baseline: SyncBaseline): void {
  const { records, ...meta } = baseline
  const raw = core.localHandle.raw
  const invalid = invalidBaselines.get(core.localHandle)
  const rebuild = invalid?.has(targetId)
  raw.transaction(() => {
    const previous = new Map(raw.prepare(
      'SELECT record_id, hash FROM sync_baseline_records WHERE target_id = ?',
    ).raw().all(targetId) as Array<[string, string]>)
    const upsert = raw.prepare(`
      INSERT INTO sync_baseline_records (target_id, record_id, hash, payload) VALUES (?, ?, ?, ?)
      ON CONFLICT(target_id, record_id) DO UPDATE SET hash = excluded.hash, payload = excluded.payload
    `)
    for (const record of records) {
      const hash = remoteRecordHash(record)
      if (rebuild || previous.get(record.id) !== hash)
        upsert.run(targetId, record.id, hash, stableStringify(identityWithRow(record)))
      previous.delete(record.id)
    }
    const remove = raw.prepare('DELETE FROM sync_baseline_records WHERE target_id = ? AND record_id = ?')
    for (const id of previous.keys())
      remove.run(targetId, id)
    writeSetting(core, `sync-baseline:${targetId}`, JSON.stringify({ ...meta, storage: 'rows', count: records.length }))
  })()
  invalid?.delete(targetId)
}

/**
 * @description 保存等待用户处理的同步冲突。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param conflicts 本轮冲突清单。
 */
export function writeConflicts(core: Core, targetId: string, conflicts: SyncConflict[]): void {
  writeSetting(core, `sync-conflicts:${targetId}`, JSON.stringify(conflicts))
}

/**
 * @description 读取并校验本机保存的最近同步记录。
 * @param core 当前设备域数据库上下文。
 * @returns 按完成时间从新到旧排列的同步记录。
 */
export function readSyncHistory(core: Core): SyncHistoryEntry[] {
  const value = readSetting(core, SYNC_HISTORY_KEY)
  if (!value)
    return []
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed) || !parsed.every(isSyncHistoryEntry)) {
      throw new Error('同步历史数据结构无效')
    }
    return parsed
      .sort((left, right) => right.completedAt - left.completedAt)
      .slice(0, SYNC_HISTORY_LIMIT)
  }
  catch (error) {
    syncLog.error(`本机同步历史数据损坏: ${errorMessage(error)}`)
    return []
  }
}

/**
 * @description 将本轮同步记录加入本机历史并保留最近 50 次。
 * @param core 当前设备域数据库上下文。
 * @param entry 已完成或失败的一轮同步记录。
 */
export function appendSyncHistory(core: Core, entry: SyncHistoryEntry): void {
  const history = readSyncHistory(core)
  writeSetting(
    core,
    SYNC_HISTORY_KEY,
    JSON.stringify([
      entry,
      ...history.filter(item => item.runId !== entry.runId),
    ].sort((left, right) => right.completedAt - left.completedAt).slice(0, SYNC_HISTORY_LIMIT)),
  )
}

/**
 * @description 读取本地设备设置 JSON 字符串。
 * @param core 当前设备域数据库上下文。
 * @param key 设置主键。
 * @returns 设置内容；缺失时返回 null。
 */
function readSetting(core: Core, key: string): string | null {
  const row = core.localHandle.raw
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(key) as { value: string } | undefined
  return row?.value ?? null
}

/**
 * @description 写入本地设备设置 JSON 字符串。
 * @param core 当前设备域数据库上下文。
 * @param key 设置主键。
 * @param value 设置内容。
 */
function writeSetting(core: Core, key: string, value: string): void {
  core.localHandle.raw
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, value)
}

/**
 * @description 检查本地共同基准记录是否匹配当前表结构与主键。
 * @param value 未信任的持久化记录。
 * @param shapes 当前数据库表结构。
 * @returns 记录结构及其稳定标识有效时为 true。
 */
function isBaselineRecord(value: unknown, shapes: TableShape[]): value is SyncRecord {
  if (
    !isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.table !== 'string'
    || !Array.isArray(value.primaryKey)
    || !(value.row === null || isRecord(value.row))
  ) {
    return false
  }
  const tableName = value.table
  const primaryKey = value.primaryKey
  const recordIdValue = value.id
  const shape = shapes.find(entry => entry.name === tableName)
  if (!shape || primaryKey.length !== shape.primaryKey.length || recordId(tableName, primaryKey) !== recordIdValue) {
    return false
  }
  if (value.row === null)
    return true
  const row = value.row
  if (
    Object.keys(row).some(column => !shape.columns.includes(column))
    || Object.values(row).some(cell => !isSqliteValue(cell))
  ) {
    return false
  }
  return shape.primaryKey.every((column, index) =>
    !Object.hasOwn(row, column) || stableStringify(row[column]) === stableStringify(primaryKey[index]),
  )
}

/**
 * @description 检查待应用到远端的字段裁决是否属于有效记录列。
 * @param value 未信任的字段裁决。
 * @param records 未信任的共同基准记录集合。
 * @param shapes 当前数据库表结构。
 * @returns 裁决引用有效记录和字段时为 true。
 */
function isForcedLocalField(
  value: unknown,
  records: unknown,
  shapes: TableShape[],
): value is { recordId: string, field: string } {
  if (
    !isRecord(value)
    || typeof value.recordId !== 'string'
    || typeof value.field !== 'string'
    || !Array.isArray(records)
  ) {
    return false
  }
  const record = records.find(candidate => isRecord(candidate) && candidate.id === value.recordId) as Record<string, unknown> | undefined
  if (!record || !isRecord(record) || typeof record.table !== 'string')
    return false
  return shapes.find(shape => shape.name === record.table)?.columns.includes(value.field) === true
}

/**
 * @description 检查是否为设置页同步冲突结构。
 * @param value 未信任输入。
 * @returns 值是完整冲突时为 true。
 */
function isSyncConflict(value: unknown): value is SyncConflict {
  return (
    isRecord(value)
    && typeof value.id === 'string'
    && typeof value.table === 'string'
    && typeof value.recordId === 'string'
    && (value.displayName === undefined || typeof value.displayName === 'string')
    && Array.isArray(value.primaryKey)
    && typeof value.field === 'string'
    && isConflictValue(value.base)
    && isConflictValue(value.local)
    && isConflictValue(value.remote)
  )
}

/**
 * @description 检查冲突侧值结构。
 * @param value 未信任输入。
 * @returns 值包含布尔存在状态时为 true。
 */
function isConflictValue(value: unknown): value is SyncConflictValue {
  return isRecord(value) && typeof value.exists === 'boolean'
}

/**
 * @description 检查持久化同步历史是否符合跨进程契约。
 * @param value 未信任的本机持久化值。
 * @returns 值为完整有效的同步历史记录时为 true。
 */
function isSyncHistoryEntry(value: unknown): value is SyncHistoryEntry {
  if (
    !isRecord(value)
    || typeof value.runId !== 'string'
    || !(SYNC_TARGET_OPTIONS.some(option => option.value === value.targetKind))
    || typeof value.targetLabel !== 'string'
    || !SYNC_MODE_OPTIONS.some(option => option.value === value.mode)
    || !isFiniteNumber(value.startedAt)
    || !isFiniteNumber(value.completedAt)
    || ![
      'completed',
      'no-changes',
      'conflicts',
      'failed',
    ].includes(String(value.status))
    || !isNonnegativeInteger(value.uploadedRecords)
    || !isNonnegativeInteger(value.downloadedRecords)
    || !isNonnegativeInteger(value.uploadedFiles)
    || !isNonnegativeInteger(value.downloadedFiles)
    || !isNonnegativeInteger(value.deletedRecords)
    || !isNonnegativeInteger(value.deletedFiles)
    || !isNonnegativeInteger(value.conflicts)
    || !isFiniteNumber(value.bytesUp)
    || !isFiniteNumber(value.bytesDown)
    || !(value.error === null || typeof value.error === 'string')
    || !Array.isArray(value.items)
    || !value.items.every(isSyncHistoryItem)
  ) {
    return false
  }
  return true
}

/**
 * @description 检查单个同步历史明细的类型、动作和显示值。
 * @param value 未信任的本机持久化明细。
 * @returns 明细结构有效时为 true。
 */
function isSyncHistoryItem(value: unknown): value is SyncHistoryItem {
  return (
    isRecord(value)
    && ['record', 'file', 'conflict'].includes(String(value.kind))
    && [
      'upload',
      'download',
      'upload-delete',
      'download-delete',
      'conflict',
    ].includes(String(value.action))
    && typeof value.label === 'string'
    && isFiniteNumber(value.bytes)
    && value.bytes >= 0
  )
}

/**
 * @description 检查有限数值是否有效。
 * @param value 待检查值。
 * @returns 值为有限数字时为 true。
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * @description 检查非负整数值是否有效。
 * @param value 待检查值。
 * @returns 值为非负安全整数时为 true。
 */
function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
