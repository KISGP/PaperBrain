import type { SyncHistoryItem, SyncMode } from '@shared/sync'
import type { Core } from '../../infra/core'
import type { SyncEngineOutput, SyncProgressUpdate } from './engine/types'
import type { SyncFileBackend } from './types'
import { applyRecordChanges } from './engine/apply'
import { getFileAssets, prepareFileSync, removeUnreferencedLocalAssets } from './engine/files'
import { ConcurrentPublishError, publishRecordChanges, publishRemoteManifest, transferFileChanges } from './engine/publish'
import { reconcileRecords } from './engine/reconcile'
import { readLocalRecords, recordContentsEqual, recordDisplayName } from './engine/records'
import { cloneManifest } from './engine/remote'
import { readSyncSnapshot } from './engine/snapshot'
import { getPendingConflicts, writeBaseline, writeConflicts } from './engine/state'

export type { SyncEngineOutput } from './engine/types'

/** 发布竞态重试上限:每次重试都会重新拉取远端清单完成合并,超限视为目标持续被他人占用。 */
const MAX_PUBLISH_RETRIES = 3

/**
 * @description 按当前后端和本机同步方向执行一轮文库同步。
 * @param core 当前文库及设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param backend 当前目标的文件访问面。
 * @param onProgress 同步阶段和逐项传输进度回调。
 * @param resumeExistingObjects 是否校验并复用上次未提交留下的内容对象。
 * @param mode 本轮同步采用的方向。
 * @param onHistoryItem 已完成项目的历史记录回调。
 * @returns 本轮传输摘要及待用户裁决的冲突。
 * @remarks 发布前校验远端指针,其他设备并发推进时自动重跑整轮(重读远端清单即完成合并),
 *          仅成功轮的历史记录与基线落库;超限抛出并发错误由上层转用户提示。
 */
export async function runSync(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  onProgress?: (progress: SyncProgressUpdate) => void,
  resumeExistingObjects = false,
  mode: SyncMode = 'bidirectional',
  onHistoryItem?: (item: SyncHistoryItem) => void,
): Promise<SyncEngineOutput> {
  const usageBefore = backend.usage()
  const report = (progress: SyncProgressUpdate) => {
    const usage = backend.usage()
    onProgress?.({
      ...progress,
      bytesUp: usage.bytesUp - usageBefore.bytesUp,
      bytesDown: usage.bytesDown - usageBefore.bytesDown,
    })
  }
  let output: SyncEngineOutput | null = null
  for (let attempt = 0; attempt < MAX_PUBLISH_RETRIES; attempt++) {
    const history: SyncHistoryItem[] = []
    const isRetry = attempt > 0
    try {
      output = await runSyncAttempt(core, targetId, backend, report, isRetry || resumeExistingObjects, mode, item => history.push(item))
      for (const item of history) onHistoryItem?.(item)
      break
    }
    catch (error) {
      if (!(error instanceof ConcurrentPublishError) || attempt === MAX_PUBLISH_RETRIES - 1)
        throw error
    }
  }
  if (!output)
    throw new ConcurrentPublishError()
  const usageAfter = backend.usage()
  return {
    result: {
      ...output.result,
      bytesUp: usageAfter.bytesUp - usageBefore.bytesUp,
      bytesDown: usageAfter.bytesDown - usageBefore.bytesDown,
    },
    conflicts: output.conflicts,
  }
}

/**
 * @description 单轮同步尝试:快照读取、三路合并、应用与发布;发布时指针被他人推进即抛并发错误。
 */
async function runSyncAttempt(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  report: (progress: SyncProgressUpdate) => void,
  resumeExistingObjects = false,
  mode: SyncMode = 'bidirectional',
  onHistoryItem?: (item: SyncHistoryItem) => void,
): Promise<SyncEngineOutput> {
  report({
    phase: 'reading',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const snapshot = await readSyncSnapshot(core, targetId, backend, mode, report)
  report({
    phase: 'reading',
    currentItem: null,
    completed: 1,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  report({
    phase: 'merging',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const recordPlan = reconcileRecords(snapshot, mode)
  const baselineRecords = new Map((snapshot.baseline?.records ?? []).map(record => [record.id, record]))
  report({
    phase: 'merging',
    currentItem: null,
    completed: 1,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  report({
    phase: 'applying',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  // 快照读取后用户可能已改库：落库前重读比对，避免用旧快照整行覆盖新编辑
  const currentRecords = readLocalRecords(core, snapshot.shapes)
  const currentById = new Map(currentRecords.map(record => [record.id, record]))
  for (const [id, before] of recordPlan.localBefore) {
    if (!recordContentsEqual(before, currentById.get(id) ?? null)) {
      throw new Error('同步期间本地数据已变更，请稍后重试')
    }
  }
  const pathChanges = await applyRecordChanges(core, snapshot, recordPlan)
  // 远端删除/级联删除后的附件文件同步清理，避免磁盘残留无引用内容
  await removeUnreferencedLocalAssets(core, recordPlan.localBefore, [
    ...recordPlan.mergedLocal.values(),
  ])
  for (const [id, record] of recordPlan.mergedLocal) {
    const before = recordPlan.localBefore.get(id) ?? null
    if (recordContentsEqual(before, record))
      continue
    // push-only 不读取远端内容(remoteCurrent 为占位空行),下载方向的历史判定无意义
    if (mode === 'push-only')
      continue
    const remote = recordPlan.remoteCurrent.get(id) ?? null
    const base = baselineRecords.get(id) ?? null
    if (!recordContentsEqual(base, remote) && before?.row && !record.row) {
      onHistoryItem?.({
        kind: 'record',
        action: 'download-delete',
        label: recordDisplayName(before),
        bytes: 0,
      })
    }
    else if (!recordContentsEqual(base, remote) && record.row) {
      onHistoryItem?.({
        kind: 'record',
        action: 'download',
        label: recordDisplayName(record),
        bytes: 0,
      })
    }
  }
  report({
    phase: 'applying',
    currentItem: null,
    completed: 1,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const filePlan = await prepareFileSync(
    core,
    recordPlan.mergedLocal,
    snapshot.baseline?.files ?? {},
    pathChanges,
    snapshot.remote.manifest.files,
    mode,
    snapshot.baseline?.forceLocalFiles ?? [],
    report,
  )
  const conflictsById = new Map(
    [
      ...getPendingConflicts(core, targetId),
      ...recordPlan.conflicts,
      ...filePlan.conflicts,
    ]
      .map(conflict => [conflict.id, conflict]),
  )
  const conflicts = [
    ...conflictsById.values(),
  ]
  for (const conflict of conflicts) {
    const label = conflict.displayName
      ? `${conflict.table === 'figure_assets'
        ? '提取文件'
        : '附件'} · ${conflict.displayName}`
      : `${conflict.table} · ${conflict.primaryKey.map(String).join(' / ')} · ${conflict.field}`
    onHistoryItem?.({
      kind: 'conflict',
      action: 'conflict',
      label,
      bytes: 0,
    })
  }
  const nextManifest = cloneManifest(snapshot.remote.manifest)
  const remoteFileKeysBefore = new Set(Object.keys(nextManifest.files))
  const previousAssets = new Map(
    getFileAssets(core, recordPlan.localBefore).map(asset => [asset.key, asset]),
  )
  const removedFileKeys = new Set<string>()
  const forcedLocalIds = new Set(snapshot.baseline?.forceLocalIds ?? [])
  const deletedRemoteRecords = [...recordPlan.desiredRemote].flatMap(([id, desired]) => {
    const current = recordPlan.remoteCurrent.get(id) ?? null
    return !desired?.row && current?.row
      ? [current]
      : []
  })
  if (mode === 'push-only' || forcedLocalIds.size) {
    const deletedIds = new Set(
      [...recordPlan.desiredRemote].flatMap(([id, desired]) =>
        (baselineRecords.get(id)?.row || forcedLocalIds.has(id))
        && !recordPlan.localBefore.get(id)?.row
        && !desired?.row
          ? [id]
          : [],
      ),
    )
    for (const asset of getFileAssets(core, baselineRecords)) {
      if (deletedIds.has(asset.recordId))
        removedFileKeys.add(asset.key)
    }
  }
  const uploadedRecords = await publishRecordChanges(
    backend,
    recordPlan,
    nextManifest,
    report,
    resumeExistingObjects,
    onHistoryItem,
  )
  const fileTransfer = await transferFileChanges(
    backend,
    filePlan,
    snapshot.baseline?.files ?? {},
    recordPlan.conflicts,
    nextManifest,
    mode,
    removedFileKeys,
    report,
    resumeExistingObjects,
    onHistoryItem,
  )
  report({
    phase: 'publishing',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const manifestHash = await publishRemoteManifest(
    backend,
    snapshot.remote.manifest,
    snapshot.remote.hash,
    nextManifest,
    report,
  )
  for (const record of deletedRemoteRecords) {
    onHistoryItem?.({
      kind: 'record',
      action: 'upload-delete',
      label: recordDisplayName(record),
      bytes: 0,
    })
  }
  for (const key of remoteFileKeysBefore) {
    if (Object.hasOwn(nextManifest.files, key))
      continue
    const asset = previousAssets.get(key)
    if (!asset)
      continue
    onHistoryItem?.({
      kind: 'file',
      action: 'upload-delete',
      label: asset.displayName,
      bytes: 0,
    })
  }
  report({
    phase: 'publishing',
    currentItem: null,
    completed: 1,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })

  writeBaseline(core, targetId, {
    records: [
      ...recordPlan.nextBaseline.values(),
    ],
    files: fileTransfer.nextFiles,
    manifestHash,
    forceLocalIds: [],
    forceLocalFields: [],
    forceLocalFiles: [],
  })
  writeConflicts(core, targetId, conflicts)

  return {
    result: {
      status: conflicts.length ? 'conflicts' : 'completed',
      uploadedRecords,
      downloadedRecords: recordPlan.downloadedRecords,
      uploadedFiles: fileTransfer.uploadedFiles,
      downloadedFiles: fileTransfer.downloadedFiles,
      conflicts: conflicts.length,
      bytesUp: 0,
      bytesDown: 0,
    },
    conflicts,
  }
}
