import { getTableShapes, readLocalRecords } from '@main/domains/sync/engine/records'
import { readRemoteHeadPointer, readRemoteManifest, readRemoteRecords } from '@main/domains/sync/engine/remote'
import { clearRemoteRebuildPlan, completeRemoteRebuild, hasRemoteRebuildPlan, readBaseline, readRemoteRebuildBaseline } from '@main/domains/sync/engine/state'
import { type RemoteManifest, type SyncProgressUpdate, type SyncSnapshot, type TableShape } from '@main/domains/sync/engine/types'
import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { changeStamp } from '@main/infra/db/client'
import { SERVER_SCHEMA_VERSION } from '@main/infra/db/migrations'
import { type SyncMode } from '@shared/sync'

/**
 * @description 远端文库结构版本低于本机：自动同步暂停，等待用户在设置页覆盖升级远端。
 */
export class RemoteSchemaOutdatedError extends Error {
  constructor(
    // 远端清单携带的文库结构版本。
    readonly remoteSchemaVersion: number,
    // 本机文库结构版本。
    readonly localSchemaVersion: number,
  ) {
    super(`远端文库结构版本过旧（远端 v${remoteSchemaVersion}，本机 v${localSchemaVersion}），请在同步设置中执行覆盖升级远端`)
    this.name = 'RemoteSchemaOutdatedError'
  }
}

/**
 * @description 核实远端指针，并补完此前已发布的覆盖升级。
 * @returns 已恢复本机状态时为 true。
 * @remarks 指针与所读清单不符时保留计划，等待下一次成功读取权威指针。
 */
export async function recoverRemoteRebuild(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  manifest: RemoteManifest,
  shapes: TableShape[],
): Promise<boolean> {
  if (!hasRemoteRebuildPlan(core, targetId))
    return false
  const head = await readRemoteHeadPointer(backend)
  if (!head || head.generation !== manifest.generation || head.commitId !== manifest.commitId)
    throw new Error('远端清单指针暂不可确认，覆盖升级恢复将在下次同步时重试')
  const baseline = manifest.schemaVersion === SERVER_SCHEMA_VERSION
    ? readRemoteRebuildBaseline(core, targetId, manifest, shapes)
    : null
  if (baseline) {
    completeRemoteRebuild(core, targetId, baseline)
    return true
  }
  clearRemoteRebuildPlan(core, targetId)
  return false
}

/**
 * @description 在应用同步记录或裁决前校验远端结构版本，并补完本机待恢复状态。
 */
export async function readCompatibleRemote(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  shapes: TableShape[],
  report?: (progress: SyncProgressUpdate) => void,
): Promise<SyncSnapshot['remote']> {
  const remote = await readRemoteManifest(backend, report)
  if (remote.manifest.schemaVersion > SERVER_SCHEMA_VERSION)
    throw new Error('远端数据来自更新版本的 PaperBrain，请升级客户端后再同步')
  await recoverRemoteRebuild(core, targetId, backend, remote.manifest, shapes)
  if (remote.manifest.schemaVersion < SERVER_SCHEMA_VERSION)
    throw new RemoteSchemaOutdatedError(remote.manifest.schemaVersion, SERVER_SCHEMA_VERSION)
  return remote
}

/**
 * @description 读取本地记录、共同基准和远端清单，组成一轮同步输入。
 * @param core 当前文库及设备域数据库上下文。
 * @param targetId 当前同步目标标识。
 * @param backend 当前目标的文件访问面。
 * @param mode 本轮同步采用的方向。
 * @param report 逐条远端记录读取进度回调。
 * @returns 已读取的本地、远端和共同基准快照。
 * @throws Error 远端文库结构版本高于本机时抛出提示升级的错误。
 * @throws RemoteSchemaOutdatedError 远端文库结构版本低于本机时抛出，等待覆盖升级远端。
 */
export async function readSyncSnapshot(
  core: Core,
  targetId: string,
  backend: SyncFileBackend,
  mode: SyncMode,
  report?: (progress: SyncProgressUpdate) => void,
): Promise<SyncSnapshot> {
  const shapes = getTableShapes(core)
  const remote = await readCompatibleRemote(core, targetId, backend, shapes, report)
  const baseline = readBaseline(core, targetId, shapes)
  const localStamp = changeStamp(core.handle)
  const localRecords = readLocalRecords(core, shapes, baseline?.records)
  const remoteRecords = await readRemoteRecords(backend, remote.manifest, baseline, shapes, mode, report)
  return {
    localStamp,
    shapes,
    baseline,
    remote,
    localRecords,
    remoteRecords,
  }
}
