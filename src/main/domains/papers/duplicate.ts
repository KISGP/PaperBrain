import type { Core } from '@main/infra/core'
import type { DbHandle } from '@main/infra/db/client'
import { allPapers } from '@main/domains/papers/repos/papers'
import { papers } from '@main/infra/db/drizzle'
import { normalizeDoi } from '@shared/arxiv/domain'
import { sql } from 'drizzle-orm'

/**
 * @description 标题判重键：小写化并折叠连续空白。
 * @param title 原始标题。
 * @returns 规范化标题。
 */
export function normalizePaperTitle(title: unknown): string {
  return String(title ?? '').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * @description 标题命中时的 DOI 兼容判定：任一侧无 DOI 视为兼容，双侧都有则必须一致。
 * @param doi 待匹配 DOI。
 * @param candidateDoi 候选论文 DOI。
 * @returns 兼容返回 true。
 */
function doiCompatible(doi: string | null | undefined, candidateDoi: string | null | undefined): boolean {
  const doiKey = normalizeDoi(doi ?? '').toLowerCase()
  const candidateKey = normalizeDoi(candidateDoi ?? '').toLowerCase()
  return !doiKey || !candidateKey || candidateKey === doiKey
}

/**
 * @description 按 DOI 优先、标题兜底查找重复论文。
 * @param handle 数据库句柄。
 * @param doi 原始 DOI。
 * @param title 论文标题。
 * @returns 命中论文 id；未命中返回 null。
 */
export function findDuplicate(handle: DbHandle, doi?: string | null, title?: string | null): string | null {
  const doiKey = normalizeDoi(doi ?? '').toLowerCase()
  if (doiKey) {
    const row = handle.db
      .select({ id: papers.id })
      .from(papers)
      .where(sql`lower(${papers.doi}) = ${doiKey}`)
      .limit(1)
      .get()
    if (row)
      return row.id
  }

  const titleKey = normalizePaperTitle(title)
  if (!titleKey)
    return null
  const rows = handle.db.select({ id: papers.id, title: papers.title, doi: papers.doi }).from(papers).all()
  const candidate = rows.find(row => normalizePaperTitle(row.title) === titleKey && doiCompatible(doi, row.doi))
  return candidate?.id ?? null
}

/**
 * @description 判重索引中的候选论文。
 */
export interface DuplicateCandidate {
  /**
   * 论文 id。
   */
  id: string
  /**
   * 论文标题。
   */
  title: string
  /**
   * 论文 DOI。
   */
  doi: string | null
}

/**
 * @description 判重命中的匹配来源：doi=DOI 精确命中，title=标题兜底命中。
 */
export type DuplicateMatchSource = 'doi' | 'title'

/**
 * @description 判重命中结果。
 */
export interface DuplicateMatch {
  /**
   * 命中论文 id。
   */
  id: string
  /**
   * 匹配来源。
   */
  match: DuplicateMatchSource
}

/**
 * @description 库内论文判重索引：规范化标题与规范化 DOI 双桶 + 各 id 的桶键反查，摊销批量条目逐条查库的成本。
 */
export interface DuplicateIndex {
  /**
   * 按 DOI 优先、标题兜底匹配库内论文；语义与 findDuplicate 一致并附匹配来源。
   */
  match: (doi: string | null | undefined, title: unknown) => DuplicateMatch | null
  /**
   * 写入或更新单条候选（id 已在索引中时先移出旧桶再入新桶）。
   */
  add: (candidate: DuplicateCandidate) => void
}

/**
 * @description 索引内部状态：双桶候选与 id → 桶键反查。
 */
interface IndexState {
  byTitle: Map<string, DuplicateCandidate[]>
  byDoi: Map<string, DuplicateCandidate[]>
  keysById: Map<string, { titleKey: string, doiKey: string }>
}

/**
 * @description 把候选移出索引现有桶（无记录则跳过）。
 * @param index 索引状态。
 * @param id 候选论文 id。
 */
function removeCandidate(index: IndexState, id: string): void {
  const previous = index.keysById.get(id)
  if (!previous)
    return
  for (const [bucket, key] of [
    [index.byTitle, previous.titleKey],
    [index.byDoi, previous.doiKey],
  ] as const) {
    if (!key)
      continue
    const rest = bucket.get(key)?.filter(item => item.id !== id) ?? []
    if (rest.length)
      bucket.set(key, rest)
    else bucket.delete(key)
  }
  index.keysById.delete(id)
}

/**
 * @description 把候选写入索引双桶并登记桶键。
 * @param index 索引状态。
 * @param candidate 候选论文。
 */
function insertCandidate(index: IndexState, candidate: DuplicateCandidate): void {
  const titleKey = normalizePaperTitle(candidate.title)
  if (titleKey) {
    const bucket = index.byTitle.get(titleKey) ?? []
    bucket.push(candidate)
    index.byTitle.set(titleKey, bucket)
  }
  const doiKey = normalizeDoi(candidate.doi ?? '').toLowerCase()
  if (doiKey) {
    const bucket = index.byDoi.get(doiKey) ?? []
    bucket.push(candidate)
    index.byDoi.set(doiKey, bucket)
  }
  index.keysById.set(candidate.id, { titleKey, doiKey })
}

/**
 * @description 以库内现有论文建立判重索引。
 * @param core 存储上下文。
 * @returns 判重索引。
 */
export function createDuplicateIndex(core: Core): DuplicateIndex {
  const index: IndexState = {
    byTitle: new Map(),
    byDoi: new Map(),
    keysById: new Map(),
  }
  for (const paper of allPapers(core.handle) as Array<{
    id: string
    title?: string
    doi?: string | null
  }>) {
    insertCandidate(index, {
      id: paper.id,
      title: String(paper.title ?? ''),
      doi: paper.doi ?? null,
    })
  }
  return {
    match: (doi, title) => {
      const doiKey = normalizeDoi(doi ?? '').toLowerCase()
      if (doiKey) {
        const hit = index.byDoi.get(doiKey)?.[0]
        if (hit)
          return { id: hit.id, match: 'doi' }
      }
      const titleKey = normalizePaperTitle(title)
      if (!titleKey)
        return null
      const candidate = index.byTitle.get(titleKey)?.find(item => doiCompatible(doi, item.doi))
      return candidate
        ? { id: candidate.id, match: 'title' }
        : null
    },
    add: (candidate) => {
      removeCandidate(index, candidate.id)
      insertCandidate(index, candidate)
    },
  }
}
