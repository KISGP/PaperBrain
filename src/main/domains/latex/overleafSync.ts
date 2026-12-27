/**
 * @description Overleaf 双向同步引擎：本地/远端快照、三方对比计划、确认后执行与基线维护、同步日志。
 * @remarks 基线保留逐文件摘要和有限的共同原文。可确认的独立修改在本地合并后整文件上传。
 *  远端 zip 是不可信输入，
 *  落盘前逐段校验路径。
 */

import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { type FolderEntry, type OverleafClient, type ProjectInfo } from '@aloth/olcli'
import { captureAttachmentTarget, commitAttachmentDraft, ensureAttachmentParent, getAttachmentByItem, listAttachmentRows, mutationActive, reconcileAttachments, registerExistingAttachment, removeAttachmentContent } from '@main/domains/attachments'
import { createOverleafClient, DEFAULT_OVERLEAF_BASE_URL } from '@main/domains/latex/overleafAuth'
import { type AttachmentDigests, hashContent, isSafeRemotePart, isWindowsDeviceName, normalizedTextHash } from '@main/domains/latex/overleafFiles'
import { hasOverleafHistory, saveOverleafVersion } from '@main/domains/latex/overleafHistory'
import { encodeBaseline, mergeSources } from '@main/domains/latex/overleafMerge'
import { OverleafRecovery } from '@main/domains/latex/overleafRecovery'
import { workspaceDirectory } from '@main/domains/latex/service'
import { getPaper } from '@main/domains/papers'
import { forEachConcurrent } from '@main/infra/concurrent'
import { type Core } from '@main/infra/core'
import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { latexOverleafBindings, latexOverleafRuns, latexOverleafSyncFiles, papers } from '@main/infra/db/drizzle'
import { checkDraft } from '@main/infra/documentFiles'
import { fileVersion } from '@main/infra/files/version'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { appFetch } from '@main/infra/proxy'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import {
  OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES,
  OVERLEAF_SESSION_EXPIRED_MESSAGE,
  type OverleafBindingInfo,
  type OverleafConflictVersion,
  type OverleafExecuteDecision,
  type OverleafPlanFilePreview,
  type OverleafProjectImportResult,
  type OverleafProjectSummary,
  type OverleafSyncConflictKind,
  type OverleafSyncExecuteResult,
  type OverleafSyncFileRecord,
  type OverleafSyncPause,
  type OverleafSyncPlan,
  type OverleafSyncProgress,
  type OverleafSyncRunSummary,
  type OverleafWorkspaceBinding,
} from '@shared/overleaf'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import log from 'electron-log/main'
import { closeSync, copySync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'fs-extra'

const syncLog = log.scope('latex-overleaf')

/**
 * @description 只有在线名单明确包含本人且没有其他账号时才放行自动同步。
 * @remarks olcli 未公开在线查询，集中使用其内部协议。受限账号也会收到空名单。
 */
async function checkOverleafPresence(client: OverleafClient, projectId: string): Promise<OverleafSyncPause | null> {
  const unknown: OverleafSyncPause = { paused: 'presenceUnknown' }
  const self = client.accountUserId
  if (!self?.trim()) {
    syncLog.warn('无法识别 Overleaf 当前账号，暂停自动同步')
    return unknown
  }
  const socket = client as unknown as {
    openProjectSocket: (id: string, options: { retryOn429: boolean }) => Promise<unknown>
    socketRpc: (session: unknown, event: string, args: never[]) => Promise<unknown[]>
    closeProjectSocket: (session: unknown) => Promise<void>
  }
  try {
    const session = await socket.openProjectSocket(projectId, { retryOn429: false })
    try {
      const [users] = await socket.socketRpc(session, 'clientTracking.getConnectedUsers', [])
      const ids = new Set<string>()
      if (Array.isArray(users)) {
        for (const user of users as unknown[]) {
          if (!user || typeof user !== 'object' || !('user_id' in user)
            || typeof user.user_id !== 'string' || !user.user_id.trim()) {
            syncLog.warn('Overleaf 在线用户缺少身份，暂停自动同步')
            return unknown
          }
          ids.add(user.user_id)
        }
      }
      if (!ids.has(self)) {
        syncLog.warn('无法确认 Overleaf 在线名单，暂停自动同步')
        return unknown
      }
      return ids.size > 1
        ? { paused: 'collaborators' }
        : null
    }
    finally {
      await socket.closeProjectSocket(session)
    }
  }
  catch (error) {
    syncLog.warn('Overleaf 在线查询失败，暂停自动同步', error instanceof Error
      ? error.name
      : 'unknown')
    return unknown
  }
}

/**
 * @description 在文件级日志创建前保存失败阶段，日志写入异常时保留原始错误。
 */
function recordSyncFailure(handle: DbHandle, paperId: string, workspaceRoot: string, projectId: string, startedAt: string, stage: string, error: unknown): void {
  const message = error instanceof Error
    ? error.message
    : String(error)
  try {
    handle.db.insert(latexOverleafRuns).values({
      paperId,
      workspaceRoot,
      projectId,
      startedAt,
      finishedAt: nowTs(),
      status: 'error',
      error: `${stage}：${message.slice(0, 1024)}`,
    }).run()
  }
  catch (cause) {
    syncLog.warn('同步错误记录写入失败', cause)
  }
}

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
 * @description 清理本次下载产生的临时目录或尚未导入完成的工作区。
 */
function removeImportDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true })
  }
  catch (error) {
    syncLog.warn(`清理 Overleaf 目录失败 ${path}: ${String(error)}`)
  }
}

// 仅保留最近工作区的大附件摘要。写入前仍需复读原文件。
let recentScan: { root: string, digests: AttachmentDigests } | undefined

// 仅暂存最近一个项目，服务端禁止缓存或未返回强校验标识时始终重新下载。
let archiveCache: { projectId: string, etag: string, bytes: Buffer } | undefined

/**
 * @description 每轮向 Overleaf 验证项目版本。只有服务端确认同一强 ETag 才复用压缩包。
 */
async function downloadSyncArchive(client: OverleafClient, projectId: string) {
  const session = client.getSessionCookiePair()
  if (!session)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
  const cached = archiveCache?.projectId === projectId
    ? archiveCache
    : undefined
  const headers = new Headers({ Cookie: `${session.name}=${session.value}` })
  headers.set('Cache-Control', 'no-cache, no-store')
  if (cached)
    headers.set('If-None-Match', cached.etag)
  const response = await appFetch(`${DEFAULT_OVERLEAF_BASE_URL}/project/${encodeURIComponent(projectId)}/download/zip`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(90_000),
  })
  const etag = response.headers.get('etag')
  if (cached && response.status === 304 && etag === cached.etag)
    return Buffer.from(cached.bytes)
  if (response.status === 401 || response.status === 403)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
  if (response.status === 304 || response.status === 0 || (response.status >= 300 && response.status < 400))
    return client.downloadProject(projectId)
  if (!response.ok)
    throw new Error(`Overleaf 项目下载失败（HTTP ${response.status}）`)
  if (response.headers.get('content-type')?.includes('text/html'))
    throw new Error('Overleaf 项目下载返回 HTML，请检查账号和项目访问权限')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (etag?.startsWith('"') && etag.endsWith('"') && bytes.length <= 32 * 1024 * 1024
    && !response.headers.get('cache-control')?.toLowerCase().includes('no-store')) {
    archiveCache = {
      projectId,
      etag,
      bytes: Buffer.from(bytes),
    }
  }
  else {
    archiveCache = undefined
  }
  return bytes
}

/**
 * @description 将项目压缩包交给工作线程解压、计算两侧摘要并暂存差异文件。
 * @remarks 未传入本地工作区时为完整导入，返回目录由调用方清理。
 */
async function snapshotRemoteProject(client: OverleafClient, projectId: string, root?: string) {
  const bytes = root
    ? await downloadSyncArchive(client, projectId)
    : await client.downloadProject(projectId)
  const dir = mkdtempSync(join(tmpdir(), 'paperbrain-overleaf-'))
  try {
    const worker = new Worker(join(__dirname, 'overleafWorker.js'), {
      workerData: {
        bytes,
        dir,
        root,
        previous: recentScan && recentScan.root === root
          ? recentScan.digests
          : new Map(),
      },
      transferList: bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
        ? [bytes.buffer]
        : [],
    })
    const result = await new Promise<{
      blank: Set<string>
      files: Record<string, string>
      localFiles: Record<string, string>
      localText: Map<string, string>
      remoteText: Map<string, string>
      digests: AttachmentDigests
      texts: Map<string, string>
    }>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', code => reject(new Error(`Overleaf 快照线程退出，退出码 ${code}`)))
    })
    if (root)
      recentScan = { root, digests: result.digests }
    return { dir, ...result }
  }
  catch (error) {
    if (archiveCache?.projectId === projectId)
      archiveCache = undefined
    removeImportDirectory(dir)
    throw error
  }
}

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
 * @description 解析绑定行；未绑定为 null。
 */
function readBinding(handle: DbHandle, paperId: string, workspaceRoot: string) {
  return handle.db
    .select()
    .from(latexOverleafBindings)
    .where(and(
      eq(latexOverleafBindings.paperId, paperId),
      eq(latexOverleafBindings.workspaceRoot, workspaceRoot),
    ))
    .get()
}

/**
 * @description 文本基线与合并原文统一使用 LF，执行时仍按原始字节复查。
 */
function baselineHash(hash: string, textHash: string | undefined, texts: Map<string, string>): string {
  const canonical = textHash ?? hash
  const text = texts.get(hash)
  if (canonical !== hash && text !== undefined)
    texts.set(canonical, text.replaceAll('\r\n', '\n'))
  return canonical
}

/**
 * @description 解析基线 JSON；损坏降级为空快照并记日志。
 */
function parseBaseline(raw: string, texts: Map<string, string>): Record<string, string> {
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('无效的基线结构')
    const out = Object.create(null) as Record<string, string>
    for (const [path, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry === 'string') {
        out[path] = entry
        continue
      }
      if (entry && typeof entry === 'object' && 'hash' in entry && typeof entry.hash === 'string') {
        out[path] = entry.hash
        if ('text' in entry && typeof entry.text === 'string' && hashContent(Buffer.from(entry.text)) === entry.hash) {
          texts.set(entry.hash, entry.text)
          out[path] = baselineHash(entry.hash, normalizedTextHash(path, Buffer.from(entry.text)), texts)
          continue
        }
      }
      syncLog.warn(`同步原文损坏，跳过自动合并：${path}`)
    }
    return out
  }
  catch (error) {
    syncLog.warn(`同步基线损坏，按空快照处理: ${error instanceof Error
      ? error.message
      : String(error)}`)
    return {}
  }
}

/**
 * @description 查询工作区的 Overleaf 绑定信息。
 */
export function getOverleafBinding(handle: DbHandle, paperId: string, workspaceRoot: string): OverleafBindingInfo {
  const row = readBinding(handle, paperId, workspaceRoot)
  if (!row)
    return { bound: false }
  return {
    bound: true,
    projectId: row.projectId,
    projectName: row.projectName,
    ...(row.lastSyncedAt
      ? {
          lastSyncedAt: Number(row.lastSyncedAt),
        }
      : {}),
  }
}

/**
 * @description 列出所有本机工作区的 Overleaf 绑定，并补充论文标题。
 */
export function listOverleafBindings(core: Core): OverleafWorkspaceBinding[] {
  const rows = core.localHandle.db
    .select()
    .from(latexOverleafBindings)
    .orderBy(asc(latexOverleafBindings.projectName), asc(latexOverleafBindings.paperId), asc(latexOverleafBindings.workspaceRoot))
    .all()
  if (rows.length === 0)
    return []

  const paperIds = new Set(rows.map(row => row.paperId))
  const titles = new Map<string, string>()
  for (const paper of core.handle.db
    .select({ id: papers.id, title: papers.title })
    .from(papers)
    .where(inArray(papers.id, [...paperIds]))
    .all()) {
    if (typeof paper.title === 'string' && paper.title.length > 0)
      titles.set(paper.id, paper.title)
  }

  return rows.map((row) => {
    const binding: OverleafWorkspaceBinding = {
      paperId: row.paperId,
      workspaceRoot: row.workspaceRoot,
      projectId: row.projectId,
      projectName: row.projectName,
    }
    const paperTitle = titles.get(row.paperId)
    if (paperTitle)
      binding.paperTitle = paperTitle
    if (row.lastSyncedAt)
      binding.lastSyncedAt = Number(row.lastSyncedAt)
    return binding
  })
}

/**
 * @description 写入或更换绑定；同项目重绑保留基线，换绑清空基线（旧项目哈希对新远端无意义）。
 */
export function setOverleafBinding(handle: DbHandle, paperId: string, workspaceRoot: string, projectId: string, projectName: string): void {
  handle.db
    .insert(latexOverleafBindings)
    .values({
      paperId,
      workspaceRoot,
      projectId,
      projectName,
      baseline: '{}',
    })
    .onConflictDoUpdate({
      target: [latexOverleafBindings.paperId, latexOverleafBindings.workspaceRoot],
      set: {
        projectId,
        projectName,
        baseline: sql`CASE WHEN ${latexOverleafBindings.projectId} = excluded.project_id THEN ${latexOverleafBindings.baseline} ELSE '{}' END`,
      },
    })
    .run()
}

/**
 * @description 移除绑定（同步日志保留）。
 */
export function removeOverleafBinding(handle: DbHandle, paperId: string, workspaceRoot: string): void {
  handle.db
    .delete(latexOverleafBindings)
    .where(and(
      eq(latexOverleafBindings.paperId, paperId),
      eq(latexOverleafBindings.workspaceRoot, workspaceRoot),
    ))
    .run()
}

/**
 * @description 删除论文绑定与同步历史，并由外键级联删除文件明细。
 */
export function purgeOverleafDataForPaper(handle: DbHandle, paperId: string): void {
  handle.db.transaction((tx) => {
    tx.delete(latexOverleafBindings)
      .where(eq(latexOverleafBindings.paperId, paperId))
      .run()
    tx.delete(latexOverleafRuns)
      .where(eq(latexOverleafRuns.paperId, paperId))
      .run()
  })
}

/**
 * @description 持久化基线快照。
 * @param handle 设备库句柄。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param projectId 基线所属的 Overleaf 项目 id。
 * @param baseline 逐文件内容哈希快照。
 * @param texts 以摘要索引的候选原文。
 * @param synced 本轮是否全部成功；成功时一并刷新最近同步时间。
 * @remarks 仅当绑定仍指向 projectId 时写入：同步执行期间换绑后，旧项目的哈希不得写进新绑定。
 */
function saveBindingBaseline(handle: DbHandle, paperId: string, workspaceRoot: string, projectId: string, baseline: Record<string, string>, texts: Map<string, string>, synced: boolean): void {
  handle.db
    .update(latexOverleafBindings)
    .set({
      baseline: encodeBaseline(baseline, texts),
      ...(synced
        ? {
            lastSyncedAt: nowTs(),
          }
        : {}),
    })
    .where(and(
      eq(latexOverleafBindings.paperId, paperId),
      eq(latexOverleafBindings.workspaceRoot, workspaceRoot),
      eq(latexOverleafBindings.projectId, projectId),
    ))
    .run()
}

/**
 * @description 列出账号可见的 Overleaf 项目（不含已归档与回收站）。
 */
export async function listOverleafProjects(core: Core): Promise<OverleafProjectSummary[]> {
  const client = await createOverleafClient(core)
  const projects = await client.listProjects()
  return projects.map(project => ({
    id: project.id,
    name: project.name,
    lastUpdated: project.lastUpdated ?? '',
  }))
}

/**
 * @description 在 Overleaf 新建空白项目。
 */
export async function createOverleafProject(core: Core, name: string): Promise<OverleafProjectSummary> {
  const client = await createOverleafClient(core)
  const created = await client.createProject(name.trim(), { template: 'blank' })
  return { id: created.id, name: created.name, lastUpdated: '' }
}

/**
 * @description 在 Overleaf 文件树中定位根文档相对于项目的路径。
 */
function findRootDocument(info: ProjectInfo): string | undefined {
  function visit(folder: FolderEntry, prefix: string): string | undefined {
    const doc = folder.docs.find(doc => doc._id === info.rootDoc_id)
    if (doc)
      return `${prefix}${doc.name}`
    for (const child of folder.folders) {
      const file = visit(child, `${prefix}${child.name}/`)
      if (file)
        return file
    }
    return undefined
  }

  if (!info.rootDoc_id)
    return undefined
  for (const folder of info.rootFolder) {
    const file = visit(folder, '')
    if (file)
      return file
  }
  return undefined
}

/**
 * @description 下载 Overleaf 项目到论文的新工作区，登记入口附件并保存同步基线。
 * @remarks 下载和入口检查在创建附件目录前完成；附件事务失败时撤销本机绑定。
 */
export async function importOverleafProject(
  core: Core,
  paperId: string,
  projectId: string,
  projectName: string,
): Promise<OverleafProjectImportResult> {
  if (!getPaper(core.handle, paperId))
    throw new Error('论文不存在')
  const client = await createOverleafClient(core)
  const rootDoc = await client.getProjectInfo(projectId)
    .then(findRootDocument)
    .catch((error: unknown) => {
      syncLog.warn(`读取 Overleaf 主文件失败 ${projectId}: ${String(error)}`)
      return undefined
    })
  const snapshot = await snapshotRemoteProject(client, projectId)
  try {
    const sources = Object.keys(snapshot.files).filter(path => /\.tex$/i.test(path)).sort()
    const entryFile = (rootDoc && sources.includes(rootDoc)
      ? rootDoc
      : undefined)
    ?? sources.find(path => path.toLowerCase() === 'main.tex')
    ?? sources.find(path => !path.includes('/'))
    ?? sources[0]
    if (!entryFile)
      throw new Error('Overleaf 项目没有可打开的 .tex 文件')
    if (!getPaper(core.handle, paperId))
      throw new Error('论文不存在')
    if (isStorageFrozen())
      throw new Error('资料库正在迁移，请稍后重试')

    const safeName = sanitizeFileBase(projectName.slice(0, 96)).replace(/^\.+|\.{2,}/g, '_') || 'Overleaf-Project'
    const baseName = isWindowsDeviceName(safeName)
      ? `_${safeName}`
      : safeName
    mkdirSync(resolveFolder(core, paperId), { recursive: true })
    const base = workspaceDirectory(core, paperId, '')
    const occupied = new Set(readdirSync(base).map(name => name.toLowerCase()))
    for (const row of listAttachmentRows(core.handle, paperId)) {
      if (typeof row.fileName === 'string')
        occupied.add(row.fileName.split('/')[0].toLowerCase())
    }
    for (const { workspaceRoot } of core.localHandle.db.select({ workspaceRoot: latexOverleafBindings.workspaceRoot })
      .from(latexOverleafBindings)
      .where(eq(latexOverleafBindings.paperId, paperId))
      .all()) {
      occupied.add(workspaceRoot.split('/')[0].toLowerCase())
    }
    let directory = baseName
    for (let suffix = 2; occupied.has(directory.toLowerCase()); suffix++)
      directory = `${baseName}-${suffix}`

    const projectPath = attachmentPath(core, paperId, directory)
    const fileName = `${directory}/${entryFile}`
    mkdirSync(projectPath)
    let bindingWritten = false
    try {
      copySync(snapshot.dir, projectPath, { overwrite: false, errorOnExist: true })
      core.localHandle.db.insert(latexOverleafBindings).values({
        paperId,
        workspaceRoot: directory,
        projectId,
        projectName,
        baseline: encodeBaseline(Object.fromEntries(Object.entries(snapshot.files).map(([path, hash]) => [
          path,
          baselineHash(hash, snapshot.remoteText.get(path), snapshot.texts),
        ])), snapshot.texts),
        lastSyncedAt: nowTs(),
      }).run()
      bindingWritten = true
      registerExistingAttachment(core, paperId, fileName)
    }
    catch (error) {
      if (bindingWritten) {
        try {
          removeOverleafBinding(core.localHandle, paperId, directory)
        }
        catch (rollbackError) {
          syncLog.error(`撤销 Overleaf 绑定失败 ${directory}: ${String(rollbackError)}`)
        }
      }
      removeImportDirectory(projectPath)
      throw error
    }
    return { directory, fileName }
  }
  finally {
    removeImportDirectory(snapshot.dir)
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
 * @description 从 Overleaf 文档下载端点读取当前文档内容。
 * @param client 已登录的 Overleaf 客户端。
 * @param projectId Overleaf 项目 id。
 * @param documentId Overleaf 文档 id。
 * @returns 文档原始字节。
 * @remarks 文档下载端点返回纯文本；olcli 的 downloadFile 仍请求不带 download 后缀的旧 JSON 路径。
 */
async function downloadOverleafDocument(client: OverleafClient, projectId: string, documentId: string): Promise<Buffer> {
  const sessionCookie = client.getSessionCookiePair()
  if (!sessionCookie)
    throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await appFetch(
      `${DEFAULT_OVERLEAF_BASE_URL}/project/${encodeURIComponent(projectId)}/doc/${encodeURIComponent(documentId)}/download`,
      {
        headers: {
          Cookie: `${sessionCookie.name}=${sessionCookie.value}`,
        },
        signal: controller.signal,
      },
    )
    const finalPath = response.url
      ? new URL(response.url).pathname
      : ''
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    if (response.redirected && finalPath === '/login')
      throw new Error(OVERLEAF_SESSION_EXPIRED_MESSAGE)
    if (!response.ok)
      throw new Error(`Overleaf 文档下载失败（HTTP ${response.status}）`)
    if (contentType.includes('text/html'))
      throw new Error('Overleaf 文档下载返回了 HTML，请检查账号连接和项目访问权限。')
    return Buffer.from(await response.arrayBuffer())
  }
  catch (error) {
    if (controller.signal.aborted)
      throw new Error('读取 Overleaf 文档超时')
    throw error
  }
  finally {
    clearTimeout(timeout)
  }
}

/**
 * @description 读取并校验精确路径，避免按文件名匹配到其他目录。
 */
async function readRemoteTree(client: OverleafClient, projectId: string) {
  const info = await client.getProjectInfo(projectId)
  const folders = Object.create(null) as Record<string, string>
  const entities = new Map<string, { id: string, type: 'doc' | 'file' | 'folder' }>()
  const visit = (folder: FolderEntry, prefix: string): void => {
    if (!folder._id)
      throw new Error('无法确认 Overleaf 目录标识')
    folders[prefix.slice(0, -1)] = folder._id
    for (const [type, entries] of [
      ['doc', folder.docs],
      ['file', folder.fileRefs],
      ['folder', folder.folders],
    ] as const) {
      for (const entry of entries) {
        const path = prefix + entry.name
        if (!entry._id || !isSafeRemotePart(entry.name) || entities.has(path))
          throw new Error('Overleaf 远端目录树无效，请重新同步。')
        entities.set(path, { id: entry._id, type })
      }
    }
    for (const child of folder.folders)
      visit(child, `${prefix + child.name}/`)
  }
  if (info.rootFolder.length !== 1)
    throw new Error('无法确认 Overleaf 远端目录，请重新同步。')
  visit(info.rootFolder[0], '')
  return { entities, folders }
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

/**
 * @description 读取工作区最近的同步日志（新在前，含文件明细）。
 */
export function listOverleafSyncRuns(handle: DbHandle, paperId: string, workspaceRoot: string, limit = 20): OverleafSyncRunSummary[] {
  const runs = handle.db
    .select()
    .from(latexOverleafRuns)
    .where(and(
      eq(latexOverleafRuns.paperId, paperId),
      eq(latexOverleafRuns.workspaceRoot, workspaceRoot),
    ))
    .orderBy(desc(latexOverleafRuns.id))
    .limit(limit)
    .all()
  if (runs.length === 0)
    return []
  const files = handle.db
    .select()
    .from(latexOverleafSyncFiles)
    .where(inArray(latexOverleafSyncFiles.runId, runs.map(run => run.id)))
    .orderBy(asc(latexOverleafSyncFiles.id))
    .all()
  const byRun = new Map<number, OverleafSyncRunSummary['files']>()
  for (const file of files) {
    const list = byRun.get(file.runId) ?? []
    list.push({
      path: file.path,
      action: file.action as OverleafSyncFileRecord['action'],
      status: file.status as OverleafSyncFileRecord['status'],
      ...(file.detail
        ? { detail: file.detail }
        : {}),
    })
    byRun.set(file.runId, list)
  }
  return runs.map(run => ({
    id: run.id,
    hasHistory: hasOverleafHistory(handle, run.id),
    startedAt: Number(run.startedAt),
    ...(run.finishedAt
      ? {
          finishedAt: Number(run.finishedAt),
        }
      : {}),
    status: run.status === 'running'
      ? 'error'
      : run.status as OverleafSyncRunSummary['status'],
    ...(run.error
      ? { error: run.error }
      : {}),
    files: byRun.get(run.id) ?? [],
  }))
}
