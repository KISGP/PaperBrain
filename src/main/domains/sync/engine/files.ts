import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { open as openFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkedPath, commitStagedAttachment, getAttachment, getAttachmentByItem, mutationActive, publishExclusive } from '@main/domains/attachments'
import { hashBytes, hashText, stableStringify } from '@main/domains/sync/engine/codec'
import { recordId } from '@main/domains/sync/engine/records'
import { type FileAsset, type FileCheckpoint, type FileChoice, type FileSyncPlan, type LocalFileState, type RemoteFileRef, type SyncProgressUpdate, type SyncRecord } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { checkDraft } from '@main/infra/documentFiles'
import { attachmentHash, hashFile } from '@main/infra/fileHash'
import { fileVersion } from '@main/infra/fileVersion'
import { classifyThreeWay } from '@main/infra/merge/merge'
import { attachmentPath, figureAssetRelPath, figureThumbName } from '@main/infra/paths'
import { isRecord } from '@main/infra/records'
import { type SyncConflict, type SyncConflictValue, type SyncMode } from '@shared/sync'
import { createReadStream, mkdir, rm, stat } from 'fs-extra'

/**
 * @description 合并文件资产内容版本，保留本地选择并输出内容冲突。
 * @param assets 本轮仍有文库引用的文件资产。
 * @param base 共同基准附件内容。
 * @param local 当前本地附件内容。
 * @param remote 当前远端附件内容。
 * @param mode 本轮同步采用的方向。
 * @param forceLocalFiles 用户明确选择保留本机版本的附件标识。
 * @returns 每个文件资产最终选中的内容哈希与冲突。
 */
function mergeFiles(
  assets: FileAsset[],
  base: Record<string, FileCheckpoint>,
  local: Map<string, LocalFileState>,
  remote: Record<string, RemoteFileRef>,
  mode: SyncMode,
  forceLocalFiles: Set<string>,
): { hashes: Map<string, FileChoice | null>, conflicts: SyncConflict[] } {
  const hashes = new Map<string, FileChoice | null>()
  const conflicts: SyncConflict[] = []
  for (const asset of assets) {
    const baseHash = base[asset.key]?.hash ?? null
    const localFile = local.get(asset.key)
    const localHash = localFile?.hash ?? null
    const remoteFile = remote[asset.key]
    const remoteHash = remoteFile?.hash ?? null
    if (forceLocalFiles.has(asset.key)) {
      if (!localFile)
        throw new Error(`本机附件内容已不存在，无法保留本机版本: ${asset.displayName}`)
      hashes.set(asset.key, { hash: localFile.hash, size: localFile.size, source: 'local' })
      continue
    }
    if (!localFile) {
      // 本机缺失不是“未变化”：只推送保持远端不动，其余方向从远端回填；两侧都缺才移除引用
      if (mode === 'push-only') {
        hashes.set(asset.key, { source: 'keep' })
      }
      else if (remoteFile) {
        hashes.set(asset.key, { hash: remoteFile.hash, size: remoteFile.size, source: 'remote' })
      }
      else {
        hashes.set(asset.key, null)
      }
      continue
    }
    if (mode === 'push-only') {
      hashes.set(
        asset.key,
        localHash !== baseHash && localFile
          ? { hash: localFile.hash, size: localFile.size, source: 'local' }
          : { source: 'keep' },
      )
      continue
    }
    if (mode === 'pull-only') {
      hashes.set(
        asset.key,
        remoteHash !== baseHash && remoteFile
          ? { hash: remoteFile.hash, size: remoteFile.size, source: 'remote' }
          : { source: 'keep' },
      )
      continue
    }
    const decision = classifyThreeWay(baseHash, localHash, remoteHash)
    if (decision.kind === 'conflict') {
      conflicts.push(makeFileConflict(asset, baseHash, localHash, remoteHash, remoteFile ?? undefined))
      hashes.set(asset.key, { source: 'keep' })
      continue
    }
    const chosen = decision.value
    hashes.set(
      asset.key,
      chosen
        ? {
            hash: chosen,
            size: chosen === localHash
              ? localFile?.size ?? 0
              : remoteFile?.size ?? 0,
            source: decision.kind === 'local'
              ? 'local'
              : decision.kind === 'remote'
                ? 'remote'
                : 'local',
          }
        : null,
    )
  }
  return { hashes, conflicts }
}

/**
 * @description 检查本地附件内容并生成附件合并结果。
 * @param core 当前文库数据库上下文。
 * @param records 本轮合并后的文库记录。
 * @param baseline 上次确认的附件内容基准。
 * @param pathChanges 因记录路径变化而移动的文件标识。
 * @param remoteFiles 远端清单中的附件引用。
 * @param mode 本轮同步采用的方向。
 * @param forceLocalFiles 用户明确选择推送本机版本的附件标识。
 * @param report 逐项文件检查进度回调。
 * @returns 可供传输阶段执行的附件选择及冲突。
 */
export async function prepareFileSync(
  core: Core,
  records: Map<string, SyncRecord>,
  baseline: Record<string, FileCheckpoint>,
  pathChanges: Set<string>,
  remoteFiles: Record<string, RemoteFileRef>,
  mode: SyncMode,
  forceLocalFiles: string[],
  report?: (progress: SyncProgressUpdate) => void,
): Promise<FileSyncPlan> {
  const assets = getFileAssets(core, records)
  const forceLocalSet = new Set(forceLocalFiles)
  const filesToRehash = new Set([
    ...pathChanges,
    ...forceLocalSet,
  ])
  const localFiles = await inspectLocalFiles(assets, baseline, filesToRehash, report, core)
  const merged = mergeFiles(assets, baseline, localFiles, remoteFiles, mode, forceLocalSet)
  return {
    assets,
    localFiles,
    choices: merged.hashes,
    conflicts: merged.conflicts,
  }
}

/**
 * @description 获取合并后仍存在的附件记录和安全本地路径。
 * @param records 合并后的记录集合。
 * @returns 附件标识、相对名及本地绝对路径。
 */
function getAttachmentRows(records: Map<string, SyncRecord>): Array<{
  id: string
  itemId: string
  fileName: string
}> {
  const rows: Array<{ id: string, itemId: string, fileName: string }> = []
  for (const record of records.values()) {
    if (record.table !== 'attachments' || !record.row)
      continue
    const id = record.row.id
    const itemId = record.row.item_id
    const fileName = record.row.file_name
    if (typeof id !== 'string' || typeof itemId !== 'string' || typeof fileName !== 'string') {
      throw new TypeError('附件记录缺少必要字段')
    }
    rows.push({ id, itemId, fileName })
  }
  return rows
}

/**
 * @description 收集登记附件及图表提取原图、缩略图的文件引用。
 * @param core 当前文库数据库上下文。
 * @param records 本轮合并后的文库记录。
 * @returns 按稳定键索引的文件资产。
 */
export function getFileAssets(core: Core, records: Map<string, SyncRecord>): FileAsset[] {
  const assets: FileAsset[] = []
  for (const attachment of getAttachmentRows(records)) {
    assets.push({
      key: attachment.id,
      recordId: recordId('attachments', [attachment.id]),
      table: 'attachments',
      primaryKey: [attachment.id],
      displayName: attachment.fileName,
      path: attachmentPath(core, attachment.itemId, attachment.fileName),
      parentAttachmentId: attachment.id,
      itemId: attachment.itemId,
    })
  }
  for (const record of records.values()) {
    if (record.table !== 'figures' || !record.row)
      continue
    const row = record.row
    const figureId = row.id
    const paperId = row.paper_id
    const attachmentId = row.attachment_id
    if (row.kind !== 'figure' && row.kind !== 'table') {
      throw new Error('图表提取记录类型无效')
    }
    const kind = row.kind
    const fileName = row.file
    if (
      typeof figureId !== 'string'
      || typeof paperId !== 'string'
      || typeof attachmentId !== 'string'
      || typeof fileName !== 'string'
    ) {
      throw new TypeError('图表提取记录缺少文件定位字段')
    }
    for (const variant of ['image', 'thumbnail'] as const) {
      const name = variant === 'thumbnail'
        ? figureThumbName(fileName)
        : fileName
      const key = figureAssetKey(record.id, variant)
      assets.push({
        key,
        recordId: record.id,
        table: 'figure_assets',
        primaryKey: [figureId, variant],
        displayName: `${fileName}${variant === 'thumbnail'
          ? '（缩略图）'
          : ''}`,
        path: attachmentPath(core, paperId, figureAssetRelPath(kind, attachmentId, name)),
        parentAttachmentId: attachmentId,
        itemId: paperId,
      })
    }
  }
  return assets
}

/**
 * @description 删除远端裁决造成失去文库引用的本地文件。
 * @param core 当前文库数据库上下文。
 * @param before 同步前的记录集合。
 * @param after 应用级联删除后的记录集合。
 */
export function removeUnreferencedLocalAssets(
  core: Core,
  before: Map<string, SyncRecord>,
  after: SyncRecord[],
): void {
  const afterMap = new Map(after.map(record => [record.id, record]))
  const assets = getFileAssets(core, afterMap)
  const retained = new Set(assets.map(asset => asset.key))
  const occupied = new Set(assets.map(asset => asset.path.toLowerCase()))
  const removed = getFileAssets(core, before).filter(asset => !retained.has(asset.key) && !occupied.has(asset.path.toLowerCase()))
  for (const asset of removed) {
    checkDraft(asset.path)
    if (mutationActive(core, asset.itemId) || (asset.table === 'attachments' && getAttachmentByItem(core.handle, asset.itemId, asset.displayName)))
      throw new Error('同步清理目标已变化，请重新同步')
  }
  for (const asset of removed) {
    const current = lstatSync(asset.path, { throwIfNoEntry: false })
    if (current?.isFile())
      unlinkSync(asset.path)
  }
}

/**
 * @description 读取文件资产本地路径并在内容未变化时复用共同基准哈希。
 * @param assets 本轮仍有文库引用的文件资产。
 * @param baseline 上次确认的文件属性。
 * @param pathChanges 因远端重命名而移动的文件标识。
 * @param report 逐项文件检查进度回调。
 * @param core 允许读取本机版本缓存的常规同步上下文。
 * @returns 本机现有文件内容状态。
 */
export async function inspectLocalFiles(
  assets: FileAsset[],
  baseline: Record<string, FileCheckpoint>,
  pathChanges: Set<string>,
  report?: (progress: SyncProgressUpdate) => void,
  core?: Core,
): Promise<Map<string, LocalFileState>> {
  const result = new Map<string, LocalFileState>()
  let completed = 0
  for (const asset of assets) {
    report?.({
      phase: 'preparingFiles',
      currentItem: asset.displayName,
      completed,
      total: assets.length,
      bytesUp: 0,
      bytesDown: 0,
    })
    try {
      const version = fileVersion(asset.path)
      const info = await stat(asset.path)
      const old = baseline[asset.key]
      const unchanged
        = !pathChanges.has(asset.key)
          && old?.size === info.size
          && old.mtimeMs === info.mtimeMs
      result.set(asset.key, {
        version,
        hash: core && asset.table === 'attachments'
          ? await attachmentHash(core, asset.key, asset.path, pathChanges.has(asset.key))
          : unchanged
            ? old.hash
            : await hashFile(asset.path),
        size: info.size,
        mtimeMs: info.mtimeMs,
        path: asset.path,
      })
      if (fileVersion(asset.path) !== version)
        throw new Error(`同步检查期间文件已变化：${asset.displayName}`)
      completed += 1
      report?.({
        phase: 'preparingFiles',
        currentItem: asset.displayName,
        completed,
        total: assets.length,
        bytesUp: 0,
        bytesDown: 0,
      })
    }
    catch (error) {
      if (isMissingFile(error)) {
        result.set(asset.key, null)
        completed += 1
        report?.({
          phase: 'preparingFiles',
          currentItem: asset.displayName,
          completed,
          total: assets.length,
          bytesUp: 0,
          bytesDown: 0,
        })
        continue
      }
      throw error
    }
  }
  return result
}

/**
 * @description 记录可回滚的文件移动或提交后可清理的旧路径。
 */
export interface AttachmentPathChange {
  from: string
  to: string
  moved: boolean
  version: string
}

/**
 * @description 同步移动路径变化的文件，并记录待清理的旧路径。
 * @param core 当前文库数据库上下文。
 * @param before 同步前本机记录。
 * @param merged 同步后的目标记录。
 * @param changes 按资产标识记录已移动文件及待清理路径，供调用方回滚或清理。
 */
export function reconcileAttachmentPaths(
  core: Core,
  before: Map<string, SyncRecord>,
  merged: Map<string, SyncRecord>,
  changes: Map<string, AttachmentPathChange>,
): void {
  const oldAssets = new Map(getFileAssets(core, before).map(asset => [asset.key, asset]))
  const newAssets = getFileAssets(core, merged)
  const retainedPaths = new Set(newAssets.map(asset => asset.path))
  const retainedKeys = new Set(newAssets.map(asset => asset.key))
  for (const previous of oldAssets.values()) {
    if (mutationActive(core, previous.itemId))
      throw new Error('附件正在处理中，请稍后同步')
    if (!retainedKeys.has(previous.key))
      checkDraft(previous.path)
  }
  for (const next of newAssets) {
    const previous = oldAssets.get(next.key)
    if (!previous || previous.path === next.path)
      continue
    checkDraft(previous.path)
    checkDraft(next.path)
    try {
      if (!statSync(previous.path, { throwIfNoEntry: false }))
        continue
      if (statSync(next.path, { throwIfNoEntry: false })) {
        if (!retainedPaths.has(previous.path) && realpathSync.native(previous.path) !== realpathSync.native(next.path)) {
          changes.set(next.key, {
            from: previous.path,
            to: next.path,
            moved: false,
            version: fileVersion(previous.path),
          })
        }
        continue
      }
      mkdirSync(dirname(next.path), { recursive: true })
      renameSync(previous.path, next.path)
      changes.set(next.key, {
        from: previous.path,
        to: next.path,
        moved: true,
        version: fileVersion(next.path),
      })
    }
    catch (error) {
      if (!isMissingFile(error))
        throw error
    }
  }
}

/**
 * @description 将文件内容冲突转换为设置页使用的数据结构。
 * @param asset 文件资产身份及本机路径。
 * @param base 共同基准哈希。
 * @param local 本地哈希。
 * @param remote 远端哈希。
 * @returns 可持久化文件冲突。
 */
export function makeFileConflict(
  asset: FileAsset,
  base: string | null,
  local: string | null,
  remote: string | null,
  remoteReference?: RemoteFileRef,
): SyncConflict {
  const values = {
    base: fileConflictValue(base),
    local: fileConflictValue(local),
    remote: fileConflictValue(remote, remoteReference),
  }
  const id = hashText(stableStringify({ key: asset.key, field: '$content', ...values }))
  return {
    id,
    table: asset.table,
    recordId: asset.recordId,
    displayName: asset.displayName,
    primaryKey: asset.primaryKey,
    field: '$content',
    ...values,
  }
}

/**
 * @description 构造图表文件资产的稳定键。
 * @param figureRecordId 图表记录标识。
 * @param variant 原图或缩略图。
 * @returns 可用于远端清单和本地基准的键。
 */
function figureAssetKey(figureRecordId: string, variant: 'image' | 'thumbnail'): string {
  return `figure:${figureRecordId}:${variant}`
}

/**
 * @description 从待处理文件冲突还原对应资产键。
 * @param conflict 待处理的文件冲突。
 * @returns 远端文件引用键。
 */
export function fileAssetKeyFromConflict(conflict: SyncConflict): string {
  if (conflict.table === 'attachments' && typeof conflict.primaryKey[0] === 'string') {
    return conflict.primaryKey[0]
  }
  if (
    conflict.table === 'figure_assets'
    && typeof conflict.primaryKey[0] === 'string'
    && (conflict.primaryKey[1] === 'image' || conflict.primaryKey[1] === 'thumbnail')
  ) {
    return figureAssetKey(recordId('figures', [conflict.primaryKey[0]]), conflict.primaryKey[1])
  }
  throw new Error('同步文件冲突标识无效')
}

/**
 * @description 将文件哈希转换为冲突值。
 * @param hash 文件哈希；null 表示该侧没有内容。
 * @returns 带内容存在状态的值。
 */
function fileConflictValue(hash: string | null, reference?: RemoteFileRef): SyncConflictValue {
  return hash === null
    ? { exists: false }
    : { exists: true, value: reference ?? hash }
}

interface DownloadGuard {
  core: Core
  asset: FileAsset
  expected: string | null
}

/**
 * @description 下载期间用户可能在原路径新建文件，提交前重新检查草稿和磁盘版本。
 */
function publishDownload(draft: string, path: string, guard?: DownloadGuard): void {
  checkDraft(path)
  if (guard) {
    const { core, asset, expected } = guard
    const row = asset.parentAttachmentId && getAttachment(core.handle, asset.parentAttachmentId)
    if (!row || row.item_id !== asset.itemId || mutationActive(core, asset.itemId)
      || (asset.table === 'attachments' && (row.file_name !== asset.displayName || checkedPath(core, row.item_id, row.file_name) !== path))) {
      throw new Error('同步目标归属已变化，请重新同步')
    }
    if (asset.table === 'attachments') {
      commitStagedAttachment(core, asset.itemId, asset.displayName, row.id, expected, draft)
      return
    }
    const current = lstatSync(path, { throwIfNoEntry: false })
    if (current
      ? !current.isFile() || fileVersion(path) !== expected
      : expected !== null) {
      throw new Error('下载期间本地附件已变化，请重新同步')
    }
    if (!current) {
      publishExclusive(draft, path)
      unlinkSync(draft)
      return
    }
  }
  renameSync(draft, path)
}

/**
 * @description 写入远端附件到安全路径并创建父目录。
 * @param path 已经由 attachmentPath 校验的本地路径。
 * @param bytes 远端附件字节。
 * @param temporaryPath 裁决计划用于恢复清理的临时路径。
 * @param guard 下载目标身份和预期版本，独立冲突暂存区不传。
 */
export async function writeAttachment(path: string, bytes: Uint8Array, temporaryPath?: string, guard?: DownloadGuard): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const draft = temporaryPath ?? join(dirname(path), `.sync-${randomUUID()}.tmp`)
  try {
    await writeFile(draft, bytes, { flag: 'wx', flush: temporaryPath !== undefined })
    publishDownload(draft, path, guard)
  }
  catch (error) {
    await rm(draft, { force: true })
    throw error
  }
}

/**
 * @description 以固定上限逐块读取本地文件。
 * @param path 本机文件路径。
 * @param chunkSize 单块最大字节数。
 * @returns 文件内容块。
 */
export async function* readFileChunks(path: string, chunkSize: number): AsyncGenerator<Uint8Array> {
  let pending = Buffer.alloc(0)
  for await (const value of createReadStream(path, { highWaterMark: chunkSize })) {
    const incoming = Buffer.from(value as Buffer)
    if (pending.length === 0 && incoming.length === chunkSize) {
      yield incoming
      continue
    }
    pending = pending.length
      ? Buffer.concat([pending, incoming])
      : incoming
    while (pending.length >= chunkSize) {
      yield pending.subarray(0, chunkSize)
      pending = pending.subarray(chunkSize)
    }
  }
  if (pending.length)
    yield pending
}

/**
 * @description 校验附件的每个内容块并流式写入后原子替换目标文件。
 * @param path 已经由 attachmentPath 校验的本地路径。
 * @param reference 远端整体摘要、大小与块列表。
 * @param download 按内容哈希读取远端块。
 * @param temporaryPath 裁决计划用于恢复清理的临时路径。
 * @param guard 下载目标身份和预期版本，独立冲突暂存区不传。
 */
export async function writeChunkedAttachment(
  path: string,
  reference: RemoteFileRef,
  download: (hash: string) => Promise<Uint8Array>,
  temporaryPath = join(dirname(path), `.sync-${randomUUID()}.tmp`),
  guard?: DownloadGuard,
): Promise<void> {
  if (!reference.chunks?.length)
    throw new Error('远端附件缺少分块清单')
  await mkdir(dirname(path), { recursive: true })
  const handle = await openFile(temporaryPath, 'wx')
  const contentHash = createHash('sha256')
  let totalSize = 0
  try {
    for (const chunk of reference.chunks) {
      const bytes = await download(chunk.hash)
      if (bytes.byteLength !== chunk.size || hashBytes(bytes) !== chunk.hash) {
        throw new Error('远端附件分块摘要校验失败')
      }
      await handle.writeFile(bytes)
      contentHash.update(bytes)
      totalSize += bytes.byteLength
    }
    if (totalSize !== reference.size || contentHash.digest('hex') !== reference.hash) {
      throw new Error('远端附件摘要校验失败')
    }
    await handle.sync()
    await handle.close()
    publishDownload(temporaryPath, path, guard)
  }
  catch (error) {
    await handle.close().catch(() => undefined)
    await rm(temporaryPath, { force: true })
    throw error
  }
}

/**
 * @description 判断文件操作错误是否表示路径不存在。
 * @param error 捕获的错误。
 * @returns 文件或目录不存在时为 true。
 */
function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

/**
 * @description 根据冲突值读取附件哈希。
 * @param value 冲突一侧的内容。
 * @returns 合法哈希；无内容时返回 null。
 */
export function readHashValue(value: SyncConflictValue): string | null {
  if (!value.exists)
    return null
  const hash = typeof value.value === 'string'
    ? value.value
    : isRecord(value.value) && typeof value.value.hash === 'string'
      ? value.value.hash
      : null
  if (!hash || !/^[a-f0-9]{64}$/u.test(hash)) {
    throw new Error('附件冲突包含无效内容摘要')
  }
  return hash
}

/**
 * @description 从冲突值中读取附件对象引用。
 * @param value 远端或本机冲突内容。
 * @returns 分块引用；旧冲突仅含哈希时返回 null。
 */
export function readRemoteFileReference(value: SyncConflictValue): RemoteFileRef | null {
  if (!value.exists || !isRecord(value.value) || !isRemoteFileReference(value.value))
    return null
  return value.value
}

/**
 * @description 校验冲突值中的远端附件引用。
 * @param value 未信任的附件引用对象。
 * @returns 附件引用格式有效时为 true。
 */
/**
 * @description 校验值是否为合法远端文件引用(哈希、大小与可选分块表自洽)。
 * @param value 待校验值。
 * @returns 合法文件引用时为 true。
 */
export function isRemoteFileReference(value: unknown): value is RemoteFileRef {
  if (!isRecord(value))
    return false
  if (typeof value.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.hash)
    || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0) {
    return false
  }
  if (value.chunks === undefined)
    return true
  if (!Array.isArray(value.chunks) || value.chunks.length === 0)
    return false
  let chunkTotal = 0
  for (const chunk of value.chunks) {
    if (!isRecord(chunk) || typeof chunk.hash !== 'string' || !/^[a-f0-9]{64}$/u.test(chunk.hash)
      || typeof chunk.size !== 'number' || !Number.isSafeInteger(chunk.size) || chunk.size <= 0) {
      return false
    }
    chunkTotal += chunk.size
    if (!Number.isSafeInteger(chunkTotal))
      return false
  }
  return chunkTotal === value.size
}
