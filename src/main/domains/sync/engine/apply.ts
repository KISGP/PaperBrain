import type { Core } from '../../../infra/core'
import type { RecordMergePlan, SyncSnapshot } from './types'
import { reconcileAttachmentPaths } from './files'
import { applyLocalRecords } from './records'

/**
 * @description 将记录合并结果应用到本地数据库，并对齐附件路径。
 * @param core 当前文库数据库上下文。
 * @param snapshot 本轮快照及已校验的表结构。
 * @param plan 记录合并阶段的输出。
 * @returns 因记录路径变化而移动的文件标识。
 */
export async function applyRecordChanges(
  core: Core,
  snapshot: SyncSnapshot,
  plan: RecordMergePlan,
): Promise<Set<string>> {
  const pathChanges = await reconcileAttachmentPaths(
    core,
    plan.localBefore,
    plan.mergedLocal,
  )
  applyLocalRecords(core, snapshot.shapes, plan.localBefore, plan.mergedLocal)
  return pathChanges
}
