import { getTableShapes, readLocalRecords } from '@main/domains/sync/engine/records'
import { readRemoteManifest, readRemoteRecords } from '@main/domains/sync/engine/remote'
import { readBaseline } from '@main/domains/sync/engine/state'
import { type SyncProgressUpdate, type SyncSnapshot } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { type SyncMode } from '@shared/sync'

/**
 * @description 读取本地记录、共同基准和远端清单，组成一轮同步输入。
 * @param core 当前文库及设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param backend 当前目标的文件访问面。
 * @param mode 本轮同步采用的方向。
 * @param report 逐条远端记录读取进度回调。
 * @returns 已读取的本地、远端和共同基准快照。
 */
export async function readSyncSnapshot(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  mode: SyncMode,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<SyncSnapshot> {
  const shapes = getTableShapes(core)
  const baseline = readBaseline(core, targetId, shapes)
  const remote = await readRemoteManifest(backend, report)
  const localRecords = readLocalRecords(core, shapes)
  const remoteRecords = await readRemoteRecords(backend, remote.manifest, baseline, shapes, mode, report)
  return {
    shapes,
    baseline,
    remote,
    localRecords,
    remoteRecords,
  }
}
