import { reconcileAttachmentPaths } from '@main/domains/sync/engine/files'
import { markPathChangesCommitted, newPathRecoveryPlan, recoverPathChanges, stagePathChange } from '@main/domains/sync/engine/pathRecovery'
import { applyLocalRecords, readLocalRecords, recordContentsEqual } from '@main/domains/sync/engine/records'
import { type RecordMergePlan, type SyncSnapshot } from '@main/domains/sync/engine/types'
import { type Core } from '@main/infra/core'
import { changeStamp } from '@main/infra/db/client'
import { writeDurably } from '@main/infra/db/durability'

/**
 * @description 提交合并记录，并按持久化计划完成或撤销文件切换。
 * @returns 因记录路径变化而移动的资产标识。
 */
export function applyRecordChanges(core: Core, snapshot: SyncSnapshot, plan: RecordMergePlan): Set<string> {
  recoverPathChanges(core)
  const recovery = newPathRecoveryPlan()
  let moved = new Set<string>()
  try {
    writeDurably(core.handle, () => core.handle.raw.transaction(() => {
      if (changeStamp(core.handle) !== snapshot.localStamp) {
        const current = readLocalRecords(core, snapshot.shapes)
        if (current.length !== plan.localBefore.size
          || current.some(record => !recordContentsEqual(plan.localBefore.get(record.id) ?? null, record))) {
          throw new Error('同步期间本地数据已变更，请稍后重试')
        }
      }
      moved = reconcileAttachmentPaths(core, plan.localBefore, plan.mergedLocal, (kind, from, to) =>
        stagePathChange(core, recovery, kind, from, to))
      applyLocalRecords(core, snapshot.shapes, plan.localBefore, plan.mergedLocal)
      markPathChangesCommitted(core, recovery)
    }).immediate())
  }
  finally {
    recoverPathChanges(core)
  }
  return moved
}
