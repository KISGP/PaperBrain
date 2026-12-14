/**
 * @description search 域存储：检索结果缓存（IPC / agent 聊天搜索 / MCP 工具共用一层）。
 * 键 = 源 + 词 + 筛选快照 + 游标 + 每页条数，一行 = 一个 SearchPage，同键覆盖。
 */

import { type SearchPage } from '@main/domains/search/net/types'
import { type DbHandle } from '@main/infra/db/client'
import { searchCache } from '@main/infra/db/drizzle'
import { and, count, eq, gte, lt } from 'drizzle-orm'
import log from 'electron-log/main'

const reposLog = log.scope('search-cache')

/**
 * @description 缓存键：与请求身份一一对应（筛选为 filtersKey 归一化快照串）。
 */
export interface SearchCacheKey {
  source: string
  query: string
  filters: string
  cursor: string
  perPage: number
}

/**
 * @description 缓存命中：同键整页结果；写入时间早于 cutoffMs 的条目视为过期不命中。
 * @param handle 搜索缓存数据库句柄。
 * @param key 查询身份对应的缓存键。
 * @param cutoffMs 过期判定截止毫秒时间戳。
 * @returns 命中返回整页；未命中、过期或条目损坏返回 null（损坏降级记日志）。
 */
export function cacheGet(handle: DbHandle, key: SearchCacheKey, cutoffMs: number): SearchPage | null {
  const row = handle.db
    .select({ items: searchCache.items, hasMore: searchCache.hasMore, next: searchCache.next })
    .from(searchCache)
    .where(
      and(
        eq(searchCache.source, key.source),
        eq(searchCache.query, key.query),
        eq(searchCache.filters, key.filters),
        eq(searchCache.cursor, key.cursor),
        eq(searchCache.perPage, key.perPage),
        gte(searchCache.fetchedAt, cutoffMs),
      ),
    )
    .get()
  if (!row)
    return null
  try {
    return {
      source: key.source,
      items: JSON.parse(row.items) as SearchPage['items'],
      has_more: row.hasMore !== 0,
      next: row.next ?? null,
    }
  }
  catch (err) {
    reposLog.warn(`搜索缓存条目损坏，按未命中处理: source=${key.source} query=${key.query}: ${String((err as Error)?.message ?? err)}`)
    return null
  }
}

/**
 * @description 缓存写入：同键覆盖（ON CONFLICT 语义）；调用方仅在源检索成功后调用。
 */
export function cacheSet(
  handle: DbHandle,
  key: SearchCacheKey,
  page: Pick<SearchPage, 'items' | 'has_more' | 'next'>,
): void {
  const values = {
    source: key.source,
    query: key.query,
    filters: key.filters,
    cursor: key.cursor,
    perPage: key.perPage,
    items: JSON.stringify(page.items),
    hasMore: page.has_more ? 1 : 0,
    next: page.next ?? null,
    fetchedAt: Date.now(),
  }
  handle.db
    .insert(searchCache)
    .values(values)
    .onConflictDoUpdate({
      target: [
        searchCache.source,
        searchCache.query,
        searchCache.filters,
        searchCache.cursor,
        searchCache.perPage,
      ],
      set: {
        items: values.items,
        hasMore: values.hasMore,
        next: values.next,
        fetchedAt: values.fetchedAt,
      },
    })
    .run()
}

const nextPurge = new WeakMap<DbHandle, number>()

/**
 * @description 按库在访问时每小时至多清扫一次过期缓存。
 */
export function cachePurgeExpired(handle: DbHandle, cutoffMs: number): void {
  const now = Date.now()
  if (now < (nextPurge.get(handle) ?? 0))
    return
  handle.db.delete(searchCache).where(lt(searchCache.fetchedAt, cutoffMs)).run()
  nextPurge.set(handle, now + 3_600_000)
}

/**
 * @description 缓存条数（设置页清理区展示）。
 */
export function cacheCount(handle: DbHandle): number {
  const r = handle.db.select({
    n: count(),
  }).from(searchCache).get()
  return r?.n ?? 0
}

/**
 * @description 清空缓存（设置页清理按钮）。
 */
export function cacheClear(handle: DbHandle): void {
  handle.db.delete(searchCache).run()
}
