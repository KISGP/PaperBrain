import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { errorMessage } from '@main/domains/sync/engine/codec'
import { hasPathRecovery, recoverPathChanges } from '@main/domains/sync/engine/pathRecovery'
import { getTableShapes } from '@main/domains/sync/engine/records'
import { clearConflictResolutionPlan, hasConflictResolutionPlan, readConflictResolutionPlan, readIntentionallyMissingAttachments, writeBaseline, writeConflictResolutionPlan, writeConflicts, writeDurableConflictState, writeIntentionallyMissingAttachments } from '@main/domains/sync/engine/state'
import { type ConflictFileChange, type ConflictResolutionPlan, type TableShape } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { checkDraft, documentOwner, remapDocuments } from '@main/infra/documentFiles'
import { checkedFilePath, publishExclusive } from '@main/infra/files/operations'
import { fileFingerprint, fileVersion } from '@main/infra/files/version'
import { attachmentPath, attachmentsRoot } from '@main/infra/paths'
import log from 'electron-log/main'

const syncLog = log.scope('sync')
const blockedLibraries = new WeakSet<Core>()

/**
 * @description 记录与文库行一同提交的裁决标记。
 * @remarks 必须在应用文库行变更的同一事务中调用。
 */
export function markConflictResolutionCommitted(core: Core, id: string): void {
  core.handle.raw.prepare(`
    INSERT INTO sync_conflict_commit (slot, resolution_id) VALUES (1, ?)
    ON CONFLICT (slot) DO UPDATE SET resolution_id = excluded.resolution_id
  `).run(id)
}

/**
 * @description 判断文库是否在等待补完已提交的裁决。
 */
export function isConflictResolutionBlocked(core: Core): boolean {
  return blockedLibraries.has(core) || hasPathRecovery(core) || readCommitMarker(core) !== undefined
}

/**
 * @description 查找已提交但尚未收尾的文库裁决。
 */
function readCommitMarker(core: Core): string | undefined {
  const row = core.handle.raw.prepare('SELECT resolution_id FROM sync_conflict_commit WHERE slot = 1')
    .get() as { resolution_id: string } | undefined
  return row?.resolution_id
}

/**
 * @description 记录跨存储根移动后仍可解析的附件路径。
 */
export function conflictFilePath(core: Core, absolute: string): string {
  return relative(attachmentsRoot(core.dataDir), absolute).split(sep).join('/')
}

/**
 * @description 折叠文件路径的大小写以比较引用（NTFS 大小写不敏感）。
 */
export function diskPathKey(path: string): string {
  return path.toLowerCase()
}

/**
 * @description 确定同目录下裁决文件及其暂存、备份路径。
 */
export function conflictFilePaths(core: Core, id: string, index: number, file: ConflictFileChange) {
  const target = resolveConflictFilePath(core, file.path)
  const from = file.from && resolveConflictFilePath(core, file.from)
  const draft = join(dirname(target), `.sync-conflict-${id}-${index}`)
  return {
    target,
    from,
    stage: `${draft}.stage`,
    partial: `${draft}.partial`,
    backup: `${draft}.backup`,
  }
}

/**
 * @description 校验裁决记录中的相对路径并解析到附件目录。
 */
function resolveConflictFilePath(core: Core, path: string): string {
  const [itemId = '', ...parts] = path.split('/')
  const target = attachmentPath(core, itemId, parts.join('/'))
  const checked = checkedFilePath(attachmentsRoot(core.dataDir), [itemId, ...parts], false, true)
  if (!itemId || conflictFilePath(core, target) !== path || checked !== target)
    throw new Error('同步裁决文件路径无效')
  return target
}

/**
 * @description 读取裁决文件属性，拒绝目录和软链接。
 */
export function statConflictFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile())
    throw new Error('同步裁决路径未指向常规文件')
  return info
}

/**
 * @description 记录文件身份、大小与修改时间，用于检测裁决期间的外部写入。
 */
export function conflictFileFingerprint(info: ReturnType<typeof statConflictFile>): string | null {
  return info
    ? `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
    : null
}

/**
 * @description 在暂存文件已切换时分块验证正式文件。
 */
function verifyInstalledFile(path: string, expectedHash: string): void {
  const hash = createHash('sha256')
  const file = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024)
    while (true) {
      const size = readSync(file, buffer, 0, buffer.length, null)
      if (!size)
        break
      hash.update(buffer.subarray(0, size))
    }
  }
  finally {
    closeSync(file)
  }
  if (hash.digest('hex') !== expectedHash)
    throw new Error('同步裁决暂存文件缺失，正式文件摘要不符')
}

/**
 * @description 完成可重复执行的文件替换或删除，并更新共同基准。
 */
function applyConflictFile(
  core: Core,
  plan: ConflictResolutionPlan,
  file: ConflictFileChange,
  { target, from, stage, backup }: ReturnType<typeof conflictFilePaths>,
): void {
  const relativeTarget = conflictFilePath(core, target).split('/')
  checkedFilePath(attachmentsRoot(core.dataDir), relativeTarget, true)
  checkDraft(target)
  if (from)
    checkDraft(from)
  const oldFile = statConflictFile(target)
  if (from && file.hash) {
    const source = fileFingerprint(from)
    const installed = fileFingerprint(target)
    if (source && file.sourceBefore && source !== file.sourceBefore)
      throw new Error('同步裁决移动来源已变化，请保留两侧文件')
    if (source && installed && realpathSync.native(from) === realpathSync.native(target)) {
      verifyInstalledFile(from, file.hash)
      renameSync(from, target)
      remapDocuments([
        { from, to: target },
      ])
      return
    }
    if (documentOwner(target) && from !== target)
      throw new Error('同步移动目标仍有编辑会话，请先关闭目标文档')
    if (installed) {
      if (installed !== file.installed && !(source && installed === source) && !(file.sourceBefore && installed === file.sourceBefore)) {
        if (file.sourceBefore || source)
          throw new Error('同步裁决移动目标已被占用，请保留两侧文件')
      }
      verifyInstalledFile(target, file.hash)
    }
    else if (source) {
      verifyInstalledFile(from, file.hash)
      const version = publishExclusive(from, target)
      if (fileVersion(target) !== version || fileFingerprint(from) !== source)
        throw new Error('同步裁决移动期间文件已变化')
      file.installed = fileFingerprint(target)!
      writeDurableConflictState(core.localHandle, () => writeConflictResolutionPlan(core, plan))
    }
    else {
      throw new Error('同步裁决移动的附件缺失')
    }
    if (source && from !== target) {
      if (fileFingerprint(from) !== source)
        throw new Error('同步裁决移动来源已变化，请保留两侧文件')
      unlinkSync(from)
    }
    remapDocuments([
      { from, to: target },
    ])
    return
  }
  const savedFile = statConflictFile(backup)
  if (savedFile && file.targetBefore !== undefined && fileFingerprint(backup) !== file.targetBefore)
    throw new Error('同步裁决备份已变化，请保留恢复文件')
  if (!oldFile && !savedFile && file.before !== null && !file.installed)
    throw new Error('同步裁决原文件已缺失，请保留恢复计划')
  if (file.hash && oldFile && (fileFingerprint(target) === file.installed
    || (statConflictFile(stage) && fileFingerprint(target) === fileFingerprint(stage)))) {
    verifyInstalledFile(target, file.hash)
  }
  else {
    if (oldFile) {
      if (savedFile)
        throw new Error('同步裁决期间正式路径出现了其他文件')
      if (file.targetBefore !== undefined
        ? fileFingerprint(target) !== file.targetBefore
        : conflictFileFingerprint(oldFile) !== file.before) {
        throw new Error('同步裁决提交后目标附件发生改动，请先将新文件移到其他位置')
      }
      renameSync(target, backup)
    }
    if (file.hash) {
      if (!statConflictFile(stage))
        throw new Error('同步裁决暂存文件缺失')
      verifyInstalledFile(stage, file.hash)
      const version = publishExclusive(stage, target)
      if (fileVersion(target) !== version)
        throw new Error('同步裁决发布期间文件已变化')
      file.installed = fileFingerprint(target)!
      writeDurableConflictState(core.localHandle, () => writeConflictResolutionPlan(core, plan))
    }
  }
  if (file.key === null)
    return
  if (file.hash) {
    const info = statConflictFile(target)
    if (!info)
      throw new Error('同步裁决后的正式文件缺失')
    plan.baseline.files[file.key] = { hash: file.hash, size: info.size, mtimeMs: info.mtimeMs }
  }
  else {
    delete plan.baseline.files[file.key]
  }
}

/**
 * @description 根据文库提交标记撤销暂存或补完裁决。
 * @returns 已提交的裁决计划；没有已提交的裁决时返回 null。
 * @remarks 调用方持有同步锁；提交后的文件切换与设备状态落库连续同步执行，避免与主进程请求交错。
 */
export function recoverConflictResolution(core: Core, shapes?: TableShape[]): ConflictResolutionPlan | null {
  try {
    recoverPathChanges(core)
    const marker = readCommitMarker(core)
    if (!hasConflictResolutionPlan(core)) {
      if (marker)
        throw new Error('已提交的文库裁决缺少设备侧恢复记录')
      blockedLibraries.delete(core)
      return null
    }
    const plan = readConflictResolutionPlan(core, shapes ?? getTableShapes(core))
    if (marker && marker !== plan.id)
      throw new Error('文库裁决提交标记与设备侧恢复记录不一致')
    const committed = plan.finished || marker === plan.id
    const paths = plan.files.map((file, index) => conflictFilePaths(core, plan.id, index, file))
    if (committed && !plan.finished) {
      blockedLibraries.add(core)
      if (new Set(paths.map(entry => diskPathKey(entry.target))).size !== paths.length)
        throw new Error('同步裁决恢复记录包含重复的目标文件')
      plan.files.forEach((file, index) => applyConflictFile(core, plan, file, paths[index]))
      writeDurableConflictState(core.localHandle, core.localHandle.raw.transaction(() => {
        writeBaseline(core, plan.targetId, plan.baseline)
        writeConflicts(core, plan.targetId, plan.conflicts)
        const attachmentChanges = plan.files.filter(file => file.attachment)
        if (attachmentChanges.length) {
          const missing = readIntentionallyMissingAttachments(core)
          for (const { key, hash } of attachmentChanges) {
            if (key === null)
              continue
            if (hash)
              missing.delete(key)
            else
              missing.add(key)
          }
          writeIntentionallyMissingAttachments(core, missing)
        }
        writeConflictResolutionPlan(core, { ...plan, finished: true })
      }))
    }
    else if (!committed && paths.some(entry => statConflictFile(entry.backup))) {
      throw new Error('同步裁决提交标记缺失，无法安全清理备份')
    }
    if (marker) {
      writeDurableConflictState(core.handle, () => {
        core.handle.raw.prepare('DELETE FROM sync_conflict_commit WHERE slot = 1 AND resolution_id = ?').run(plan.id)
      })
    }
    blockedLibraries.delete(core)

    try {
      for (const [index, { stage, partial, backup }] of paths.entries()) {
        const file = plan.files[index]
        if (statConflictFile(stage)) {
          if (!file.hash)
            throw new Error('同步裁决暂存文件归属无法确认')
          verifyInstalledFile(stage, file.hash)
          rmSync(stage)
        }
        rmSync(partial, { force: true })
        if (statConflictFile(backup)) {
          const current = statConflictFile(backup)!
          const legacy = `${current.ino}:${current.size}:${current.mtimeMs}`
          if (!committed || (file.targetBefore !== undefined
            ? fileFingerprint(backup) !== file.targetBefore
            : !file.before?.startsWith(`${legacy}:`))) {
            throw new Error('同步裁决备份已变化，请保留恢复文件')
          }
          rmSync(backup)
        }
      }
      clearConflictResolutionPlan(core)
    }
    catch (error) {
      syncLog.warn('同步裁决暂存或备份清理等待重试', error)
    }
    return committed ? plan : null
  }
  catch (error) {
    blockedLibraries.add(core)
    syncLog.error('同步裁决恢复未完成', error)
    throw new Error(`同步裁决尚待恢复：${errorMessage(error)}`, { cause: error })
  }
}
