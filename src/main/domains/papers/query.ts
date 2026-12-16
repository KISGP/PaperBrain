/**
 * @description 论文窗口查询：筛选与排序在主进程完成，排序后的 id 序按（查询键, 数据版本）缓存，窗口请求只切片取行。
 */

import { allTags, groupMemberIds, paperIdsByActivity, papersByIds, paperSortRows, pinnedPaperIds, tagMemberIds } from '@main/domains/papers/repos/papers'
import { type DbHandle, type Json } from '@main/infra/db/client'
import { papersVersion } from '@main/infra/papersVersion'
import { buildTagIndex, sortPapers } from '@shared/lib/paperOrder'
import { tagSubtreeIds } from '@shared/lib/tagTree'
import {
  type BulkPaperSpec,
  type Paper,
  type PaperFilter,
  type PaperLocateQuery,
  type PaperPage,
  type PaperQuery,
  type Tag,
} from '@shared/types'

/**
 * @description 排序 id 序缓存条数上限（条目只存 id 序，行数据按窗口现取）。
 */
const CACHE_LIMIT = 6

interface OrderEntry {
  version: number
  ids: string[]
}

const orderCache = new Map<string, OrderEntry>()

/**
 * @description 归一化筛选条件：空串与空白视为未设置。
 * @param filter 原始筛选条件。
 * @returns 归一后的筛选条件（无任何条件时四个键均为 null）。
 */
function normalizeFilter(filter?: PaperFilter | null): Required<PaperFilter> {
  const f = filter ?? {}
  return {
    groupId: f.groupId || null,
    tagId: f.tagId || null,
    excludeGroupId: f.excludeGroupId || null,
    text: f.text?.trim() || null,
  }
}

/**
 * @description 由筛选条件构建 id 判定函数（分组 / 标签子树 / 排除分组为交集）。
 * @param handle 数据库句柄。
 * @param filter 已归一化的筛选条件。
 * @returns id → 是否保留。
 */
function filterPredicate(
  handle: DbHandle,
  filter: Required<PaperFilter>,
): (id: string) => boolean {
  const clauses: Array<(id: string) => boolean> = []
  if (filter.groupId) {
    const members = new Set(groupMemberIds(handle, filter.groupId))
    clauses.push(id => members.has(id))
  }
  if (filter.tagId) {
    const tags = allTags(handle) as unknown as Tag[]
    const subtree = [
      ...tagSubtreeIds(tags, filter.tagId),
    ]
    const members = new Set(tagMemberIds(handle, subtree))
    clauses.push(id => members.has(id))
  }
  if (filter.excludeGroupId) {
    const excluded = new Set(groupMemberIds(handle, filter.excludeGroupId))
    clauses.push(id => !excluded.has(id))
  }
  if (!clauses.length)
    return () => true
  return id => clauses.every(c => c(id))
}

/**
 * @description 解析查询对应的完整 id 序（含筛选与排序），命中同版本缓存时直接复用。
 * @param handle 数据库句柄。
 * @param query 窗口查询条件。
 * @returns 排序后的全量 id 数组。
 * @remarks 缓存键含排序列、方向与筛选条件；版本由 papers 域写路径递增，进度等非排序写入不失效。
 */
export function resolveIds(handle: DbHandle, query: PaperQuery): string[] {
  const filter = normalizeFilter(query.filter)
  const referenceSearch = !query.sort && !!filter.text && query.referenceSearch === true
  const key = JSON.stringify([
    query.sort,
    query.dir,
    filter,
    referenceSearch,
  ])
  const version = papersVersion()
  const hit = orderCache.get(key)
  if (hit && hit.version === version)
    return hit.ids

  const keep = filterPredicate(handle, filter)
  let ids: string[]
  if (query.sort) {
    const index = query.sort === 'tags'
      ? buildTagIndex(allTags(handle) as unknown as Tag[])
      : new Map<string, Tag>()
    const rows = paperSortRows(handle, query.sort, filter.text).filter(r => keep(r.id))
    ids = sortPapers(rows, query.sort, query.dir, index).map(r => r.id)
  }
  else {
    ids = paperIdsByActivity(handle, filter.text, referenceSearch).filter(keep)
  }
  const pinnedIds = new Set(pinnedPaperIds(handle))
  if (pinnedIds.size) {
    const pinned: string[] = []
    const unpinned: string[] = []
    for (const id of ids) {
      (pinnedIds.has(id)
        ? pinned
        : unpinned).push(id)
    }
    ids = [
      ...pinned,
      ...unpinned,
    ]
  }

  orderCache.set(key, { version, ids })
  if (orderCache.size > CACHE_LIMIT) {
    const oldest = orderCache.keys().next().value
    if (oldest !== undefined)
      orderCache.delete(oldest)
  }
  return ids
}

/**
 * @description 取一个窗口区段：全库（筛选后）总数 + [offset, offset+limit) 的行。
 * @param handle 数据库句柄。
 * @param query 窗口查询条件（offset/limit 越界按 0 与 1000 收敛）。
 * @returns 窗口结果。
 */
export function queryPaperPage(handle: DbHandle, query: PaperQuery): PaperPage {
  const ids = resolveIds(handle, query)
  const offset = Math.max(0, Math.trunc(Number(query.offset)) || 0)
  const limit = Math.max(1, Math.min(1000, Math.trunc(Number(query.limit)) || 200))
  const slice = ids.slice(offset, offset + limit)
  return {
    rows: papersByIds(handle, slice) as unknown as Paper[],
    total: ids.length,
  }
}

/**
 * @description 求论文在窗口查询排序下的全局行号（与窗口切片同源 id 序）。
 * @param handle 数据库句柄。
 * @param query 定位条件（排序列/方向/筛选 + 论文 id）。
 * @returns 全局行号；论文不在筛选结果内时为 null。
 */
export function locatePaper(handle: DbHandle, query: PaperLocateQuery): number | null {
  const index = resolveIds(handle, {
    offset: 0,
    limit: 0,
    sort: query.sort,
    dir: query.dir,
    filter: query.filter ?? null,
  }).indexOf(query.paperId)
  return index === -1
    ? null
    : index
}

/**
 * @description 论文定位查询的原始参数转内部形态：排序/筛选复用窗口查询的归一。
 * @param args 渲染层传入的命令参数包。
 * @returns 定位条件。
 */
export function normalizePaperLocate(args: Json): PaperLocateQuery {
  const q = normalizePaperQuery(args)
  return {
    sort: q.sort,
    dir: q.dir,
    filter: q.filter,
    paperId: String(args.paperId ?? ''),
  }
}

/**
 * @description 解析批量操作的目标 id（显式 id 优先，否则按筛选结果），再去掉排除 id。
 * @param handle 数据库句柄。
 * @param spec 显式 id、筛选条件与排除 id。
 * @returns 去重后的目标 id 数组。
 */
export function resolveBulkIds(handle: DbHandle, spec: BulkPaperSpec): string[] {
  const excluded = new Set(spec.excludeIds ?? [])
  const base = spec.ids?.length
    ? spec.ids
    : resolveIds(handle, {
        offset: 0,
        limit: 0,
        sort: null,
        dir: 'asc',
        filter: spec.filter ?? null,
      })
  return [
    ...new Set(base.filter(id => !excluded.has(id))),
  ]
}

/**
 * @description 论文窗口查询的原始参数转内部形态：排序列与方向按值域收敛，其余交给查询层归一。
 * @param args 渲染层传入的命令参数包。
 * @returns 查询条件。
 */
export function normalizePaperQuery(args: Json): PaperQuery {
  const sortRaw = String(args.sort ?? '')
  const sortKeys = [
    'title',
    'authors',
    'year',
    'venue',
    'tags',
    'addedAt',
    'lastReadAt',
  ]
  const filter = args.filter && typeof args.filter === 'object'
    ? (args.filter as PaperFilter)
    : null
  return {
    offset: Number(args.offset) || 0,
    referenceSearch: args.referenceSearch === true,
    limit: Number(args.limit) || 200,
    sort: sortKeys.includes(sortRaw)
      ? (sortRaw as PaperQuery['sort'])
      : null,
    dir: args.dir === 'desc'
      ? 'desc'
      : 'asc',
    filter,
  }
}
