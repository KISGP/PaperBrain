/**
 * @description 期刊/出处字典域：纯库内聚合（无预置种子），写入点按名字 upsert，行含引用计数供下拉排序。
 */

import { pruneZeroRefTags } from '@main/domains/papers/repos/tagPrune'
import { type DbHandle, type Json, newId, nowTs } from '@main/infra/db/client'
import { papers, venueEasyScholar, venueEasyScholarFailures, venues, venueTags } from '@main/infra/db/drizzle'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { and, eq, ne, sql } from 'drizzle-orm'

/**
 * @description 全部 venue + 引用论文数（下拉按频次排序用）。
 */
export function allVenues(handle: DbHandle): Json[] {
  return handle.db
    .select({
      id: venues.id,
      name: venues.name,
      createdAt: venues.createdAt,
      // 子查询列引用写死限定名：sql 模板插值列只渲染裸 "id"，会被内层 pp.id 遮蔽恒得 0
      count: sql<number>`(select count(*) from papers pp where pp.venue_id = venues.id)`,
    })
    .from(venues)
    .all()
}

/**
 * @description 按名字查 venue 行（写入点先查后插）：折大小写匹配，防止仅大小写差异的近重复条目。
 */
function venueByName(handle: DbHandle, name: string): Json | null {
  return (
    handle.db
      .select({ id: venues.id, name: venues.name })
      .from(venues)
      .where(sql`lower(${venues.name}) = ${name.toLowerCase()}`)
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

/**
 * @description 出处改名或并入：目标名不存在时仅改源条目名；已存在时把引用论文重指到目标条目并删除源条目。
 * @param handle 库句柄。
 * @param sourceId 源 venue id。
 * @param targetName 目标名（trim 后须非空）。
 * @returns merged=是否并入（目标已存在），referrerIds=引用源条目的论文 id（改名与并入都返回，供全文索引置脏）。
 * @remarks 名字折大小写与既有条目比对且排除源自身（仅大小写差异的目标按纯改名走，不得删源自并）；
 * 论文重指、用户标签合并与删源单事务执行，删除指标快照后顺带清理零引用标签；源名未变化时不产生任何写入。
 */
export function renameVenue(
  handle: DbHandle,
  sourceId: string,
  targetName: string,
): { merged: boolean, referrerIds: string[] } {
  const name = targetName.trim()
  if (!name)
    throw new Error('出处名不能为空')
  const source = handle.db
    .select({ id: venues.id, name: venues.name })
    .from(venues)
    .where(eq(venues.id, sourceId))
    .get()
  if (!source)
    throw new Error('出处不存在')
  if (name === String(source.name))
    return { merged: false, referrerIds: [] }
  const referrerIds = handle.db
    .select({ id: papers.id })
    .from(papers)
    .where(eq(papers.venueId, sourceId))
    .all()
    .map(r => String(r.id))
  let merged = false
  handle.db.transaction((tx) => {
    const target = tx
      .select({ id: venues.id })
      .from(venues)
      .where(and(sql`lower(${venues.name}) = ${name.toLowerCase()}`, ne(venues.id, sourceId)))
      .get()
    if (!target) {
      if (source.name.toLowerCase() === name.toLowerCase()) {
        tx.update(venueEasyScholar).set({ publicationName: name, updatedAt: sql`updated_at` }).where(and(eq(venueEasyScholar.venueId, sourceId), eq(venueEasyScholar.publicationName, source.name))).run()
        tx.update(venueEasyScholarFailures).set({ publicationName: name }).where(and(eq(venueEasyScholarFailures.venueId, sourceId), eq(venueEasyScholarFailures.publicationName, source.name))).run()
      }
      else {
        tx.delete(venueEasyScholar).where(eq(venueEasyScholar.venueId, sourceId)).run()
        tx.delete(venueEasyScholarFailures).where(eq(venueEasyScholarFailures.venueId, sourceId)).run()
        pruneZeroRefTags(tx)
      }
      tx.update(venues).set({ name }).where(eq(venues.id, sourceId)).run()
      return
    }
    merged = true
    tx.insert(venueTags).select(tx.select({
      venueId: sql<string>`${target.id}`.as('venue_id'),
      tagId: venueTags.tagId,
    }).from(venueTags).where(eq(venueTags.venueId, sourceId))).onConflictDoNothing().run()
    tx.update(papers).set({
      venueId: String(target.id),
    }).where(eq(papers.venueId, sourceId)).run()
    tx.delete(venues).where(eq(venues.id, sourceId)).run()
    pruneZeroRefTags(tx)
  })
  bumpPapersVersion()
  return { merged, referrerIds }
}

/**
 * @description 删除零引用出处条目；仍被论文引用时抛错。
 * @param handle 库句柄。
 * @param id venue id。
 * @returns 是否实际删除了行。
 * @remarks 随出处清除标签绑定与指标快照，并清理因此零引用的标签。
 */
export function deleteVenue(handle: DbHandle, id: string): boolean {
  const refCount = handle.db
    .select({ n: sql<number>`count(*)` })
    .from(papers)
    .where(eq(papers.venueId, id))
    .get()
    ?.n ?? 0
  if (Number(refCount) > 0)
    throw new Error(`该出处仍被 ${Number(refCount)} 篇论文引用，不能删除`)
  return handle.db.transaction((tx) => {
    const removed = tx.delete(venues).where(eq(venues.id, id)).run().changes > 0
    if (removed)
      pruneZeroRefTags(tx)
    return removed
  })
}
