/**
 * @description translate 域存储：块级翻译缓存（断点续翻）与每论文术语表。
 * 键结构对齐 pdf2zh cache.py：UNIQUE(引擎, 参数快照, 原文) ON CONFLICT REPLACE。
 */

import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { paperGlossary, translationCache } from '@main/infra/db/drizzle'
import { and, count, eq, gte, inArray, lt, type SQL } from 'drizzle-orm'

export interface CacheKey { engine: string, params: string }

/**
 * @description 缓存命中：同键原文已翻过返回译文；写入时间早于 cutoffMs 的条目视为过期不命中。
 * @param handle 翻译缓存数据库句柄。
 * @param key 引擎与参数快照组成的缓存键。
 * @param src 待查找的原文。
 * @param cutoffMs 过期判定截止毫秒时间戳（createdAt 文本毫秒串可直接比较）；null=不判过期。
 */
export function cacheGet(handle: DbHandle, key: CacheKey, src: string, cutoffMs: number | null): string | null {
  return cacheGetMany(handle, key, [src], cutoffMs).get(src) ?? null
}

/**
 * @description 按同一引擎、参数快照和有效期批量读取一组原文对应的译文。
 */
export function cacheGetMany(handle: DbHandle, key: CacheKey, sources: string[], cutoffMs: number | null): Map<string, string> {
  const conds: SQL<unknown>[] = [
    eq(translationCache.engine, key.engine),
    eq(translationCache.params, key.params),
    inArray(translationCache.src, sources),
  ]
  if (cutoffMs !== null)
    conds.push(gte(translationCache.createdAt, String(cutoffMs)))
  const rows = handle.db
    .select({ src: translationCache.src, tgt: translationCache.tgt })
    .from(translationCache)
    .where(and(...conds))
    .all()
  return new Map(rows.map(row => [row.src, row.tgt]))
}

const nextPurge = new WeakMap<DbHandle, number>()

/**
 * @description 按库在访问时每小时至多清扫一次过期缓存。
 */
export function cachePurgeExpired(handle: DbHandle, cutoffMs: number): void {
  const now = Date.now()
  if (now < (nextPurge.get(handle) ?? 0))
    return
  handle.db.delete(translationCache).where(lt(translationCache.createdAt, String(cutoffMs))).run()
  nextPurge.set(handle, now + 3_600_000)
}

/**
 * @description 缓存写入：同键覆盖（ON CONFLICT REPLACE 语义）。
 */
export function cacheSet(handle: DbHandle, key: CacheKey, src: string, tgt: string): void {
  handle.db
    .insert(translationCache)
    .values({
      id: newId(),
      engine: key.engine,
      params: key.params,
      src,
      tgt,
      createdAt: nowTs(),
    })
    .onConflictDoUpdate({
      target: [translationCache.engine, translationCache.params, translationCache.src],
      // 刷新写入时间：TTL 按 createdAt 判过期，冲突更新不刷新会让同键永久 miss
      set: {
        tgt,
        createdAt: nowTs(),
      },
    })
    .run()
}

/**
 * @description 缓存条数（设置页清理区展示）。
 */
export function cacheCount(handle: DbHandle): number {
  const r = handle.db.select({
    n: count(),
  }).from(translationCache).get()
  return r?.n ?? 0
}

/**
 * @description 清空缓存（设置页清理按钮）。
 */
export function cacheClear(handle: DbHandle): void {
  handle.db.delete(translationCache).run()
}

/**
 * @description 查询某论文已保存的术语表，供翻译时命中注入。
 */
export function glossaryList(handle: DbHandle, paperId: string): Array<{ src: string, tgt: string }> {
  return handle.db
    .select({ src: paperGlossary.src, tgt: paperGlossary.tgt })
    .from(paperGlossary)
    .where(eq(paperGlossary.paperId, paperId))
    .all()
}

/**
 * @description 术语表整体替换（事务清旧插新；挖掘产物按论文落库）。
 */
export function glossaryReplace(handle: DbHandle, paperId: string, entries: Array<{ src: string, tgt: string }>): void {
  handle.db.transaction(() => {
    handle.db.delete(paperGlossary).where(eq(paperGlossary.paperId, paperId)).run()
    for (const e of entries) {
      handle.db
        .insert(paperGlossary)
        .values({
          id: newId(),
          paperId,
          src: e.src,
          tgt: e.tgt,
          createdAt: nowTs(),
        })
        .run()
    }
  })
}

/**
 * @description 有术语表的论文数（设置页清理区展示）。
 */
export function glossaryPaperCount(handle: DbHandle): number {
  const r = handle.db.select({
    n: count(),
  }).from(paperGlossary).get()
  return r?.n ?? 0
}

/**
 * @description 清空全部术语表（设置页清理按钮；清后重翻会重新挖掘）。
 * @returns 实际删除的术语表行数。
 */
export function glossaryClear(handle: DbHandle): number {
  return handle.db.delete(paperGlossary).run().changes
}

/**
 * @description 删除论文联动：清其术语表行（删论文命令编排层调用）。
 */
export function glossaryDeleteByPaper(handle: DbHandle, paperId: string): void {
  handle.db.delete(paperGlossary).where(eq(paperGlossary.paperId, paperId)).run()
}
