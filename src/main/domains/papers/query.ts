/**
 * @description 论文窗口查询：筛选与排序在主进程完成，排序后的 id 序按（查询键, 数据版本）缓存，窗口请求只切片取行。
 */

import { allTags, groupMemberIds, matchingPaperIds, papersByIds, paperSortRows, pinnedPaperIds, sortedActivityIds, tagMemberIds } from '@main/domains/papers/repos/papers'
import { readingDurationVersion } from '@main/domains/papers/repos/reading'
import { type DbHandle, type Json } from '@main/infra/db/client'
import { papersVersion } from '@main/infra/papersVersion'
import { isRecord } from '@main/infra/records'
import { buildTagIndex, isPaperSortKey, sortPapers } from '@shared/lib/paperOrder'
import { tagSubtreeIds } from '@shared/lib/tagTree'
import {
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

type FilteredQuery<T> = T & { filter: Required<PaperFilter> }

interface LibraryOrders {
  version: number
  orders: Map<string, { ids: string[], durationVersion: number }>
  pinned: Set<string>
  activity?: string[]
  tags?: Tag[]
}

const ordersByLibrary = new WeakMap<DbHandle, LibraryOrders>()

/**
 * @description 同一文库的窗口、定位和全选共用当前版本的排序数据，版本变化时整体失效。
 */
function libraryOrders(handle: DbHandle): LibraryOrders {
  const version = papersVersion()
  const cached = ordersByLibrary.get(handle)
  if (cached?.version === version)
    return cached
  const next: LibraryOrders = {
    version,
    orders: new Map(),
    pinned: new Set(pinnedPaperIds(handle)),
  }
  ordersByLibrary.set(handle, next)
  return next
}

/**
 * @description 归一化筛选条件：空串与空白视为未设置。
 * @param filter 原始筛选条件。
 * @returns 归一后的筛选条件（无任何条件时四个键均为 null）。
 */
function normalizeFilter(filter: unknown): Required<PaperFilter> {
  const f = filter ?? {}
  if (!isRecord(f))
    throw new TypeError('论文筛选条件无效。')
  const fields: Required<PaperFilter> = {
    groupId: null,
    tagId: null,
    excludeGroupId: null,
    text: null,
  }
  for (const [key, value] of Object.entries(f)) {
    if (!Object.hasOwn(fields, key) || (value != null && typeof value !== 'string')) {
      throw new TypeError('论文筛选字段无效。')
    }
    if (typeof value === 'string')
      fields[key as keyof PaperFilter] = value || null
  }
  fields.text = fields.text?.trim() || null
  return fields
}

/**
 * @description 由筛选条件构建 id 判定函数（分组 / 标签子树 / 排除分组为交集）。
 * @param handle 数据库句柄。
 * @param filter 已归一化的筛选条件。
 * @param cache 当前文库版本的排序数据。
 * @returns 有成员筛选条件时返回判定函数，否则返回 null。
 */
function filterPredicate(
  handle: DbHandle,
  filter: Required<PaperFilter>,
  cache: LibraryOrders,
): ((id: string) => boolean) | null {
  const clauses: Array<(id: string) => boolean> = []
  if (filter.groupId) {
    const members = new Set(groupMemberIds(handle, filter.groupId))
    clauses.push(id => members.has(id))
  }
  if (filter.tagId) {
    const tags = cache.tags ??= allTags(handle)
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
    return null
  return id => clauses.every(c => c(id))
}

/**
 * @description 解析查询对应的完整 id 序（含筛选与排序），命中同版本缓存时直接复用。
 * @param handle 数据库句柄。
 * @param query 窗口查询条件。
 * @returns 排序后的全量 id 数组。
 * @remarks 缓存键含排序列、方向与筛选条件；版本由 papers 域写路径递增，进度等非排序写入不失效。
 */
function resolveIds(handle: DbHandle, query: FilteredQuery<Omit<PaperQuery, 'offset' | 'limit'>>): string[] {
  const filter = query.filter
  const referenceSearch = !query.sort && !!filter.text && query.referenceSearch === true
  const key = JSON.stringify([
    query.sort,
    query.sort && query.dir,
    filter,
    referenceSearch,
  ])
  const cache = libraryOrders(handle)
  const hit = cache.orders.get(key)
  const durationVersion = query.sort === 'readingSeconds'
    ? readingDurationVersion()
    : 0
  if (hit?.durationVersion === durationVersion)
    return hit.ids

  const keep = filterPredicate(handle, filter, cache)
  let ids: string[]
  if (query.sort) {
    const index = query.sort === 'tags'
      ? buildTagIndex(cache.tags ??= allTags(handle))
      : new Map<string, Tag>()
    const rows = paperSortRows(handle, query.sort, filter.text)
    const selected = keep
      ? rows.filter(row => keep(row.id))
      : rows
    ids = sortPapers(selected, query.sort, query.dir, index).map(row => row.id)
  }
  else {
    const activity = cache.activity ??= sortedActivityIds(handle)
    const matches = filter.text
      ? matchingPaperIds(handle, filter.text, referenceSearch)
      : null
    ids = matches || keep
      ? activity.filter(id => (!matches || matches.has(id)) && (!keep || keep(id)))
      : activity
  }
  const pinnedIds = cache.pinned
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

  const orderCache = cache.orders
  orderCache.set(key, { ids, durationVersion })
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
export function queryPaperPage(handle: DbHandle, query: FilteredQuery<PaperQuery>): PaperPage {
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
export function locatePaper(handle: DbHandle, query: FilteredQuery<PaperLocateQuery>): number | null {
  const index = resolveIds(handle, query).indexOf(query.paperId)
  return index === -1
    ? null
    : index
}

/**
 * @description 论文定位查询的原始参数转内部形态：排序/筛选复用窗口查询的归一。
 * @param args 渲染层传入的命令参数包。
 * @returns 定位条件。
 */
export function normalizePaperLocate(args: Json): FilteredQuery<PaperLocateQuery> {
  const q = normalizePaperQuery(args)
  return {
    sort: q.sort,
    dir: q.dir,
    filter: q.filter,
    paperId: String(args.paperId ?? ''),
  }
}

/**
 * @description 校验批量操作的论文标识，拒绝缺失的排除列表。
 */
function checkedIds(value: unknown): string[] {
  if (!Array.isArray(value))
    throw new TypeError('批量操作的论文标识无效。')
  for (const id of value) {
    if (typeof id !== 'string' || !id.trim())
      throw new TypeError('批量操作的论文标识无效。')
  }
  return value as string[]
}

/**
 * @description 逐行选择只使用显式列表，全选必须明确提供筛选条件与排除列表。
 * @param handle 数据库句柄。
 * @param spec 来自主进程命令入口的选择范围。
 * @returns 去重后的目标论文标识。
 */
export function resolveBulkIds(handle: DbHandle, spec: unknown): string[] {
  if (!isRecord(spec))
    throw new TypeError('缺少批量操作范围。')
  if (spec.scope === 'ids') {
    const selected = new Set(checkedIds(spec.ids))
    return [...selected]
  }
  if (spec.scope !== 'filter' || spec.filter === undefined || 'ids' in spec)
    throw new TypeError('批量操作范围无效。')
  const excluded = new Set(checkedIds(spec.excludeIds))
  const filter = normalizeFilter(spec.filter)
  if (spec.filter !== null && !Object.values(filter).some(Boolean))
    throw new TypeError('全库选择必须显式传入空筛选条件。')
  const ids = resolveIds(handle, { sort: null, dir: 'asc', filter })
  return ids.filter(id => !excluded.has(id))
}

/**
 * @description 论文窗口查询的原始参数转内部形态：排序列与方向按值域收敛，其余交给查询层归一。
 * @param args 渲染层传入的命令参数包。
 * @returns 查询条件。
 */
export function normalizePaperQuery(args: Json): FilteredQuery<PaperQuery> {
  const filter = normalizeFilter(args.filter)
  return {
    offset: Number(args.offset) || 0,
    referenceSearch: args.referenceSearch === true,
    limit: Number(args.limit) || 200,
    sort: isPaperSortKey(args.sort)
      ? args.sort
      : null,
    dir: args.dir === 'desc'
      ? 'desc'
      : 'asc',
    filter,
  }
}
