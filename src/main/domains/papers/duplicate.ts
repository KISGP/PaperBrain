import { type Core } from '@main/infra/core'
import { type DbHandle } from '@main/infra/db/client'
import { items, papers } from '@main/infra/db/drizzle'
import { normalizeDoiKey, normalizePaperTitle } from '@shared/lib/paperDuplicateKeys'
import { and, eq, type SQL, sql } from 'drizzle-orm'

/**
 * @description 为单篇查重和批量建索引提供相同的候选范围及排序。
 * @param handle 数据库句柄。
 * @param condition 单篇判重时的候选筛选条件。
 * @returns 只选取判重所需字段的查询。
 */
function candidateQuery(handle: DbHandle, condition?: SQL) {
  return handle.db
    .select({ id: papers.id, title: papers.title, doi: papers.doi })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .where(and(eq(items.type, 'paper'), condition))
    // 同一毫秒内新增的论文按写入顺序排列，与批量索引的追加顺序一致。
    .orderBy(items.createdAt, sql`${items}.rowid`)
}

/**
 * @description 优先精确匹配 DOI，标题兜底时跳过双方 DOI 均有效且不同的候选。
 * @param doi 原始 DOI。
 * @param title 原始标题。
 * @param byDoi 按 DOI 键取首条候选。
 * @param byTitle 按标题键取同名候选。
 * @returns 命中的论文及匹配来源，未命中返回 null。
 */
function matchDuplicate(
  doi: string | null | undefined,
  title: unknown,
  byDoi: (key: string) => DuplicateCandidate | undefined,
  byTitle: (key: string) => DuplicateCandidate[] | undefined,
): DuplicateMatch | null {
  const doiKey = normalizeDoiKey(doi)
  const exact = doiKey
    ? byDoi(doiKey)
    : undefined
  if (exact)
    return { id: exact.id, match: 'doi' }

  const titleKey = normalizePaperTitle(title)
  if (!titleKey)
    return null
  const candidate = byTitle(titleKey)?.find((item) => {
    const other = normalizeDoiKey(item.doi)
    return !doiKey || !other || other === doiKey
  })
  return candidate
    ? { id: candidate.id, match: 'title' }
    : null
}

/**
 * @description 按 DOI 优先、标题兜底查找重复论文。
 * @param handle 数据库句柄。
 * @param doi 原始 DOI。
 * @param title 论文标题。
 * @returns 命中论文 id；未命中返回 null。
 */
export function findDuplicate(handle: DbHandle, doi?: string | null, title?: string | null): string | null {
  return matchDuplicate(
    doi,
    title,
    key => candidateQuery(handle, sql`doi_key(${papers.doi}) = ${key}`).limit(1).get(),
    key => candidateQuery(handle, sql`paper_title_key(${papers.title}) = ${key}`).all(),
  )?.id ?? null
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
  title: string | null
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
   * 匹配库内论文并附匹配来源。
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
  byTitle: Map<string, IndexedCandidate[]>
  byDoi: Map<string, IndexedCandidate[]>
  byId: Map<string, IndexedCandidate>
}

interface IndexedCandidate extends DuplicateCandidate {
  // 更新元数据时保留首次入库顺序，避免同名候选的优先级变化。
  order: number
  titleKey: string
  doiKey: string
}

/**
 * @description 把候选写入索引双桶并登记桶键。
 * @param index 索引状态。
 * @param candidate 候选论文。
 */
function insertCandidate(index: IndexState, candidate: DuplicateCandidate): void {
  const previous = index.byId.get(candidate.id)
  const entry = {
    ...candidate,
    order: previous?.order ?? index.byId.size,
    titleKey: normalizePaperTitle(candidate.title),
    doiKey: normalizeDoiKey(candidate.doi),
  }
  for (const [buckets, field] of [
    [index.byTitle, 'titleKey'],
    [index.byDoi, 'doiKey'],
  ] as const) {
    const oldKey = previous?.[field]
    if (oldKey) {
      const rest = buckets.get(oldKey)?.filter(item => item !== previous) ?? []
      if (rest.length)
        buckets.set(oldKey, rest)
      else buckets.delete(oldKey)
    }
    const key = entry[field]
    if (!key)
      continue
    const bucket = buckets.get(key) ?? []
    bucket.push(entry)
    if (previous)
      bucket.sort((a, b) => a.order - b.order)
    buckets.set(key, bucket)
  }
  index.byId.set(candidate.id, entry)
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
    byId: new Map(),
  }
  for (const paper of candidateQuery(core.handle).all())
    insertCandidate(index, paper)
  return {
    match: (doi, title) => matchDuplicate(
      doi,
      title,
      key => index.byDoi.get(key)?.[0],
      key => index.byTitle.get(key),
    ),
    add: candidate => insertCandidate(index, candidate),
  }
}
