import { randomUUID } from 'node:crypto'
import { hashBytes, stableStringify } from '@main/domains/sync/engine/codec'
import { conflictFileFingerprint, conflictFilePath, conflictFilePaths, diskPathKey, markConflictResolutionCommitted, recoverConflictResolution, statConflictFile } from '@main/domains/sync/engine/conflictCommit'
import { fileAssetKeyFromConflict, getFileAssets, inspectLocalFiles, readHashValue, readRemoteFileReference, writeAttachment, writeChunkedAttachment } from '@main/domains/sync/engine/files'
import { cloneRecords } from '@main/domains/sync/engine/reconcile'
import { applyLocalRecords, getTableShapes, readLocalRecords, recordContentsEqual } from '@main/domains/sync/engine/records'
import { readCompatibleRemote } from '@main/domains/sync/engine/snapshot'
import { getPendingConflicts, hasConflictResolutionPlan, readBaseline, writeConflictResolutionPlan, writeDurableConflictState } from '@main/domains/sync/engine/state'
import { type ConflictFileChange, type ConflictResolutionPlan, type FileAsset, type LocalFileState, type RemoteFileRef } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { checkDraft } from '@main/infra/documentFiles'
import { fileFingerprint } from '@main/infra/files/version'
import { isRecord } from '@main/infra/records'
import { type SyncConflict, type SyncMode } from '@shared/sync'
import log from 'electron-log/main'

const syncLog = log.scope('sync')

/**
 * @description 暂存所选冲突版本，提交文库变更并补完附件及设备状态。
 * @param core 当前设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param resolutions 冲突裁决。
 * @param backend 当前目标的文件访问面。
 * @param mode 当前本机同步方向。
 * @returns 已更新的待处理冲突列表。
 * @remarks 调用方持有同步锁，并已恢复待完成的裁决。
 */
export async function resolveSyncConflicts(
  core: Core,
  targetId: string,
  resolutions: Array<{ conflictId: string, choice: 'local' | 'remote' }>,
  backend: SyncFileBackend,
  mode: SyncMode,
): Promise<SyncConflict[]> {
  if (hasConflictResolutionPlan(core))
    throw new Error('请先完成上一批同步裁决的清理')
  const shapes = getTableShapes(core)
  await readCompatibleRemote(core, targetId, backend, shapes)
  const pending = getPendingConflicts(core, targetId)
  const selected = new Map(resolutions.map(resolution => [resolution.conflictId, resolution]))
  if (!selected.size)
    return pending
  if (resolutions.some(resolution => !pending.some(conflict => conflict.id === resolution.conflictId))) {
    throw new Error('同步冲突已更新，请刷新后重新选择')
  }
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
  const working = cloneRecords(initialRecords)
  const keep = pending.filter(conflict => !selected.has(conflict.id))

  for (const conflict of pending) {
    const resolution = selected.get(conflict.id)
    if (!resolution || conflict.field === '$content')
      continue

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

  const previousAssets = getFileAssets(core, initialById)
  const oldByKey = new Map(previousAssets.map(asset => [asset.key, asset]))
  const nextByKey = new Map(getFileAssets(core, working).map(asset => [asset.key, asset]))
  const files: ConflictFileChange[] = []
  const downloads = new Map<number, RemoteFileRef | null>()
  const checkedFiles = new Map<string, ReturnType<typeof statConflictFile>>()
  const inspectedFiles = new Map<string, LocalFileState>()
  const actedOnContents = new Set<string>()
  const relocatedByReplacement = new Set<string>()
  const checkLocalFile = async (asset: FileAsset) => {
    if (inspectedFiles.has(asset.path))
      return inspectedFiles.get(asset.path)
    const before = statConflictFile(asset.path)
    const file = (await inspectLocalFiles([asset], {}, new Set())).get(asset.key) ?? null
    assertFileUnchanged(asset.path, before)
    checkedFiles.set(asset.path, before)
    inspectedFiles.set(asset.path, file)
    return file
  }
  for (const conflict of pending) {
    const resolution = selected.get(conflict.id)
    if (!resolution || conflict.field !== '$content')
      continue
    const key = fileAssetKeyFromConflict(conflict)
    const asset = nextByKey.get(key)
    if (!asset)
      continue
    const previous = oldByKey.get(key) ?? asset
    const localFile = await checkLocalFile(previous)
    if ((localFile?.hash ?? null) !== readHashValue(conflict.local)) {
      syncLog.warn(`附件冲突已过期: asset=${key}`)
      continue
    }
    if (actedOnContents.has(key))
      throw new Error('同一附件收到多个有效裁决，请刷新冲突清单')
    actedOnContents.add(key)
    const remoteHash = readHashValue(conflict.remote)
    const reference = readRemoteFileReference(conflict.remote)
    if (resolution.choice === 'remote') {
      if (previous.path !== asset.path) {
        checkRelocationTarget(asset.path, previous.path, checkedFiles)
        relocatedByReplacement.add(key)
      }
      if (remoteHash)
        downloads.set(files.length, reference)
      files.push({
        key,
        ...(asset.table === 'attachments' && { attachment: true }),
        path: conflictFilePath(core, asset.path),
        hash: remoteHash,
        before: conflictFileFingerprint(checkedFiles.get(asset.path)),
      })
      forceLocalFiles.delete(key)
    }
    else if (localFile) {
      if (remoteHash) {
        // 本机文件属性不能用于复用远端基准摘要。
        baseline.files[key] = { hash: remoteHash, size: reference?.size ?? 0, mtimeMs: -1 }
      }
      else {
        delete baseline.files[key]
      }
      forceLocalFiles.add(key)
    }
  }

  for (const [key, asset] of nextByKey) {
    const previous = oldByKey.get(key)
    if (!previous || previous.path === asset.path || relocatedByReplacement.has(key))
      continue
    const localFile = await checkLocalFile(previous)
    if (!localFile)
      continue
    checkRelocationTarget(asset.path, previous.path, checkedFiles)
    files.push({
      key: null,
      path: conflictFilePath(core, asset.path),
      from: conflictFilePath(core, previous.path),
      hash: localFile.hash,
      before: conflictFileFingerprint(checkedFiles.get(asset.path)),
    })
    const checkpoint = baseline.files[key]
    if (checkpoint)
      checkpoint.mtimeMs = -1
  }

  const plannedPaths = new Set(files.map(file => diskPathKey(file.path)))
  const moves = files.filter((file): file is ConflictFileChange & { from: string } => file.from !== undefined)
  const movedPaths = new Set(moves.map(file => diskPathKey(file.from)))
  if (
    plannedPaths.size !== files.length || movedPaths.size !== moves.length
    || moves.some(file => diskPathKey(file.from) !== diskPathKey(file.path) && plannedPaths.has(diskPathKey(file.from)))
  ) {
    throw new Error('同步裁决的附件路径重叠')
  }
  baseline.records = [
    ...records.values(),
  ]
  baseline.forceLocalIds = [...forceLocalIds]
  baseline.forceLocalFields = [
    ...forceLocalFields.values(),
  ]
  baseline.forceLocalFiles = [...forceLocalFiles]
  const plan: ConflictResolutionPlan = {
    id: randomUUID(),
    targetId,
    conflictIds: [
      ...selected.keys(),
    ],
    files,
    baseline,
    conflicts: keep,
    finished: false,
  }
  captureConflictFiles(core, plan)
  writeDurableConflictState(core.localHandle, () => writeConflictResolutionPlan(core, plan))
  try {
    for (const [index, reference] of downloads) {
      const file = files[index]
      const { stage, partial } = conflictFilePaths(core, plan.id, index, file)
      if (reference?.chunks?.length) {
        await writeChunkedAttachment(stage, reference, hash => backend.download(`objects/${hash}`), partial)
      }
      else {
        const bytes = await backend.download(`objects/${file.hash}`)
        if (hashBytes(bytes) !== file.hash || (reference && bytes.byteLength !== reference.size))
          throw new Error('远端附件摘要校验失败')
        await writeAttachment(stage, bytes, partial)
      }
    }
    const commitRows = core.handle.raw.transaction(() => {
      const currentRecords = readLocalRecords(core, shapes)
      if (
        currentRecords.length !== initialById.size
        || currentRecords.some(record => !recordContentsEqual(initialById.get(record.id) ?? null, record))
      ) {
        throw new Error('同步裁决期间文库已修改，请重试')
      }
      for (const [path, before] of checkedFiles)
        assertFileUnchanged(path, before)
      captureConflictFiles(core, plan)
      applyLocalRecords(core, shapes, initialById, working)

      // 级联删除后的实际记录决定哪些文件失去引用。
      const retained = getFileAssets(core, cloneRecords(readLocalRecords(core, shapes)))
      const retainedPaths = new Set(retained.map(asset => diskPathKey(asset.path)))
      const retainedKeys = new Set(retained.map(asset => asset.key))
      const stagedFileCount = files.length
      for (const asset of previousAssets) {
        const path = conflictFilePath(core, asset.path)
        const normalized = diskPathKey(path)
        if (
          (!retainedKeys.has(asset.key) || relocatedByReplacement.has(asset.key))
          && !retainedPaths.has(diskPathKey(asset.path)) && !plannedPaths.has(normalized) && !movedPaths.has(normalized)
        ) {
          files.push({
            key: null,
            path,
            hash: null,
            before: conflictFileFingerprint(statConflictFile(asset.path)),
          })
          plannedPaths.add(normalized)
        }
      }
      files.forEach((file, index) => {
        const { target } = conflictFilePaths(core, plan.id, index, file)
        if (file.hash && !retainedPaths.has(diskPathKey(target)))
          throw new Error('文件裁决与文库记录删除冲突，请分别处理')
      })
      if (files.length !== stagedFileCount)
        captureConflictFiles(core, plan)
      if (files.length !== stagedFileCount)
        writeDurableConflictState(core.localHandle, () => writeConflictResolutionPlan(core, plan))
      markConflictResolutionCommitted(core, plan.id)
    })
    writeDurableConflictState(core.handle, () => commitRows.immediate())
  }
  catch (error) {
    recoverConflictResolution(core, shapes)
    throw error
  }
  recoverConflictResolution(core, shapes)
  return keep
}

/**
 * @description 固定裁决涉及的路径签名，并在提交前检查编辑器草稿。
 */
function captureConflictFiles(core: Core, plan: ConflictResolutionPlan): void {
  plan.files.forEach((file, index) => {
    const { target, from } = conflictFilePaths(core, plan.id, index, file)
    checkDraft(target)
    if (from)
      checkDraft(from)
    if (file.targetBefore === undefined)
      file.targetBefore = fileFingerprint(target)
    if (from && file.sourceBefore === undefined) {
      const source = fileFingerprint(from)
      if (!source)
        throw new Error('同步裁决移动来源已不存在')
      file.sourceBefore = source
    }
  })
}

/**
 * @description 检查裁决暂存期间附件是否被删除、替换或写入。
 */
function assertFileUnchanged(path: string, before: ReturnType<typeof statConflictFile>): void {
  if (conflictFileFingerprint(before) !== conflictFileFingerprint(statConflictFile(path))) {
    throw new Error('同步裁决期间本机文件已修改，请重试')
  }
}

/**
 * @description 检查迁移目标未被其他文件占用，并保存提交前复核所需的属性。
 */
function checkRelocationTarget(
  target: string,
  from: string,
  checked: Map<string, ReturnType<typeof statConflictFile>>,
): void {
  const info = statConflictFile(target)
  if (info && diskPathKey(target) !== diskPathKey(from))
    throw new Error('同步裁决的目标附件路径已被占用')
  checked.set(target, info)
}
