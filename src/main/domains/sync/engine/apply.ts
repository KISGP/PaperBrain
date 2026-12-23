import { lstatSync, renameSync, unlinkSync } from 'node:fs'
import { type AttachmentPathChange, reconcileAttachmentPaths } from '@main/domains/sync/engine/files'
import { applyLocalRecords, readLocalRecords, recordContentsEqual } from '@main/domains/sync/engine/records'
import { type RecordMergePlan, type SyncSnapshot } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { changeStamp } from '@main/infra/db/client'
import { remapDocuments } from '@main/infra/documentFiles'
import { fileVersion } from '@main/infra/fileVersion'
import log from 'electron-log/main'

const syncLog = log.scope('sync')

/**
 * @description 将记录合并结果应用到本地数据库，并对齐附件路径。
 * @param core 当前文库数据库上下文。
 * @param snapshot 本轮快照及已校验的表结构。
 * @param plan 记录合并阶段的输出。
 * @returns 因记录路径变化而移动的文件标识。
 * @remarks 同步事务内复查快照并更新记录；提交失败时恢复已移动文件。
 */
export function applyRecordChanges(
  core: Core,
  snapshot: SyncSnapshot,
  plan: RecordMergePlan,
): Set<string> {
  const changes = new Map<string, AttachmentPathChange>()
  try {
    core.handle.raw.transaction(() => {
      if (changeStamp(core.handle) !== snapshot.localStamp) {
        const currentRecords = readLocalRecords(core, snapshot.shapes)
        if (
          currentRecords.length !== plan.localBefore.size
          || currentRecords.some(record => !recordContentsEqual(plan.localBefore.get(record.id) ?? null, record))
        ) {
          throw new Error('同步期间本地数据已变更，请稍后重试')
        }
      }
      reconcileAttachmentPaths(core, plan.localBefore, plan.mergedLocal, changes)
      applyLocalRecords(core, snapshot.shapes, plan.localBefore, plan.mergedLocal)
    }).immediate()
  }
  catch (error) {
    for (const [key, change] of [...changes].reverse()) {
      if (!change.moved)
        continue
      try {
        if (lstatSync(change.from, { throwIfNoEntry: false }) || fileVersion(change.to) !== change.version)
          throw new Error('同步回滚目标已变化，保留两侧内容')
        renameSync(change.to, change.from)
      }
      catch (rollbackError) {
        syncLog.error(`同步附件路径回滚失败: asset=${key}`, rollbackError)
      }
    }
    throw error
  }

  const moved = new Set<string>()
  for (const [key, change] of changes) {
    if (change.moved) {
      moved.add(key)
      continue
    }
    try {
      if (lstatSync(change.from).isFile() && fileVersion(change.from) === change.version)
        unlinkSync(change.from)
    }
    catch (error) {
      syncLog.warn(`同步附件旧路径清理失败: asset=${key}`, error)
    }
  }
  remapDocuments([
    ...changes.values(),
  ].filter(change => change.moved))
  return moved
}
