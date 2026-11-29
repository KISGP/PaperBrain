import type { DbHandle, Json } from '../../../infra/db/client'
// 期刊/出处字典域：纯库内聚合（无预置种子），写入点按名字 upsert，行含引用计数供下拉排序。
import { eq, sql } from 'drizzle-orm'
import { newId, nowTs } from '../../../infra/db/client'
import { venues } from '../../../infra/db/drizzle'

/**
 * @description 全部 venue + 引用论文数（下拉按频次排序用）。
 */
export function allVenues(handle: DbHandle): Json[] {
  return handle.db
    .select({
      id: venues.id,
      name: venues.name,
      createdAt: venues.createdAt,
      count: sql<number>`(select count(*) from papers pp where pp.venue_id = ${venues.id})`,
    })
    .from(venues)
    .all()
}

/**
 * @description 按精确名字查 venue 行（写入点先查后插）。
 */
function venueByName(handle: DbHandle, name: string): Json | null {
  return (
    handle.db
      .select({ id: venues.id, name: venues.name })
      .from(venues)
      .where(eq(venues.name, name))
      .get() ?? null
  )
}

/**
 * @description 按名字取 venue id，不存在则建行；空名字返回 null（= 无出处）。唯一约束兜底并发重复。
 */
export function ensureVenue(handle: DbHandle, rawName: string): string | null {
  const name = rawName.trim()
  if (!name)
    return null
  const existing = venueByName(handle, name)
  if (existing)
    return String(existing.id)
  const id = newId()
  handle.db
    .insert(venues)
    .values({
      id,
      name,
      createdAt: nowTs(),
    })
    .run()
  return id
}

/**
 * @description 全部 venue id → name 映射（payload 组装解析名用，一次查询）。
 */
export function venueNameMap(handle: DbHandle): Map<string, string> {
  const rows = handle.db
    .select({ id: venues.id, name: venues.name })
    .from(venues)
    .all()
  return new Map(rows.map(r => [r.id, r.name]))
}
