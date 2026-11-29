import type { SyncConflict, SyncMode } from '@shared/sync'
import type { Core } from '../../../infra/core'
import type { SyncFileBackend } from '../types'
import log from 'electron-log/main'
import { rm, stat } from 'fs-extra'
import { hashBytes, isRecord, stableStringify } from './codec'
import { fileAssetKeyFromConflict, getFileAssets, inspectLocalFiles, readHashValue, readRemoteFileReference, removeUnreferencedLocalAssets, writeAttachment, writeChunkedAttachment } from './files'
import { cloneRecords } from './reconcile'
import { applyLocalRecords, getTableShapes, readLocalRecords } from './records'
import { getPendingConflicts, readBaseline, writeBaseline, writeConflicts } from './state'

const syncLog = log.scope('sync')

/**
 * @description 在设备域持久化共同基准和冲突列表。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param resolutions 冲突裁决。
 * @param backend 当前目标的文件访问面。
 * @param mode 当前本机同步方向。
 * @returns 已更新的待处理冲突列表。
 */
export async function resolveSyncConflicts(
  core: Core,
  targetId: string,
  resolutions: Array<{ conflictId: string, choice: 'local' | 'remote' }>,
  backend: SyncFileBackend,
  mode: SyncMode,
): Promise<SyncConflict[]> {
  const pending = getPendingConflicts(core, targetId)
  const selected = new Map(resolutions.map(resolution => [resolution.conflictId, resolution]))
  if (!selected.size)
    return pending
  if (resolutions.some(resolution => !pending.some(conflict => conflict.id === resolution.conflictId))) {
    throw new Error('同步冲突已更新，请刷新后重新选择')
  }
  const shapes = getTableShapes(core)
  const baseline = readBaseline(core, targetId, shapes)
  if (!baseline)
    throw new Error('缺少同步共同基准，无法应用冲突裁决')
  const records = new Map(baseline.records.map(record => [record.id, record]))
  const forceLocalIds = new Set(baseline.forceLocalIds)
  const forceLocalFields = new Map(
    baseline.forceLocalFields.map(entry => [`${entry.recordId}\u0000${entry.field}`, entry]),
  )
  const forceLocalFiles = new Set(baseline.forceLocalFiles)
  const initialRecords = readLocalRecords(core, shapes)
  const initialById = new Map(initialRecords.map(record => [record.id, record]))
  // 裁决累积在内存副本上:全部冲突改写完毕后单事务落库,中途失败不留半裁决状态
  const working = cloneRecords(initialRecords)
  const keep = pending.filter(conflict => !selected.has(conflict.id))

  for (const conflict of pending) {
    const resolution = selected.get(conflict.id)
    if (!resolution)
      continue
    if (conflict.field === '$content') {
      const chosen = resolution.choice === 'local'
        ? conflict.local
        : conflict.remote
      const remoteHash = readHashValue(conflict.remote)
      const nextBaseHash = remoteHash
      const fileAssets = getFileAssets(core, working)
      const asset = fileAssets.find(candidate => candidate.key === fileAssetKeyFromConflict(conflict))
      if (!asset)
        throw new Error('冲突文件记录已不存在')
      const currentFiles = await inspectLocalFiles(fileAssets, baseline.files, new Set())
      const localFile = currentFiles.get(asset.key)
      const chosenHash = readHashValue(chosen)
      // 文件操作前先验持留方向的本地内容仍存在,避免下载/删除后才失败留下混合状态
      if (resolution.choice === 'local' && chosenHash && !localFile) {
        throw new Error('本机附件内容已不存在，无法保留本机版本')
      }
      if (resolution.choice === 'remote' && chosenHash) {
        const reference = readRemoteFileReference(chosen)
        if (reference?.chunks?.length) {
          await writeChunkedAttachment(asset.path, reference, hash => backend.download(`objects/${hash}`))
        }
        else {
          const bytes = await backend.download(`objects/${chosenHash}`)
          if (hashBytes(bytes) !== chosenHash || (reference && bytes.byteLength !== reference.size)) {
            throw new Error('远端附件摘要校验失败')
          }
          await writeAttachment(asset.path, bytes)
        }
      }
      else if (resolution.choice === 'remote') {
        await rm(asset.path, { force: true })
      }
      if (nextBaseHash) {
        const fileInfo = await stat(asset.path)
        baseline.files[asset.key] = {
          hash: nextBaseHash,
          size: fileInfo.size,
          mtimeMs: fileInfo.mtimeMs,
        }
      }
      else {
        delete baseline.files[asset.key]
      }
      if (resolution.choice === 'local') {
        forceLocalFiles.add(asset.key)
      }
      continue
    }

    const record = records.get(conflict.recordId)
    // 记录已从基准消失：冲突失效，直接丢弃（不再让整个裁决因旧冲突失败）
    if (!record)
      continue
    // 冲突快照与当前本地值不一致：旧裁决会覆盖冲突产生后的新编辑，丢弃后由下一轮同步重新生成
    const currentRow = working.get(conflict.recordId)?.row ?? null
    const sameLocal
      = conflict.field === '$record'
        ? conflict.local.exists
          ? !!currentRow
          && isRecord(conflict.local.value)
          && stableStringify(currentRow) === stableStringify(conflict.local.value)
          : !currentRow
        : conflict.local.exists
          ? stableStringify(currentRow?.[conflict.field]) === stableStringify(conflict.local.value)
          : currentRow?.[conflict.field] === undefined
    if (!sameLocal) {
      syncLog.warn(`冲突已过期，丢弃: record=${conflict.recordId} field=${conflict.field}`)
      continue
    }
    const chosenValue = resolution.choice === 'local'
      ? conflict.local
      : conflict.remote
    const remoteValue = conflict.remote
    if (conflict.field === '$record') {
      const chosenRow = chosenValue.exists && isRecord(chosenValue.value)
        ? chosenValue.value
        : null
      const remoteRow = remoteValue.exists && isRecord(remoteValue.value)
        ? remoteValue.value
        : null
      const baseValue = { ...record, row: remoteRow }
      const localValue = { ...record, row: chosenRow }
      working.set(record.id, localValue)
      records.set(record.id, baseValue)
      if (resolution.choice === 'local') {
        forceLocalIds.add(record.id)
        if (mode === 'pull-only' && conflict.table === 'attachments') {
          const attachmentId = String(conflict.primaryKey[0])
          for (const asset of getFileAssets(core, working)) {
            if (asset.parentAttachmentId === attachmentId)
              forceLocalFiles.add(asset.key)
          }
        }
      }
      else {
        forceLocalIds.delete(record.id)
      }
    }
    else {
      const row = {
        ...(record.row ?? {}),
      }
      if (remoteValue.exists)
        row[conflict.field] = remoteValue.value
      else delete row[conflict.field]
      records.set(record.id, { ...record, row })
      const localRow = {
        ...(working.get(record.id)?.row ?? {}),
      }
      if (chosenValue.exists)
        localRow[conflict.field] = chosenValue.value
      else delete localRow[conflict.field]
      working.set(record.id, { ...record, row: localRow })
      if (resolution.choice === 'local' && mode === 'pull-only') {
        forceLocalFields.set(`${record.id}\u0000${conflict.field}`, {
          recordId: record.id,
          field: conflict.field,
        })
      }
    }
  }

  // 单事务提交全部行变更与基线/冲突清单;文件清理在事务后执行,失败仅留未引用残留由下轮回收
  core.handle.raw.transaction(() => {
    applyLocalRecords(core, shapes, initialById, working)
    baseline.records = [
      ...records.values(),
    ]
    baseline.forceLocalIds = [...forceLocalIds]
    baseline.forceLocalFields = [
      ...forceLocalFields.values(),
    ]
    baseline.forceLocalFiles = [...forceLocalFiles]
    writeBaseline(core, targetId, baseline)
    writeConflicts(core, targetId, keep)
  })()
  await removeUnreferencedLocalAssets(core, initialById, [
    ...working.values(),
  ])
  return keep
}
