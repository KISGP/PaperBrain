import { hashText, stableStringify } from '@main/domains/sync/engine/codec'
import { recordContentsEqual } from '@main/domains/sync/engine/records'
import { type RecordMergePlan, type SyncRecord, type SyncSnapshot } from '@main/domains/sync/engine/types'
import { mergeServerChanges } from '@main/infra/merge/merge'
import { type MergeConflict, type ServerChange } from '@main/infra/merge/types'
import { isRecord } from '@main/infra/records'
import { type SyncConflict, type SyncConflictValue, type SyncMode } from '@shared/sync'

/**
 * @description 将本地与远端记录快照合并为待应用状态，并保留无法自动裁决的冲突。
 * @param snapshot 本轮已读取并校验的同步快照。
 * @param mode 本轮同步采用的方向。
 * @returns 本地目标、远端目标、下一共同基准及原始冲突。
 */
export function reconcileRecords(snapshot: SyncSnapshot, mode: SyncMode): RecordMergePlan {
  const { baseline, remote, localRecords, remoteRecords } = snapshot
  const localBefore = new Map(localRecords.map(record => [record.id, record]))
  const mergeInput = buildMergeInput(baseline?.records ?? [], localRecords, remoteRecords)
  const mergeChanges = mergeInput.changes.map((change) => {
    if (mode === 'push-only')
      return { ...change, remote: change.base }
    if (mode === 'pull-only')
      return { ...change, local: change.base }
    return change
  })
  const mergeResult = mergeServerChanges(mergeChanges)
  const remoteCurrent = createSideMap(mergeInput.identities, remoteRecords)
  const mergedLocal = createSideMap(mergeInput.identities, localRecords)
  const desiredRemote = createSideMap(mergeInput.identities, remoteRecords)
  const forceLocalIds = new Set(baseline?.forceLocalIds ?? [])
  const forcedLocalFieldIds = new Set((baseline?.forceLocalFields ?? []).map(entry => entry.recordId))
  const forcedLocalFieldKeys = new Set(
    (baseline?.forceLocalFields ?? []).map(entry => `${entry.recordId}\u0000${entry.field}`),
  )
  const preserveRemoteIds = new Set<string>()
  for (const change of mergeResult.changes) {
    applyPatchToRecordMap(mergedLocal, change.recordId, change.toLocal)
    applyPatchToRecordMap(desiredRemote, change.recordId, change.toRemote)
  }

  if (mode === 'push-only') {
    const baseById = new Map((baseline?.records ?? []).map(record => [record.id, record]))
    for (const [id, identity] of mergeInput.identities) {
      const local = localBefore.get(id) ?? null
      const base = baseById.get(id) ?? null
      if (recordContentsEqual(base, local)) {
        if (!forceLocalIds.has(id) && !forcedLocalFieldIds.has(id))
          preserveRemoteIds.add(id)
        continue
      }
      if (forcedLocalFieldIds.has(id))
        continue
      desiredRemote.set(id, {
        ...identity,
        row: local?.row
          ? { ...local.row }
          : null,
      })
    }
  }

  const conflicts: SyncConflict[] = []
  for (const conflict of mergeResult.conflicts) {
    if (forceLocalIds.has(conflict.recordId))
      continue
    if (forcedLocalFieldKeys.has(`${conflict.recordId}\u0000${conflict.field}`))
      continue
    conflicts.push(toSyncConflict(conflict, mergeInput.identities.get(conflict.recordId)))
  }
  const nextBaseline = cloneRecords([
    ...(mode === 'pull-only'
      ? remoteCurrent.values()
      : mergedLocal.values()),
  ])
  for (const conflict of conflicts) {
    applyConflictToRecordMap(desiredRemote, conflict, 'remote')
    applyConflictToRecordMap(nextBaseline, conflict, 'base')
  }

  const baselineIds = new Set((baseline?.records ?? []).map(record => record.id))
  const baselineRows = new Map((baseline?.records ?? []).map(record => [record.id, record.row]))
  const localById = new Map(localRecords.map(record => [record.id, record]))
  if (mode === 'bidirectional') {
    for (const [id, entry] of Object.entries(remote.manifest.records)) {
      // 基准中只有记录 id、没有行（上一轮冲突写的 base=exists:false）不算“已知基线”，冲突需每轮重建
      if (!entry.deleted || (baselineIds.has(id) && baselineRows.get(id)))
        continue
      const localRecord = localById.get(id)
      if (!localRecord?.row)
        continue
      const conflict = makeRecordConflict(localRecord, localRecord.row, null)
      conflicts.push(conflict)
      applyConflictToRecordMap(desiredRemote, conflict, 'remote')
      applyConflictToRecordMap(nextBaseline, conflict, 'base')
    }
  }

  for (const id of baseline?.forceLocalIds ?? []) {
    const identity = mergeInput.identities.get(id)
    if (!identity)
      continue
    const local = localBefore.get(id)
    const forced = {
      ...identity,
      row: local?.row
        ? { ...local.row }
        : null,
    }
    mergedLocal.set(id, forced)
    desiredRemote.set(id, forced)
    nextBaseline.set(id, forced)
    preserveRemoteIds.delete(id)
  }

  for (const { recordId: id, field } of baseline?.forceLocalFields ?? []) {
    const local = localBefore.get(id)
    if (!local?.row)
      continue
    for (const records of [mergedLocal, desiredRemote, nextBaseline]) {
      const current = records.get(id)
      if (!current?.row)
        continue
      const row = { ...current.row }
      if (Object.hasOwn(local.row, field))
        row[field] = local.row[field]
      else delete row[field]
      records.set(id, { ...current, row })
    }
    preserveRemoteIds.delete(id)
  }

  let downloadedRecords = 0
  for (const record of mergedLocal.values()) {
    const before = localBefore.get(record.id) ?? null
    if (!recordContentsEqual(before, record)) {
      const source = remoteCurrent.get(record.id) ?? null
      if (source && recordContentsEqual(source, record))
        downloadedRecords += 1
    }
  }

  const cardLayoutConflicts = conflicts.filter(conflict => conflict.table === 'annotation_card_layouts')
  if (cardLayoutConflicts.length) {
    const attachmentNames = new Map<string, string>()
    for (const { table, primaryKey, row } of [
      ...remoteRecords,
      ...localRecords,
    ]) {
      if (table === 'attachments' && typeof row?.file_name === 'string') {
        attachmentNames.set(String(primaryKey[0]), row.file_name)
      }
    }
    for (const conflict of cardLayoutConflicts) {
      const [attachmentId, page] = conflict.primaryKey
      const id = String(attachmentId)
      conflict.displayName = `批注卡片排布 · ${attachmentNames.get(id) ?? id} · 第 ${String(page)} 页`
    }
  }

  return {
    localBefore,
    remoteCurrent,
    mergedLocal,
    desiredRemote,
    preserveRemoteIds,
    identities: mergeInput.identities,
    nextBaseline,
    conflicts,
    downloadedRecords,
  }
}

/**
 * @description 为合并模块构造每条记录的共同基准、本地与远端快照。
 * @param base 最近一次共同记录。
 * @param local 当前本机记录。
 * @param remote 当前远端记录。
 * @returns 合并输入与记录身份索引。
 */
function buildMergeInput(
  base: SyncRecord[],
  local: SyncRecord[],
  remote: SyncRecord[],
): { changes: ServerChange[], identities: Map<string, SyncRecord> } {
  const baseById = new Map(base.map(record => [record.id, record]))
  const localById = new Map(local.map(record => [record.id, record]))
  const remoteById = new Map(remote.map(record => [record.id, record]))
  const ids = new Set([
    ...baseById.keys(),
    ...localById.keys(),
    ...remoteById.keys(),
  ])
  const changes: ServerChange[] = []
  const identities = new Map<string, SyncRecord>()
  for (const recordId of ids) {
    const baseRecord = baseById.get(recordId) ?? null
    const localRecord = localById.get(recordId) ?? null
    const remoteRecord = remoteById.get(recordId) ?? null
    const identity = localRecord ?? remoteRecord ?? baseRecord
    if (!identity)
      throw new Error(`同步记录缺少稳定身份: ${recordId}`)
    identities.set(recordId, identity)
    changes.push({
      recordId,
      base: baseRecord?.row ?? null,
      local: localRecord?.row ?? null,
      remote: remoteRecord?.row ?? null,
    })
  }
  return { changes, identities }
}

/**
 * @description 按一侧当前数据填充全部记录标识，缺失记录保留为空状态。
 * @param identities 全量记录身份。
 * @param records 指定一侧的当前记录。
 * @returns 含缺失记录状态的完整映射。
 */
function createSideMap(
  identities: Map<string, SyncRecord>,
  records: SyncRecord[],
): Map<string, SyncRecord> {
  const values = new Map(records.map(record => [record.id, record]))
  return new Map(
    [...identities].map(([id, identity]) => {
      const value = values.get(id)
      return [
        id,
        {
          ...identity,
          row: value?.row
            ? { ...value.row }
            : null,
        },
      ]
    }),
  )
}

/**
 * @description 将合并模块的记录字段补丁应用到一侧状态。
 * @param records 指定一侧的当前记录。
 * @param recordId 稳定记录标识。
 * @param patch 字段补丁；null 表示删除。
 */
function applyPatchToRecordMap(
  records: Map<string, SyncRecord>,
  recordId: string,
  patch: Record<string, unknown> | null,
): void {
  const current = records.get(recordId)
  if (!current)
    throw new Error(`同步补丁缺少记录身份: ${recordId}`)
  if (patch === null) {
    records.set(recordId, { ...current, row: null })
    return
  }
  if (!Object.keys(patch).length)
    return
  records.set(recordId, {
    ...current,
    row: {
      ...(current.row ?? {}),
      ...patch,
    },
  })
}

/**
 * @description 将通用合并模块的原始冲突附加数据库表和主键信息。
 * @param conflict 通用字段冲突。
 * @param identity 冲突记录身份。
 * @returns 可跨 IPC 展示并供设置页裁决的冲突。
 */
function toSyncConflict(
  conflict: MergeConflict,
  identity: SyncRecord | undefined,
): SyncConflict {
  if (!identity)
    throw new Error(`同步冲突缺少记录身份: ${conflict.recordId}`)
  const values = {
    base: fromMergeValue(conflict.base),
    local: fromMergeValue(conflict.local),
    remote: fromMergeValue(conflict.remote),
  }
  return {
    id: hashText(stableStringify({ recordId: conflict.recordId, field: conflict.field, ...values })),
    table: identity.table,
    recordId: identity.id,
    primaryKey: identity.primaryKey,
    field: conflict.field,
    ...values,
  }
}

/**
 * @description 将合并模块值的 present 状态转换为同步冲突的 exists 状态。
 * @param value 合并模块字段值。
 * @returns 同步域冲突值。
 */
function fromMergeValue(value: MergeConflict['base']): SyncConflictValue {
  return value.present
    ? { exists: true, value: value.value }
    : { exists: false }
}

/**
 * @description 更新本地同步基准中冲突字段的一侧值。
 * @param records 合并记录映射。
 * @param conflict 待处理冲突。
 * @param side 远端值或共同基准值。
 */
function applyConflictToRecordMap(
  records: Map<string, SyncRecord>,
  conflict: SyncConflict,
  side: 'remote' | 'base',
): void {
  const value = conflict[side]
  const current = records.get(conflict.recordId)
  if (!current)
    return
  if (conflict.field === '$record') {
    records.set(conflict.recordId, {
      ...current,
      row: value.exists && isRecord(value.value)
        ? value.value
        : null,
    })
    return
  }
  if (!current.row)
    return
  const row = { ...current.row }
  if (value.exists)
    row[conflict.field] = value.value
  else delete row[conflict.field]
  records.set(conflict.recordId, { ...current, row })
}

/**
 * @description 构造远端已有删除标记而本机缺少共同基准的记录冲突。
 * @param record 本机仍存在的记录。
 * @param local 本机完整记录值。
 * @param remote 远端记录值；已删除时为空。
 * @returns 等待用户选择保留本地或采用远端删除的冲突。
 */
function makeRecordConflict(
  record: SyncRecord,
  local: Record<string, unknown>,
  remote: Record<string, unknown> | null,
): SyncConflict {
  const values = {
    base: { exists: false },
    local: { exists: true, value: local },
    remote: remote
      ? { exists: true, value: remote }
      : { exists: false },
  }
  return {
    id: hashText(stableStringify({ recordId: record.id, field: '$record', ...values })),
    table: record.table,
    recordId: record.id,
    primaryKey: record.primaryKey,
    field: '$record',
    ...values,
  }
}

/**
 * @description 将本地合并的记录集合复制为可独立修改的映射。
 * @param records 输入记录集合。
 * @returns 新建的记录映射。
 */
export function cloneRecords(records: SyncRecord[]): Map<string, SyncRecord> {
  return new Map(records.map(record => [
    record.id,
    {
      ...record,
      row: record.row
        ? { ...record.row }
        : null,
    },
  ]))
}
