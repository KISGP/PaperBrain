/**
 * @description 比较本地、远端和共同基线，生成同步计划并执行已确认的文件操作。
 * @remarks 待执行计划持有远端快照，执行或丢弃计划时释放。上传后回读验证成功才推进对应文件的基线。
 */

import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { type OverleafClient } from '@aloth/olcli'
import {
  captureAttachmentTarget,
  commitAttachmentDraft,
  ensureAttachmentParent,
  getAttachmentByItem,
  listAttachmentRows,
  mutationActive,
  reconcileAttachments,
  removeAttachmentContent,
} from '@main/domains/attachments'
import { createOverleafClient } from '@main/domains/latex/overleafAuth'
import { hashContent, isSafeRemotePart, normalizedTextHash } from '@main/domains/latex/overleafFiles'
import { saveOverleafVersion } from '@main/domains/latex/overleafHistory'
import { mergeSources } from '@main/domains/latex/overleafMerge'
import { OverleafRecovery } from '@main/domains/latex/overleafRecovery'
import { forEachConcurrent } from '@main/infra/concurrent'
import { type Core } from '@main/infra/core'
import { newId, nowTs } from '@main/infra/db/client'
import { latexOverleafRuns, latexOverleafSyncFiles } from '@main/infra/db/drizzle'
import { checkDraft } from '@main/infra/documentFiles'
import { fileVersion } from '@main/infra/files/version'
import {
  OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES,
  type OverleafConflictVersion,
  type OverleafExecuteDecision,
  type OverleafPlanFilePreview,
  type OverleafSyncConflictKind,
  type OverleafSyncExecuteResult,
  type OverleafSyncFileRecord,
  type OverleafSyncPause,
  type OverleafSyncPlan,
  type OverleafSyncProgress,
} from '@shared/overleaf'
import { and, eq } from 'drizzle-orm'
import log from 'electron-log/main'
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs-extra'
import { checkOverleafPresence, downloadOverleafDocument, readRemoteTree, removeImportDirectory, snapshotRemoteProject } from './overleafRemote'
import { baselineHash, parseBaseline, readBinding, recordSyncFailure, saveBindingBaseline } from './overleafSyncStore'
import { workspaceDirectory } from './workspacePaths'

const syncLog = log.scope('latex-overleaf')

/** 同步进行中的工作区（`paperId::workspaceRoot`），plan 与 execute 共用互斥。 */
const runningScopes = new Set<string>()

/**
 * @description 主进程内存中的待执行计划。
 */
interface ActivePlan {
  // 执行阶段沿用计划来源，避免手动同步触发在线检查。
  automatic: boolean
  paperId: string
  workspaceRoot: string
  projectId: string
  /** 远端 zip 解包目录，执行下载时取内容。 */
  remoteDir: string
  uploads: string[]
  downloads: string[]
  deleteRemote: string[]
  deleteLocal: string[]
  conflicts: OverleafSyncPlan['conflicts']
  /** 双侧一致但基线滞后的路径及其哈希，执行成功后并入基线。 */
  converged: Record<string, string>
  /** 计划期远端内容哈希（下载与冲突选 remote 时写基线用）。 */
  remoteFiles: Record<string, string>
  // 远端文本的换行等价摘要，供单文件下载复查使用。
  remoteText: Map<string, string>
  /** 生成计划时的本地文件哈希，用于比较和确认。 */
  localFiles: Record<string, string>
  attachmentIds: Map<string, string>
  /** 计划前的基线，执行按成功动作增量合并。 */
  baseline: Record<string, string>
  texts: Map<string, string>
  merges: Map<string, Buffer>
  proposals: Map<string, Buffer>
  recovery: OverleafRecovery
  settled: string[]
  skipped: Array<{ path: string, reason: 'dirty' }>
  /** 双侧都已不存在、只剩基线哈希的路径，写回基线时清除。 */
  vanished: string[]
}

/** 待执行计划句柄表；只保留最近数份，防长期滞留。 */
const activePlans = new Map<string, ActivePlan>()
// 多个本地工作区可能绑定同一项目，远端写入按项目互斥。
const writingProjects = new Set<string>()
const MAX_ACTIVE_PLANS = 4

/**
 * @description 清理历次同步遗留的远端快照临时目录；在册待执行计划的快照豁免，其余一小时前创建的尽力删除。
 */
function sweepStaleSnapshotDirs(): void {
  const inUse = new Set([
    ...activePlans.values(),
  ].map(plan => basename(plan.remoteDir)))
  try {
    const cutoff = Date.now() - 60 * 60 * 1000
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith('paperbrain-overleaf-') || inUse.has(name))
        continue
      const dir = join(tmpdir(), name)
      try {
        if (statSync(dir).mtimeMs < cutoff)
          rmSync(dir, { recursive: true, force: true })
      }
      catch (error) {
        syncLog.warn(`清理同步临时目录失败 ${name}: ${error instanceof Error
          ? error.message
          : String(error)}`)
      }
    }
  }
  catch (error) {
    syncLog.warn(`清理同步临时目录失败: ${error instanceof Error
      ? error.message
      : String(error)}`)
  }
}

/**
 * @description 主进程 → 渲染层的同步进度发射器签名。
 */
export type OverleafProgressEmitter = (phase: OverleafSyncProgress['phase'], extra?: Omit<OverleafSyncProgress, 'paperId' | 'workspaceRoot' | 'phase'>) => void

/**
 * @description 计算一次双向同步的执行计划（不执行任何写入）。
 * @param core 存储上下文。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param dirtyPaths 编辑器有未保存缓冲的工作区相对路径，命中文件整条跳过。
 * @param automatic 自动轮只有待确认项目时，立即释放快照。
 * @param emitProgress 进度事件发射器。
 * @returns 计划 JSON；无动作计划返回前已就地刷新基线并标记 upToDate。
 * @remarks 计划结果存主进程内存（限最近数份），执行时凭 planId 取回；只有 converged 变化时
 *  就地刷新基线并标记 upToDate。
 */
export async function planOverleafSync(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  dirtyPaths: string[],
  automatic: boolean,
  emitProgress: OverleafProgressEmitter,
): Promise<OverleafSyncPlan | OverleafSyncPause> {
  const scope = `${paperId}::${workspaceRoot}`
  if (runningScopes.has(scope))
    throw new Error('该工作区正在同步中')
  const binding = readBinding(core.localHandle, paperId, workspaceRoot)
  if (!binding)
    throw new Error('尚未绑定 Overleaf 项目')
  runningScopes.add(scope)
  // 同一工作区只允许最新计划写入，旧快照不能清除较新的恢复标记。
  for (const [id, pending] of activePlans) {
    if (pending.paperId === paperId && pending.workspaceRoot === workspaceRoot) {
      discardOverleafPlan(paperId, workspaceRoot, id)
    }
  }
  let remoteDir: string | null = null
  const startedAt = nowTs()
  let stage = '连接 Overleaf'
  try {
    emitProgress('planning')
    sweepStaleSnapshotDirs()
    const client = await createOverleafClient(core)
    if (automatic) {
      const pause = await checkOverleafPresence(client, binding.projectId)
      if (pause)
        return pause
    }
    stage = '读取本地工作区'
    const root = workspaceDirectory(core, paperId, workspaceRoot)
    reconcileAttachments(core, paperId, 'write')
    const attachmentIds = new Map(listAttachmentRows(core.handle, paperId).map(row => [
      String(row.fileName),
      String(row.id),
    ]))
    stage = '下载和比较项目快照'
    const snapshot = await snapshotRemoteProject(client, binding.projectId, root)
    const localFiles = snapshot.localFiles
    remoteDir = snapshot.dir
    const remoteFiles = snapshot.files
    const baseline = parseBaseline(binding.baseline, snapshot.texts)
    const recovery = new OverleafRecovery(core.localHandle, paperId, workspaceRoot, binding.projectId)
    const settled: string[] = []
    const merges = new Map<string, Buffer>()
    const proposals = new Map<string, Buffer>()
    const dirtySet = new Set(dirtyPaths.filter(p => typeof p === 'string'))

    const uploads: string[] = []
    const downloads: string[] = []
    const deleteRemote: string[] = []
    const deleteLocal: string[] = []
    const conflicts: ActivePlan['conflicts'] = []
    const skipped: ActivePlan['skipped'] = []
    const converged: Record<string, string> = {}
    const vanished: string[] = []

    const paths = new Set([
      ...Object.keys(localFiles),
      ...Object.keys(remoteFiles),
      ...Object.keys(baseline),
      ...recovery.entries.keys(),
    ])
    for (const path of paths) {
      const localHash = localFiles[path]
      const remoteHash = remoteFiles[path]
      const baseHash = baseline[path]
      const localText = snapshot.localText.get(path)
      const remoteText = snapshot.remoteText.get(path)
      const localContent = localText ?? localHash
      const remoteContent = remoteText ?? remoteHash
      const localUnchanged = localContent === baseHash
      const remoteUnchanged = remoteContent === baseHash
      if (dirtySet.has(path)) {
        skipped.push({ path, reason: 'dirty' })
        continue
      }
      if (recovery.entries.has(path)) {
        // 上轮可能已写入一侧。只有两侧已经相同时才允许自动解除保护。
        if (localContent !== remoteContent) {
          conflicts.push({
            path,
            kind: !localHash
              ? 'local_deleted_remote_modified'
              : !remoteHash
                  ? 'remote_deleted_local_modified'
                  : 'modified_both',
            interrupted: true,
          })
          continue
        }
        settled.push(path)
      }
      if (localHash && remoteHash) {
        if (localContent === remoteContent) {
          const canonical = baselineHash(localHash, localText, snapshot.texts)
          if (baseHash !== canonical)
            converged[path] = canonical
        }
        else if ((!localUnchanged && snapshot.blank.has(localHash))
          || (!remoteUnchanged && snapshot.blank.has(remoteHash))) {
          conflicts.push({
            path,
            kind: 'modified_both',
            emptied: true,
          })
        }
        else if (localUnchanged) {
          downloads.push(path)
        }
        else if (remoteUnchanged) {
          uploads.push(path)
        }
        else {
          const merged = mergeSources(path, snapshot.texts, baseHash, localHash, remoteHash)
          if (merged?.automatic) {
            merges.set(path, merged.content)
          }
          else {
            if (merged)
              proposals.set(path, merged.content)
            conflicts.push({ path, kind: 'modified_both' })
          }
        }
      }
      else if (localHash && !remoteHash) {
        if (baseHash === undefined) {
          uploads.push(path)
        }
        else if (localUnchanged) {
          deleteLocal.push(path)
        }
        else {
          conflicts.push({ path, kind: 'remote_deleted_local_modified' })
        }
      }
      else if (!localHash && remoteHash) {
        if (baseHash === undefined) {
          downloads.push(path)
        }
        else if (remoteUnchanged) {
          deleteRemote.push(path)
        }
        else {
          conflicts.push({ path, kind: 'local_deleted_remote_modified' })
        }
      }
      else {
        // 双侧都没有：基线残留，写回基线时清除
        vanished.push(path)
      }
    }

    const planId = newId()
    const hasActions = uploads.length + downloads.length + merges.size + deleteRemote.length + deleteLocal.length + conflicts.length > 0
    const plan: OverleafSyncPlan = {
      merges: [
        ...merges.keys(),
      ],
      planId,
      uploads,
      downloads,
      deleteRemote,
      deleteLocal,
      conflicts,
      skipped,
      upToDate: !hasActions,
    }
    if (!hasActions || (automatic && !uploads.length && !downloads.length && !merges.size)) {
      const nextBaseline = {
        ...baseline,
        ...converged,
      }
      for (const path of vanished)
        delete nextBaseline[path]
      core.localHandle.db.transaction(() => {
        saveBindingBaseline(core.localHandle, paperId, workspaceRoot, binding.projectId, nextBaseline, snapshot.texts, !hasActions && skipped.length === 0)
        if (settled.length)
          recovery.finish(settled)
      })
      return plan
    }
    activePlans.set(planId, {
      automatic,
      paperId,
      workspaceRoot,
      projectId: binding.projectId,
      remoteDir: snapshot.dir,
      uploads,
      downloads,
      deleteRemote,
      deleteLocal,
      conflicts,
      converged,
      remoteFiles,
      remoteText: snapshot.remoteText,
      localFiles,
      attachmentIds,
      baseline,
      texts: snapshot.texts,
      merges,
      proposals,
      recovery,
      settled,
      skipped,
      vanished,
    })
    remoteDir = null
    if (activePlans.size > MAX_ACTIVE_PLANS) {
      const oldest = activePlans.entries().next().value
      if (oldest)
        discardOverleafPlan(oldest[1].paperId, oldest[1].workspaceRoot, oldest[0])
    }
    return plan
  }
  catch (error) {
    recordSyncFailure(core.localHandle, paperId, workspaceRoot, binding.projectId, startedAt, stage, error)
    throw error
  }
  finally {
    runningScopes.delete(scope)
    // plan 失败时快照目录就地清理；成功时目录移交 ActivePlan，由执行或淘汰负责
    if (remoteDir)
      removeImportDirectory(remoteDir)
  }
}

/**
 * @description 取消待确认的同步计划，重复取消不能影响已在执行的任务。
 */
export function discardOverleafPlan(paperId: string, workspaceRoot: string, planId: string): void {
  const plan = activePlans.get(planId)
  if (!plan || plan.paperId !== paperId || plan.workspaceRoot !== workspaceRoot)
    return
  activePlans.delete(planId)
  removeImportDirectory(plan.remoteDir)
}

/**
 * @description 读取属于指定工作区的待执行同步计划。
 */
function getPendingPlan(paperId: string, workspaceRoot: string, planId: string): ActivePlan {
  const plan = activePlans.get(planId)
  if (!plan || plan.paperId !== paperId || plan.workspaceRoot !== workspaceRoot)
    throw new Error('同步计划已失效，请重新同步')
  return plan
}

/**
 * @description 定位同步目录中的普通文件；缺失的路径返回空值，拒绝软链接和特殊文件。
 */
function syncFilePath(root: string, path: string): string | undefined {
  const parts = path.split('/')
  if (!parts.every(isSafeRemotePart))
    throw new Error('同步文件路径无效')
  const rootStat = lstatSync(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('同步目录无效')
  let file = root
  for (const [index, part] of parts.entries()) {
    file = join(file, part)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat)
      return undefined
    if (stat.isSymbolicLink() || !(index === parts.length - 1
      ? stat.isFile()
      : stat.isDirectory())) {
      throw new Error(`同步文件路径已变化：${path}。请重新同步。`)
    }
  }
  return file
}

/**
 * @description 读取一侧冲突预览，限制传输字节数并校验内容是否还与计划一致。
 */
function readConflictVersion(root: string, path: string, expectedHash: string | undefined): OverleafConflictVersion {
  const file = syncFilePath(root, path)
  if (Boolean(file) !== (expectedHash !== undefined))
    throw new Error(`文件已变化：${path}。请重新同步。`)
  if (!file)
    return { kind: 'deleted' }

  const fd = openSync(file, 'r')
  try {
    const { size } = fstatSync(fd)
    if (size > OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES)
      return { kind: 'too_large', size }

    const buffer = Buffer.alloc(OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null)
      if (count === 0)
        break
      length += count
    }
    if (length > OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES)
      throw new Error(`文件已变化：${path}。请重新同步。`)
    const bytes = buffer.subarray(0, length)
    if (hashContent(bytes) !== expectedHash)
      throw new Error(`文件已变化：${path}。请重新同步。`)
    if (bytes.includes(0))
      return { kind: 'binary', size: length }
    try {
      return {
        kind: 'text',
        text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        size: length,
      }
    }
    catch {
      return { kind: 'binary', size: length }
    }
  }
  finally {
    closeSync(fd)
  }
}

/**
 * @description 读取同步计划中指定项目的两侧内容；远端使用生成计划时的快照。
 * @param core 主进程核心依赖。
 * @param paperId 论文标识。
 * @param workspaceRoot 工作区根目录。
 * @param planId 当前同步计划标识。
 * @param path 同步计划中的工作区相对路径。
 * @returns 生成计划时记录的本地版本与远端快照版本。
 */
export function readOverleafPlanFile(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  planId: string,
  path: string,
): OverleafPlanFilePreview {
  const plan = getPendingPlan(paperId, workspaceRoot, planId)
  const included = plan.uploads.includes(path)
    || plan.merges.has(path)
    || plan.downloads.includes(path)
    || plan.deleteRemote.includes(path)
    || plan.deleteLocal.includes(path)
    || plan.conflicts.some(conflict => conflict.path === path)
  if (!included)
    throw new Error('该文件不在当前同步计划中')
  return {
    local: readConflictVersion(workspaceDirectory(core, paperId, workspaceRoot), path, plan.localFiles[path]),
    proposal: plan.proposals.get(path)?.toString('utf8'),
    remote: readConflictVersion(plan.remoteDir, path, plan.remoteFiles[path]),
  }
}

/**
 * @description 把冲突选择转换为实际同步动作，选择已删除的一侧时删除另一侧的文件。
 */
function resolveConflictAction(
  kind: OverleafSyncConflictKind,
  side: OverleafExecuteDecision['resolutions'][string] | undefined,
): OverleafSyncFileRecord['action'] {
  if (side === 'local') {
    return kind === 'local_deleted_remote_modified'
      ? 'delete_remote'
      : 'upload'
  }
  if (side === 'remote') {
    return kind === 'remote_deleted_local_modified'
      ? 'delete_local'
      : 'download'
  }
  return 'skip_unconfirmed'
}

/**
 * @description 读取仍与计划一致的本地内容，路径或内容变化时拒绝执行。
 */
async function readPlannedLocalFile(root: string, path: string, plan: ActivePlan): Promise<Buffer | undefined> {
  const file = syncFilePath(root, path)
  const bytes = file
    ? await readFile(file)
    : undefined
  if ((bytes && hashContent(bytes)) !== plan.localFiles[path])
    throw new Error(`文件已变化：${path}。请重新同步。`)
  return bytes
}

/**
 * @description 复查远端内容，返回本次核对的实体与目录，供紧接着的写入使用。
 */
async function recheckRemote(client: OverleafClient, plan: ActivePlan, paths: string[]) {
  const tree = await readRemoteTree(client, plan.projectId)
  await forEachConcurrent(paths, 4, async (path) => {
    const entity = tree.entities.get(path)
    const expected = plan.remoteFiles[path]
    const current = entity?.type === 'doc'
      ? await downloadOverleafDocument(client, plan.projectId, entity.id)
      : entity?.type === 'file'
        ? await client.downloadFile(plan.projectId, entity.id, entity.type)
        : undefined
    const currentHash = current && hashContent(current)
    const textHash = plan.remoteText.get(path)
    const sameText = entity?.type === 'doc' && current && textHash && textHash === normalizedTextHash(path, current)
    if (entity?.type === 'folder' || Boolean(entity) !== Boolean(expected) || (currentHash !== expected && !sameText)) {
      throw new Error(`文件已变化：${path}。请重新同步。`)
    }
  })
  return tree
}

/**
 * @description 执行已确认的同步计划：按动作写远端/本地，成功动作增量并入基线，全程落同步日志。
 * @param core 存储上下文。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param decisions 冲突逐文件选边与已确认的删除清单；未确认的删除与未裁决的冲突按跳过记账。
 * @param emitProgress 进度事件发射器。
 * @returns 执行结果与本地是否发生变化。
 * @remarks 任一动作失败不中断其余动作，结果以 error 收尾；进程崩溃残留的 running 日志由本轮清理。
 */
export async function executeOverleafSync(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  decisions: OverleafExecuteDecision,
  emitProgress: OverleafProgressEmitter,
): Promise<OverleafSyncExecuteResult | OverleafSyncPause> {
  const scope = `${paperId}::${workspaceRoot}`
  if (runningScopes.has(scope))
    throw new Error('该工作区正在同步中')
  const plan = getPendingPlan(paperId, workspaceRoot, decisions.planId)
  activePlans.delete(decisions.planId)
  if (writingProjects.has(plan.projectId)) {
    removeImportDirectory(plan.remoteDir)
    throw new Error('另一个工作区正在同步此 Overleaf 项目，请稍后重试')
  }

  writingProjects.add(plan.projectId)
  runningScopes.add(scope)
  const startedAt = nowTs()
  try {
    return await applyOverleafPlan(core, plan, decisions, emitProgress)
  }
  catch (error) {
    recordSyncFailure(core.localHandle, paperId, workspaceRoot, plan.projectId, startedAt, '复查或执行同步', error)
    throw error
  }
  finally {
    runningScopes.delete(scope)
    writingProjects.delete(plan.projectId)
    removeImportDirectory(plan.remoteDir)
  }
}

/**
 * @description 检查计划并写入两侧文件，登记同步结果。
 */
async function applyOverleafPlan(
  core: Core,
  plan: ActivePlan,
  decisions: OverleafExecuteDecision,
  emitProgress: OverleafProgressEmitter,
): Promise<OverleafSyncExecuteResult | OverleafSyncPause> {
  const { paperId, workspaceRoot } = plan
  const handle = core.localHandle
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const approvedDeletes = new Set(decisions.approvedDeletes)
  const actions: Array<{ path: string, action: OverleafSyncFileRecord['action'] }> = [
    ...plan.uploads.map(path => ({ path, action: 'upload' as const })),
    ...plan.downloads.map(path => ({ path, action: 'download' as const })),
    ...Array.from(plan.merges.keys(), path => ({ path, action: 'merge' as const })),
    ...plan.conflicts.map(({ path, kind }): { path: string, action: OverleafSyncFileRecord['action'] } => {
      const side = decisions.resolutions[path]
      if (side !== 'merge') {
        return {
          path,
          action: resolveConflictAction(kind, side),
        }
      }
      const proposal = plan.proposals.get(path)
      if (!proposal || kind !== 'modified_both')
        throw new Error('该文件没有可用的合并预览，请重新同步')
      plan.merges.set(path, proposal)
      return { path, action: 'merge' }
    }),
    ...plan.deleteRemote.map((path): { path: string, action: OverleafSyncFileRecord['action'] } => ({
      path,
      action: approvedDeletes.has(path)
        ? 'delete_remote'
        : 'skip_unconfirmed',
    })),
    ...plan.deleteLocal.map((path): { path: string, action: OverleafSyncFileRecord['action'] } => ({
      path,
      action: approvedDeletes.has(path)
        ? 'delete_local'
        : 'skip_unconfirmed',
    })),
  ]
  const writable = actions.filter(item => item.action !== 'skip_unconfirmed')
  const client = await createOverleafClient(core)
  if (writable.length > 0) {
    emitProgress('executing')
    const dirty = new Set(decisions.dirtyPaths)
    const blocked = writable.find(item => dirty.has(item.path))
    if (blocked)
      throw new Error(`文件有未保存更改：${blocked.path}。请保存后重新同步。`)
    await forEachConcurrent(writable, 4, async ({ path }) => {
      await readPlannedLocalFile(root, path, plan)
    })
    if (plan.automatic) {
      const pause = await checkOverleafPresence(client, plan.projectId)
      if (pause)
        return pause
    }
  }
  if (readBinding(handle, paperId, workspaceRoot)?.projectId !== plan.projectId)
    throw new Error('Overleaf 绑定已变化，请重新同步')

  // 崩溃残留的 running 日志行就地终结（数据仍在文件明细里，标记为中断失败）
  const stale = handle.db
    .select({ id: latexOverleafRuns.id })
    .from(latexOverleafRuns)
    .where(and(
      eq(latexOverleafRuns.paperId, paperId),
      eq(latexOverleafRuns.workspaceRoot, workspaceRoot),
      eq(latexOverleafRuns.status, 'running'),
    ))
    .all()
  for (const row of stale) {
    handle.db
      .update(latexOverleafRuns)
      .set({
        status: 'error',
        error: '同步被中断',
        finishedAt: nowTs(),
      })
      .where(eq(latexOverleafRuns.id, row.id))
      .run()
  }

  const runId = handle.db
    .insert(latexOverleafRuns)
    .values({
      paperId,
      workspaceRoot,
      projectId: plan.projectId,
      startedAt: nowTs(),
      status: 'running',
    })
    .returning({ id: latexOverleafRuns.id })
    .all()
    .at(0)
    ?.id
  if (runId === undefined)
    throw new Error('同步日志写入失败')

  const records: OverleafSyncFileRecord[] = []
  const failed: Array<{ path: string, detail: string }> = []
  const baseline: Record<string, string> = { ...plan.baseline }
  const total = writable.length
  let done = 0
  let mergedLocally = false
  const uploaded = new Map<string, { entityId?: string, hash: string, textHash: string | undefined }>()

  const emitStep = (current: string): void => {
    emitProgress('executing', { current, done, total })
  }

  for (const item of actions) {
    const path = item.path
    const name = workspaceRoot
      ? `${workspaceRoot}/${path}`
      : path
    const id = plan.attachmentIds.get(name)
    const checkIdentity = (): void => {
      if (readBinding(handle, paperId, workspaceRoot)?.projectId !== plan.projectId)
        throw new Error('Overleaf 绑定已变化，请重新同步')
      if (mutationActive(core, paperId) || getAttachmentByItem(core.handle, paperId, name)?.id !== id)
        throw new Error('同步计划中的附件身份已变化，请重新同步')
    }
    let savedMerge = false
    const upload = async (content: Buffer): Promise<void> => {
      checkIdentity()
      const current = syncFilePath(root, path)
      const version = current && fileVersion(current)
      if (!current || !(await readFile(current)).equals(content))
        throw new Error('上传前本地内容已变化，请重新同步')
      const { folders } = await recheckRemote(client, plan, [path])
      const directory = path.slice(0, path.lastIndexOf('/') + 1)
      const folderId = await client.resolveFolderId(plan.projectId, folders, directory.slice(0, -1))
      if (!folderId)
        throw new Error('无法确认上传目录')
      checkIdentity()
      if (fileVersion(current) !== version)
        throw new Error('上传期间本地内容已变化，请重新同步')
      plan.recovery.begin(path, runId, 'upload')
      const result = await client.uploadFile(plan.projectId, folderId, path.slice(directory.length), content)
      if (!result.success)
        throw new Error('远端拒绝上传')
      uploaded.set(path, {
        entityId: result.entityId,
        textHash: normalizedTextHash(path, content),
        hash: item.action === 'merge'
          ? hashContent(content)
          : plan.localFiles[path],
      })
    }
    try {
      // 每个动作落笔前复读本地侧：与计划不一致即拒绝该动作
      if (item.action === 'skip_unconfirmed' || item.action === 'skip_dirty') {
        records.push({
          path,
          action: item.action,
          status: 'skipped',
          detail: '未确认',
        })
        continue
      }
      const localBytes = await readPlannedLocalFile(root, path, plan)
      const remoteBytes = plan.remoteFiles[path]
        ? await readFile(join(plan.remoteDir, ...path.split('/')))
        : undefined
      if (remoteBytes && hashContent(remoteBytes) !== plan.remoteFiles[path])
        throw new Error('远端暂存文件已变化，请重新同步')
      // 先保存将被覆盖或删除的原件。合并额外保留共同原文与候选结果。
      if (localBytes && item.action !== 'upload')
        saveOverleafVersion(handle, runId, 'local', path, localBytes)
      if (remoteBytes && item.action !== 'download')
        saveOverleafVersion(handle, runId, 'remote', path, remoteBytes)
      if (item.action === 'merge') {
        const base = plan.texts.get(plan.baseline[path])
        const merged = plan.merges.get(path)
        if (base === undefined || !merged?.length)
          throw new Error('缺少合并所需的原文或合并结果')
        saveOverleafVersion(handle, runId, 'base', path, Buffer.from(base))
        saveOverleafVersion(handle, runId, 'merged', path, merged)
      }
      switch (item.action) {
        case 'upload': {
          emitStep(path)
          if (!localBytes)
            throw new Error('待上传的文件已不存在')
          await upload(localBytes)
          break
        }
        case 'merge':
        case 'download': {
          emitStep(path)
          await recheckRemote(client, plan, [path])
          ensureAttachmentParent(core, paperId, name)
          checkIdentity()
          const snapshot = captureAttachmentTarget(core, paperId, name)
          if (snapshot.attachmentId !== (id ?? null))
            throw new Error('下载期间附件归属已变化')
          const merged = plan.merges.get(path)
          const content = merged ?? remoteBytes
          if (!content)
            throw new Error('缺少远端快照，请重新同步')
          const target = join(root, ...path.split('/'))
          const temp = join(dirname(target), `.download-${crypto.randomUUID()}.tmp`)
          try {
            writeFileSync(temp, content, { flag: 'wx' })
            checkIdentity()
            checkDraft(target)
            const existing = syncFilePath(root, path)
            const version = existing
              ? fileVersion(existing)
              : null
            if (existing
              ? !id || hashContent(readFileSync(existing)) !== plan.localFiles[path]
              : !!plan.localFiles[path]) {
              throw new Error('下载期间本地文件已变化')
            }
            if (snapshot.version !== version)
              throw new Error('下载期间附件归属已变化')
            plan.recovery.begin(path, runId, item.action)
            commitAttachmentDraft(core, snapshot, temp, !snapshot.attachmentId
              ? 'create'
              : snapshot.version === null
                ? 'restore'
                : 'update', { isMain: false })
          }
          finally {
            rmSync(temp, { force: true })
          }
          if (merged) {
            mergedLocally = true
            savedMerge = true
            await upload(merged)
          }
          else {
            baseline[path] = baselineHash(plan.remoteFiles[path], plan.remoteText.get(path), plan.texts)
            records.push({ path, action: 'download', status: 'done' })
          }
          break
        }
        case 'delete_remote': {
          emitStep(path)
          const entity = (await recheckRemote(client, plan, [path])).entities.get(path)
          if (!entity || entity.type === 'folder')
            throw new Error(`远端文件已变化：${path}。请重新同步。`)
          checkIdentity()
          if (syncFilePath(root, path))
            throw new Error('本地文件已恢复，请重新同步')
          plan.recovery.begin(path, runId, item.action)
          await client.deleteEntity(plan.projectId, entity.id, entity.type)
          if ((await readRemoteTree(client, plan.projectId)).entities.has(path))
            throw new Error('远端删除未确认，请重新同步')
          records.push({ path, action: 'delete_remote', status: 'done' })
          delete baseline[path]
          break
        }
        case 'delete_local': {
          emitStep(path)
          await recheckRemote(client, plan, [path])
          const target = join(root, ...path.split('/'))
          const existing = syncFilePath(root, path)
          if (!existing || hashContent(readFileSync(existing)) !== plan.localFiles[path])
            throw new Error('删除前本地文件已变化')
          checkIdentity()
          checkDraft(target)
          const snapshot = captureAttachmentTarget(core, paperId, name)
          if (snapshot.attachmentId !== id || snapshot.version !== fileVersion(existing))
            throw new Error('删除期间附件已变化')
          plan.recovery.begin(path, runId, item.action)
          removeAttachmentContent(core, snapshot)
          records.push({ path, action: 'delete_local', status: 'done' })
          delete baseline[path]
          break
        }
      }
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      const detail = savedMerge
        ? `已在本地合并，远端写入未确认：${message}`
        : message
      syncLog.warn(`同步动作失败 ${item.action} ${path}: ${detail}`)
      records.push({
        path,
        action: item.action,
        status: 'failed',
        detail,
      })
      failed.push({ path, detail })
    }
    done += 1
  }

  // 目录条目只能证明位置，回读内容与实际发送的版本一致后才能推进基线。
  if (uploaded.size) {
    const tree = await readRemoteTree(client, plan.projectId).catch((error: unknown) => {
      syncLog.warn('上传后目录读取失败', error)
      return error instanceof Error
        ? error
        : new Error(String(error))
    })
    for (const [path, expected] of uploaded) {
      const merged = plan.merges.get(path)
      const action = merged
        ? 'merge'
        : 'upload'
      const entity = tree instanceof Error
        ? undefined
        : tree.entities.get(path)
      try {
        if (tree instanceof Error)
          throw tree
        if (!entity || entity.type === 'folder' || (expected.entityId && expected.entityId !== entity.id))
          throw new Error('无法核实上传位置，请重新同步')
        const received = entity.type === 'doc'
          ? await downloadOverleafDocument(client, plan.projectId, entity.id)
          : await client.downloadFile(plan.projectId, entity.id, entity.type)
        const actual = hashContent(received)
        if (actual !== expected.hash && !(entity.type === 'doc' && expected.textHash && normalizedTextHash(path, received) === expected.textHash))
          throw new Error('远端回读内容与上传版本不同，已暂停该文件的自动同步')
      }
      catch (error) {
        const reason = error instanceof Error
          ? error.message
          : String(error)
        const detail = merged
          ? `已在本地合并，远端写入未确认：${reason}`
          : reason
        records.push({
          path,
          action,
          status: 'failed',
          detail,
        })
        failed.push({ path, detail })
        continue
      }
      if (merged)
        plan.texts.set(expected.hash, merged.toString('utf8'))
      baseline[path] = baselineHash(expected.hash, expected.textHash, plan.texts)
      records.push({ path, action, status: 'done' })
    }
  }

  // 脏缓冲跳过项入账
  for (const skip of plan.skipped) {
    records.push({
      path: skip.path,
      action: 'skip_dirty',
      status: 'skipped',
      detail: '编辑器有未保存更改',
    })
  }
  // 双侧一致项并入基线，双侧都已不存在的残留键清除
  for (const [path, hash] of Object.entries(plan.converged))
    baseline[path] = hash
  for (const path of plan.vanished)
    delete baseline[path]

  const status: OverleafSyncExecuteResult['status'] = failed.length > 0
    ? 'error'
    : 'success'
  const localChanged = mergedLocally || records.some(record => record.status === 'done' && (record.action === 'download' || record.action === 'delete_local'))
  handle.db.transaction(() => {
    saveBindingBaseline(handle, paperId, workspaceRoot, plan.projectId, baseline, plan.texts, records.every(record => record.status === 'done'))
    plan.recovery.finish([
      ...plan.settled,
      ...records.filter(record => record.status === 'done').map(record => record.path),
    ])
    for (const record of records) {
      handle.db
        .insert(latexOverleafSyncFiles)
        .values({
          runId,
          path: record.path,
          action: record.action,
          status: record.status,
          ...(record.detail
            ? { detail: record.detail }
            : {}),
        })
        .run()
    }
    handle.db
      .update(latexOverleafRuns)
      .set({
        status,
        finishedAt: nowTs(),
        ...(failed.length > 0
          ? { error: `${failed.length} 个文件同步失败` }
          : {}),
      })
      .where(eq(latexOverleafRuns.id, runId))
      .run()
  })
  emitProgress(status === 'success'
    ? 'success'
    : 'error', { done, total })
  return {
    runId,
    status,
    failed,
    localChanged,
    changed: records.filter(record => record.status === 'done').length,
    skipped: records.filter(record => record.status === 'skipped').length,
  }
}
