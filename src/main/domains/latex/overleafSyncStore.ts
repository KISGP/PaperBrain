import { hashContent, normalizedTextHash } from '@main/domains/latex/overleafFiles'
import { hasOverleafHistory } from '@main/domains/latex/overleafHistory'
import { encodeBaseline } from '@main/domains/latex/overleafMerge'
import { type Core } from '@main/infra/core'
import { type DbHandle, nowTs } from '@main/infra/db/client'
import { latexOverleafBindings, latexOverleafRuns, latexOverleafSyncFiles, papers } from '@main/infra/db/drizzle'
import { type OverleafBindingInfo, type OverleafSyncFileRecord, type OverleafSyncRunSummary, type OverleafWorkspaceBinding } from '@shared/overleaf'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import log from 'electron-log/main'

const syncLog = log.scope('latex-overleaf')

/**
 * @description 解析绑定行；未绑定为 null。
 */
export function readBinding(handle: DbHandle, paperId: string, workspaceRoot: string) {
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
export function baselineHash(hash: string, textHash: string | undefined, texts: Map<string, string>): string {
  const canonical = textHash ?? hash
  const text = texts.get(hash)
  if (canonical !== hash && text !== undefined)
    texts.set(canonical, text.replaceAll('\r\n', '\n'))
  return canonical
}

/**
 * @description 解析基线 JSON；损坏降级为空快照并记日志。
 */
export function parseBaseline(raw: string, texts: Map<string, string>): Record<string, string> {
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
export function saveBindingBaseline(handle: DbHandle, paperId: string, workspaceRoot: string, projectId: string, baseline: Record<string, string>, texts: Map<string, string>, synced: boolean): void {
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
 * @description 在文件级日志创建前保存失败阶段，日志写入异常时保留原始错误。
 */
export function recordSyncFailure(handle: DbHandle, paperId: string, workspaceRoot: string, projectId: string, startedAt: string, stage: string, error: unknown): void {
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
