import { createHash, randomUUID } from 'node:crypto'
import { hashBytes } from '@main/domains/sync/engine/codec'
import { FILE_CHUNK_BYTES, MANIFEST_HEAD_KEY, MANIFEST_PREFIX, MANIFEST_VERSION } from '@main/domains/sync/engine/constants'
import { fileAssetKeyFromConflict, readFileChunks, writeAttachment, writeChunkedAttachment } from '@main/domains/sync/engine/files'
import { identityWithRow, recordContentsEqual, recordDisplayName, remoteRecordHash } from '@main/domains/sync/engine/records'
import { encodePagedManifest, manifestsEqual, readRemoteHeadPointer } from '@main/domains/sync/engine/remote'
import { type FileCheckpoint, type FileSyncPlan, type RecordMergePlan, type RemoteFileRef, type RemoteManifest, type RemoteManifestPointer, type SyncProgressUpdate } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { type SyncConflict, type SyncHistoryItem, type SyncMode } from '@shared/sync'
import { readFile, stat } from 'fs-extra'

/**
 * @description 发布窗口内其他设备已推进远端提交:本轮基于的清单已过期。
 * @remarks 调用方捕获后应重跑整轮同步(重读远端清单即完成 rebase),不可继续覆盖指针。
 */
export class ConcurrentPublishError extends Error {
  constructor() {
    super('同步目标已被其他设备更新，正在合并后重试')
    this.name = 'ConcurrentPublishError'
  }
}

/**
 * @description 校验远端提交指针仍与本轮基清单一致;他人已发布或指针被移除时抛并发错误。
 * @param backend 当前目标的文件访问面。
 * @param currentManifest 本轮读取并基于的远端清单。
 */
async function assertHeadUnchanged(
  backend: SyncFileBackend,
  currentManifest: RemoteManifest,
): Promise<void> {
  const head = await readRemoteHeadPointer(backend)
  if (head) {
    if (head.generation !== currentManifest.generation || head.commitId !== currentManifest.commitId)
      throw new ConcurrentPublishError()
    return
  }
  if (currentManifest.generation !== 0)
    throw new ConcurrentPublishError()
}

/**
 * @description 上传本机产生的记录变化，并更新待提交清单。
 * @param backend 当前目标的文件访问面。
 * @param plan 记录合并阶段的结果。
 * @param manifest 本轮待写入的清单。
 * @param report 逐条记录传输进度回调。
 * @param resumeExistingObjects 是否校验并复用中断后留下的记录对象。
 * @param onHistoryItem 已完成记录操作的回调。
 * @returns 上传的记录对象数。
 */
export async function publishRecordChanges(
  backend: SyncFileBackend,
  plan: RecordMergePlan,
  manifest: RemoteManifest,
  report?: (progress: SyncProgressUpdate) => void,
  resumeExistingObjects = false,
  onHistoryItem?: (item: SyncHistoryItem) => void,
): Promise<number> {
  let uploadedRecords = 0
  let completed = 0
  let bytesUp = 0
  for (const [id, desired] of plan.desiredRemote) {
    completed += 1
    if (plan.preserveRemoteIds.has(id))
      continue
    const current = plan.remoteCurrent.get(id) ?? null
    if (recordContentsEqual(current, desired))
      continue
    const identity = desired ?? current ?? plan.identities.get(id)
    if (!identity)
      continue
    if (!desired?.row) {
      manifest.records[id] = {
        table: identity.table,
        primaryKey: identity.primaryKey,
        deleted: true,
      }
      continue
    }
    const payload = JSON.stringify(identityWithRow(desired))
    const hash = remoteRecordHash(desired)
    const bytes = new TextEncoder().encode(payload)
    const key = `records/${hash}.json`
    const uploadBytesBefore = backend.usage().bytesUp
    const exists = resumeExistingObjects && await backend.exists(key)
    const existing = exists
      ? await backend.download(key)
      : null
    if (!existing || hashBytes(existing) !== hashBytes(bytes)) {
      await backend.upload(key, bytes, 'application/json')
    }
    bytesUp += bytes.byteLength
    manifest.records[id] = {
      table: desired.table,
      primaryKey: desired.primaryKey,
      hash,
    }
    uploadedRecords += 1
    onHistoryItem?.({
      kind: 'record',
      action: 'upload',
      label: recordDisplayName(desired),
      bytes: backend.usage().bytesUp - uploadBytesBefore,
    })
    report?.({
      phase: 'transferringRecords',
      currentItem: id,
      completed,
      total: plan.desiredRemote.size,
      bytesUp,
      bytesDown: 0,
    })
  }
  report?.({
    phase: 'transferringRecords',
    currentItem: null,
    completed,
    total: plan.desiredRemote.size,
    bytesUp,
    bytesDown: 0,
  })
  return uploadedRecords
}

/**
 * @description 按附件合并结果传输文件，并构造下一次共同附件基准。
 * @param core 提交时重新核对附件登记的文库上下文。
 * @param backend 当前目标的文件访问面。
 * @param plan 附件合并阶段的输出。
 * @param baseline 上次确认的附件内容基准。
 * @param recordConflicts 记录合并阶段产生的冲突。
 * @param manifest 本轮待写入的远端清单。
 * @param mode 本轮采用的同步方向。
 * @param removeRemoteFileKeys 本机记录删除明确移除的远端附件引用。
 * @param report 逐项附件传输进度回调。
 * @param resumeExistingObjects 是否校验并复用中断后留下的附件对象。
 * @param onHistoryItem 已完成文件操作的回调。
 * @returns 下一次附件基准及本轮文件传输计数。
 * @remarks 同步方向决定本机变化、远端变化或冲突裁决的传输方向；removeRemoteFileKeys 仅包含已明确删除的引用。
 */
export async function transferFileChanges(
  core: Core,
  backend: SyncFileBackend,
  plan: FileSyncPlan,
  baseline: Record<string, FileCheckpoint>,
  recordConflicts: SyncConflict[],
  manifest: RemoteManifest,
  mode: SyncMode,
  removeRemoteFileKeys: Set<string>,
  report?: (progress: SyncProgressUpdate) => void,
  resumeExistingObjects = false,
  onHistoryItem?: (item: SyncHistoryItem) => void,
): Promise<{ nextFiles: Record<string, FileCheckpoint>, uploadedFiles: number, downloadedFiles: number }> {
  const activeFileKeys = new Set(plan.assets.map(asset => asset.key))
  const nextFiles = Object.assign(Object.create(null), baseline) as Record<string, FileCheckpoint>
  for (const key of Object.keys(nextFiles)) {
    if (!activeFileKeys.has(key))
      delete nextFiles[key]
  }
  if (mode === 'bidirectional') {
    for (const key of Object.keys(manifest.files)) {
      if (!activeFileKeys.has(key))
        delete manifest.files[key]
    }
  }
  for (const key of removeRemoteFileKeys) delete manifest.files[key]

  const fileConflictsById = new Map(
    plan.conflicts.map(conflict => [
      fileAssetKeyFromConflict(conflict),
      conflict,
    ]),
  )
  const recordConflictIds = new Set(
    recordConflicts
      .filter(conflict => conflict.table === 'attachments' && conflict.field === '$record')
      .map(conflict => String(conflict.primaryKey[0])),
  )
  let uploadedFiles = 0
  let downloadedFiles = 0
  let completed = 0
  let bytesUp = 0
  let bytesDown = 0
  const existingContentHashes = new Set(
    Object.values(manifest.files).flatMap(reference =>
      reference.chunks?.map(chunk => chunk.hash) ?? [reference.hash],
    ),
  )

  for (const asset of plan.assets) {
    completed += 1
    const choice = plan.choices.get(asset.key)
    const localFile = plan.localFiles.get(asset.key)
    const remoteFile = manifest.files[asset.key]
    const conflict = fileConflictsById.get(asset.key)
    if (asset.parentAttachmentId && recordConflictIds.has(asset.parentAttachmentId)) {
      const baseFile = baseline[asset.key]
      if (baseFile)
        nextFiles[asset.key] = baseFile
      continue
    }
    if (conflict) {
      const baseFile = baseline[asset.key]
      if (baseFile)
        nextFiles[asset.key] = baseFile
      continue
    }
    if (choice?.source === 'keep')
      continue
    if (!choice) {
      if (mode !== 'pull-only')
        delete manifest.files[asset.key]
      delete nextFiles[asset.key]
      continue
    }

    if (choice.source === 'local') {
      if (!localFile?.path || localFile.hash !== choice.hash) {
        throw new Error(`缺少本机附件内容: ${asset.displayName}`)
      }
      const needsChunkUpgrade = choice.size > FILE_CHUNK_BYTES && !remoteFile?.chunks?.length
      if (remoteFile?.hash !== choice.hash || needsChunkUpgrade) {
        const uploadBytesBefore = bytesUp
        const reference = await uploadFile(backend, localFile.path, choice, existingContentHashes, resumeExistingObjects, (chunkBytes) => {
          bytesUp += chunkBytes
          report?.({
            phase: 'transferringFiles',
            currentItem: asset.displayName,
            completed,
            total: plan.assets.length,
            bytesUp,
            bytesDown,
          })
        })
        manifest.files[asset.key] = reference
        for (const chunk of reference.chunks ?? []) existingContentHashes.add(chunk.hash)
        existingContentHashes.add(reference.hash)
        uploadedFiles += 1
        onHistoryItem?.({
          kind: 'file',
          action: 'upload',
          label: asset.displayName,
          bytes: bytesUp - uploadBytesBefore,
        })
      }
      else {
        manifest.files[asset.key] = remoteFile
      }
      const fileInfo = await stat(localFile.path)
      nextFiles[asset.key] = {
        hash: choice.hash,
        size: fileInfo.size,
        mtimeMs: fileInfo.mtimeMs,
      }
      report?.({
        phase: 'transferringFiles',
        currentItem: asset.displayName,
        completed,
        total: plan.assets.length,
        bytesUp,
        bytesDown,
      })
      continue
    }

    if (remoteFile?.hash !== choice.hash) {
      throw new Error(`缺少远端文件内容记录: ${asset.displayName}`)
    }
    let fileReference = remoteFile
    const downloadBytesBefore = bytesDown
    if (localFile?.hash !== choice.hash) {
      if (remoteFile.chunks?.length) {
        await writeChunkedAttachment(asset.path, remoteFile, async (hash) => {
          const bytes = await backend.download(`objects/${hash}`)
          bytesDown += bytes.byteLength
          report?.({
            phase: 'transferringFiles',
            currentItem: asset.displayName,
            completed: completed - 1,
            total: plan.assets.length,
            bytesUp,
            bytesDown,
          })
          return bytes
        }, undefined, { core, asset, expected: localFile?.version ?? null })
      }
      else {
        const bytes = await backend.download(`objects/${choice.hash}`)
        bytesDown += bytes.byteLength
        if (hashBytes(bytes) !== choice.hash)
          throw new Error(`远端文件摘要校验失败: ${asset.displayName}`)
        await writeAttachment(asset.path, bytes, undefined, { core, asset, expected: localFile?.version ?? null })
      }
    }
    if (mode === 'bidirectional' && remoteFile.size > FILE_CHUNK_BYTES && !remoteFile.chunks?.length) {
      const uploadBytesBefore = bytesUp
      fileReference = await uploadFile(backend, asset.path, remoteFile, existingContentHashes, resumeExistingObjects, (chunkBytes) => {
        bytesUp += chunkBytes
        report?.({
          phase: 'transferringFiles',
          currentItem: asset.displayName,
          completed: completed - 1,
          total: plan.assets.length,
          bytesUp,
          bytesDown,
        })
      })
      for (const chunk of fileReference.chunks ?? []) existingContentHashes.add(chunk.hash)
      existingContentHashes.add(fileReference.hash)
      uploadedFiles += 1
      onHistoryItem?.({
        kind: 'file',
        action: 'upload',
        label: asset.displayName,
        bytes: bytesUp - uploadBytesBefore,
      })
    }
    if (localFile?.hash !== choice.hash) {
      downloadedFiles += 1
      onHistoryItem?.({
        kind: 'file',
        action: 'download',
        label: asset.displayName,
        bytes: bytesDown - downloadBytesBefore,
      })
    }
    const fileInfo = await stat(asset.path)
    manifest.files[asset.key] = fileReference
    nextFiles[asset.key] = {
      hash: choice.hash,
      size: fileInfo.size,
      mtimeMs: fileInfo.mtimeMs,
    }
    report?.({
      phase: 'transferringFiles',
      currentItem: asset.displayName,
      completed,
      total: plan.assets.length,
      bytesUp,
      bytesDown,
    })
  }

  report?.({
    phase: 'transferringFiles',
    currentItem: null,
    completed: plan.assets.length,
    total: plan.assets.length,
    bytesUp,
    bytesDown,
  })

  return { nextFiles, uploadedFiles, downloadedFiles }
}

/**
 * @description 写入不可变远端清单并更新当前提交指针。
 * @param backend 当前目标的文件访问面。
 * @param currentManifest 上次读取到的远端清单。
 * @param currentHash 上次清单的内容摘要。
 * @param nextManifest 合并后的远端清单。
 * @param report 分页清单上传进度回调。
 * @param beforeCommit 写指针前保存后续需要恢复的状态，回调失败时保留当前指针。
 * @returns 已提交清单的内容摘要。
 */
export async function publishRemoteManifest(
  backend: SyncFileBackend,
  currentManifest: RemoteManifest,
  currentHash: string,
  nextManifest: RemoteManifest,
  report?: (progress: SyncProgressUpdate) => void,
  beforeCommit?: (manifestHash: string) => void,
): Promise<string> {
  if (manifestsEqual(currentManifest, nextManifest))
    return currentHash

  // 发布前后各检一次:上传清单页前拦住过期基清单(省传输),写指针前再拦一次把竞态窗口压到检测后的毫秒级
  await assertHeadUnchanged(backend, currentManifest)
  nextManifest.generation = currentManifest.generation + 1
  nextManifest.commitId = randomUUID()
  const manifestBytes = await encodePagedManifest(backend, nextManifest, report)
  const manifestHash = hashBytes(manifestBytes)
  const manifestKey = `${MANIFEST_PREFIX}${String(nextManifest.generation).padStart(12, '0')}-${Date.now()}-${nextManifest.commitId}.json`
  await backend.upload(manifestKey, manifestBytes, 'application/json')
  await assertHeadUnchanged(backend, currentManifest)
  const pointer: RemoteManifestPointer = {
    format: MANIFEST_VERSION,
    generation: nextManifest.generation,
    commitId: nextManifest.commitId,
    manifestKey,
  }
  beforeCommit?.(manifestHash)
  await backend.upload(MANIFEST_HEAD_KEY, new TextEncoder().encode(JSON.stringify(pointer)), 'application/json')
  return manifestHash
}

/**
 * @description 上传单对象或固定大小的内容块，并校验本机文件未在传输期间变化。
 * @param backend 当前目标的文件访问面。
 * @param path 本机文件路径。
 * @param expected 预先计算的完整文件摘要与大小。
 * @param existingHashes 当前远端清单已引用的内容摘要。
 * @param resumeExistingObjects 是否校验并复用中断后留下的对象。
 * @param onBytes 成功传输内容后的回调。
 * @returns 可写入远端清单的附件引用。
 */
export async function uploadFile(
  backend: SyncFileBackend,
  path: string,
  expected: { hash: string, size: number },
  existingHashes: Set<string>,
  resumeExistingObjects: boolean,
  onBytes: (bytes: number) => void,
): Promise<RemoteFileRef> {
  if (expected.size <= FILE_CHUNK_BYTES) {
    const bytes = await readFile(path)
    if (bytes.byteLength !== expected.size || hashBytes(bytes) !== expected.hash) {
      throw new Error('本机附件在同步过程中发生变化，请重新同步')
    }
    if (!existingHashes.has(expected.hash)) {
      const key = `objects/${expected.hash}`
      const existing = resumeExistingObjects && await backend.exists(key)
        ? await backend.download(key)
        : null
      if (!existing || existing.byteLength !== bytes.byteLength || hashBytes(existing) !== expected.hash) {
        await backend.upload(key, bytes, 'application/octet-stream')
        onBytes(bytes.byteLength)
      }
    }
    existingHashes.add(expected.hash)
    return { hash: expected.hash, size: expected.size }
  }

  const fileHash = createHash('sha256')
  const chunks: Array<{ hash: string, size: number }> = []
  let size = 0
  for await (const bytes of readFileChunks(path, FILE_CHUNK_BYTES)) {
    const hash = hashBytes(bytes)
    const chunk = { hash, size: bytes.byteLength }
    chunks.push(chunk)
    fileHash.update(bytes)
    size += bytes.byteLength
    if (!existingHashes.has(hash)) {
      const key = `objects/${hash}`
      const existing = resumeExistingObjects && await backend.exists(key)
        ? await backend.download(key)
        : null
      if (!existing || existing.byteLength !== bytes.byteLength || hashBytes(existing) !== hash) {
        await backend.upload(key, bytes, 'application/octet-stream')
        onBytes(bytes.byteLength)
      }
      existingHashes.add(hash)
    }
  }
  if (size !== expected.size || fileHash.digest('hex') !== expected.hash) {
    throw new Error('本机附件在同步过程中发生变化，请重新同步')
  }
  return { hash: expected.hash, size: expected.size, chunks }
}
