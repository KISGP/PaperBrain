import { randomUUID } from 'node:crypto'
import { queueDownloadedFiles } from '@main/domains/search/local'
import { applyRecordChanges } from '@main/domains/sync/engine/apply'
import { MANIFEST_VERSION } from '@main/domains/sync/engine/constants'
import { getFileAssets, inspectLocalFiles, prepareFileSync, removeUnreferencedLocalAssets } from '@main/domains/sync/engine/files'
import { ConcurrentPublishError, publishRecordChanges, publishRemoteManifest, transferFileChanges, uploadFile } from '@main/domains/sync/engine/publish'
import { reconcileRecords } from '@main/domains/sync/engine/reconcile'
import { getTableShapes, identityWithRow, readLocalRecords, recordContentsEqual, recordDisplayName, remoteRecordHash } from '@main/domains/sync/engine/records'
import { cloneManifest, readRemoteManifest } from '@main/domains/sync/engine/remote'
import { readSyncSnapshot, recoverRemoteRebuild } from '@main/domains/sync/engine/snapshot'
import { completeRemoteRebuild, getPendingConflicts, writeBaseline, writeConflicts, writeRemoteRebuildPlan } from '@main/domains/sync/engine/state'
import { type FileCheckpoint, type RemoteFileRef, type RemoteManifest, type RemoteRecordRef, type SyncBaseline, type SyncEngineOutput, type SyncProgressUpdate } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { SERVER_SCHEMA_VERSION } from '@main/infra/db/migrations'
import { type SyncHistoryItem, type SyncMode } from '@shared/sync'
import log from 'electron-log/main'

export { RemoteSchemaOutdatedError } from '@main/domains/sync/engine/snapshot'
export type { SyncEngineOutput } from '@main/domains/sync/engine/types'

const syncLog = log.scope('sync')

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
 * @description 以本机文库全量重建远端清单并重置共同基准：远端结构版本过旧时的覆盖升级动作。
 * @param core 当前文库及设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param backend 当前目标的文件访问面。
 * @param onProgress 阶段与逐项传输进度回调。
 * @param onHistoryItem 已完成项目的历史记录回调。
 * @returns 上传的记录数、文件数与字节数。
 * @remarks 仅允许远端结构版本低于本机时执行；远端独有记录与文件被本机状态替换，未在清单引用的
 *          内容对象留在远端不清理。本机缺失的文件保留远端引用（无引用时跳过并记日志）。指针竞态
 *          按既有并发检测处理，由调用方决定重试。
 */
export async function rebuildRemoteLibrary(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  onProgress?: (progress: SyncProgressUpdate) => void,
  onHistoryItem?: (item: SyncHistoryItem) => void,
): Promise<{ uploadedRecords: number, uploadedFiles: number, bytesUp: number, bytesDown: number }> {
  const usageBefore = backend.usage()
  const report = (progress: SyncProgressUpdate) => {
    const usage = backend.usage()
    onProgress?.({
      ...progress,
      bytesUp: usage.bytesUp - usageBefore.bytesUp,
      bytesDown: usage.bytesDown - usageBefore.bytesDown,
    })
  }
  report({
    phase: 'reading',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const remote = await readRemoteManifest(backend, report)
  if (remote.manifest.schemaVersion > SERVER_SCHEMA_VERSION)
    throw new Error('远端文库来自更新版本的 PaperBrain，不能以本机数据覆盖；请先升级本机客户端')
  const shapes = getTableShapes(core)
  if (await recoverRemoteRebuild(core, targetId, backend, remote.manifest, shapes)) {
    const usageAfter = backend.usage()
    return {
      uploadedRecords: 0,
      uploadedFiles: 0,
      bytesUp: usageAfter.bytesUp - usageBefore.bytesUp,
      bytesDown: usageAfter.bytesDown - usageBefore.bytesDown,
    }
  }
  if (remote.manifest.schemaVersion === SERVER_SCHEMA_VERSION)
    throw new Error('远端文库结构已是当前版本，无需覆盖升级')
  const localRecords = readLocalRecords(core, shapes)
  const recordsById = new Map(localRecords.map(record => [record.id, record]))
  const assets = getFileAssets(core, recordsById)
  const upgradeId = randomUUID()
  const nextManifest: RemoteManifest = {
    format: MANIFEST_VERSION,
    generation: remote.manifest.generation,
    commitId: remote.manifest.commitId,
    schemaVersion: SERVER_SCHEMA_VERSION,
    schemaUpgradeId: upgradeId,
    records: Object.create(null) as Record<string, RemoteRecordRef>,
    files: Object.create(null) as Record<string, RemoteFileRef>,
  }
  let uploadedRecords = 0
  let completed = 0
  for (const record of localRecords) {
    completed += 1
    const payload = JSON.stringify(identityWithRow(record))
    const hash = remoteRecordHash(record)
    const existing = remote.manifest.records[record.id]
    if (!existing || existing.hash !== hash) {
      const bytes = new TextEncoder().encode(payload)
      await backend.upload(`records/${hash}.json`, bytes, 'application/json')
      uploadedRecords += 1
      onHistoryItem?.({
        kind: 'record',
        action: 'upload',
        label: recordDisplayName(record),
        bytes: bytes.byteLength,
      })
    }
    nextManifest.records[record.id] = {
      table: record.table,
      primaryKey: record.primaryKey,
      hash,
    }
    report({
      phase: 'transferringRecords',
      currentItem: record.id,
      completed,
      total: localRecords.length,
      bytesUp: 0,
      bytesDown: 0,
    })
  }
  report({
    phase: 'transferringRecords',
    currentItem: null,
    completed,
    total: localRecords.length,
    bytesUp: 0,
    bytesDown: 0,
  })
  const localFiles = await inspectLocalFiles(assets, {}, new Set(), report)
  let uploadedFiles = 0
  completed = 0
  const nextFiles: Record<string, FileCheckpoint> = Object.create(null) as Record<string, FileCheckpoint>
  const existingContentHashes = new Set<string>()
  for (const asset of assets) {
    completed += 1
    const local = localFiles.get(asset.key) ?? null
    const remoteRef = remote.manifest.files[asset.key]
    if (!local) {
      if (remoteRef) {
        nextManifest.files[asset.key] = remoteRef
        syncLog.warn(`覆盖升级远端：本机文件缺失，保留远端引用: ${asset.displayName}`)
      }
      else {
        syncLog.warn(`覆盖升级远端：本机文件缺失且远端无引用，跳过: ${asset.displayName}`)
      }
      continue
    }
    if (remoteRef && remoteRef.hash === local.hash) {
      nextManifest.files[asset.key] = remoteRef
    }
    else {
      const bytesBefore = backend.usage().bytesUp
      const reference = await uploadFile(
        backend,
        local.path,
        { hash: local.hash, size: local.size },
        existingContentHashes,
        false,
        () => {},
      )
      nextManifest.files[asset.key] = reference
      uploadedFiles += 1
      onHistoryItem?.({
        kind: 'file',
        action: 'upload',
        label: asset.displayName,
        bytes: backend.usage().bytesUp - bytesBefore,
      })
    }
    nextFiles[asset.key] = {
      hash: local.hash,
      size: local.size,
      mtimeMs: local.mtimeMs,
    }
    report({
      phase: 'transferringFiles',
      currentItem: asset.displayName,
      completed,
      total: assets.length,
      bytesUp: 0,
      bytesDown: 0,
    })
  }
  report({
    phase: 'publishing',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const baseline: Omit<SyncBaseline, 'manifestHash'> = {
    records: localRecords,
    files: nextFiles,
    forceLocalIds: [],
    forceLocalFields: [],
    forceLocalFiles: [],
  }
  const manifestHash = await publishRemoteManifest(
    backend,
    remote.manifest,
    remote.hash,
    nextManifest,
    report,
    hash => writeRemoteRebuildPlan(core, targetId, {
      upgradeId,
      schemaVersion: SERVER_SCHEMA_VERSION,
      baseline: { ...baseline, manifestHash: hash },
    }),
  )
  completeRemoteRebuild(core, targetId, { ...baseline, manifestHash })
  report({
    phase: 'publishing',
    currentItem: null,
    completed: 1,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
  })
  const usageAfter = backend.usage()
  return {
    uploadedRecords,
    uploadedFiles,
    bytesUp: usageAfter.bytesUp - usageBefore.bytesUp,
    bytesDown: usageAfter.bytesDown - usageBefore.bytesDown,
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
  const pathChanges = applyRecordChanges(core, snapshot, recordPlan)
  // 远端删除/级联删除后的附件文件同步清理，避免磁盘残留无引用内容
  removeUnreferencedLocalAssets(core, recordPlan.localBefore, [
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
    core,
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
  if (fileTransfer.downloadedFiles) {
    const downloaded = filePlan.assets.filter(({ key, table }) => {
      const choice = filePlan.choices.get(key)
      return table === 'attachments' && choice?.source === 'remote' && choice.hash !== filePlan.localFiles.get(key)?.hash
    })
    queueDownloadedFiles(core.handle.raw, downloaded.map(asset => asset.key))
  }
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
