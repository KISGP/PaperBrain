/**
 * @description 分组域：名义集合字典 + item_groups 成员联结（模式与标签字典同构）。
 */

import type { DbHandle, Json } from '@main/infra/db/client'
import { newId, nowTs } from '@main/infra/db/client'
import { groups, itemGroups } from '@main/infra/db/drizzle'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { and, eq, sql } from 'drizzle-orm'

/**
 * @description 全部分组，按 sortOrder 升序、同序再按名称（成员计数由渲染层从 papers[].groupIds 派生）。
 */
export function allGroups(handle: DbHandle): Json[] {
  return handle.db
    .select({
      id: groups.id,
      name: groups.name,
      createdAt: groups.createdAt,
      sortOrder: groups.sortOrder,
    })
    .from(groups)
    .orderBy(groups.sortOrder, groups.name)
    .all()
}

/**
 * @description 按分组 id 取行；不存在返回 null。
 */
function getGroup(handle: DbHandle, id: string): Json | null {
  const r = handle.db
    .select({ id: groups.id, name: groups.name, createdAt: groups.createdAt })
    .from(groups)
    .where(eq(groups.id, id))
    .get()
  return r ?? null
}

/**
 * @description 该条目所属分组 id（按加入顺序）。
 */
export function groupIdsOf(handle: DbHandle, itemId: string): string[] {
  return handle.db
    .select({ groupId: itemGroups.groupId })
    .from(itemGroups)
    .where(eq(itemGroups.itemId, itemId))
    .orderBy(sql`rowid`)
    .all()
    .map(r => r.groupId)
}

/**
 * @description 新建分组；名称唯一约束冲突直接抛错由调用方提示。排到当前末尾（max sortOrder + 1）。
 */
export function insertGroup(handle: DbHandle, name: string): Json {
  const id = newId()
  const created = nowTs()
  const maxRow = handle.db
    .select({ m: sql<number>`coalesce(max(${groups.sortOrder}), -1)` })
    .from(groups)
    .get()
  const sortOrder = (maxRow?.m ?? -1) + 1
  handle.db
    .insert(groups)
    .values({
      id,
      name,
      createdAt: created,
      sortOrder,
    })
    .run()
  bumpPapersVersion()
  return {
    id,
    name,
    createdAt: created,
    sortOrder,
  }
}

/**
 * @description 分组改名并返回更新行（唯一名冲突由 UNIQUE 索引抛错）；不存在返回 null。
 */
export function renameGroup(handle: DbHandle, id: string, name: string): Json | null {
  handle.db
    .update(groups)
    .set({ name })
    .where(eq(groups.id, id))
    .run()
  bumpPapersVersion()
  return getGroup(handle, id)
}

/**
 * @description 删分组（item_groups 成员行经 ON DELETE CASCADE 连带清除；成员条目不受影响）。
 */
export function deleteGroup(handle: DbHandle, id: string): boolean {
  const gone = handle.db.delete(groups).where(eq(groups.id, id)).run().changes > 0
  if (gone)
    bumpPapersVersion()
  return gone
}

/**
 * @description 批量进组：已存在的成员关系跳过；group 外 id 报错。
 */
export function addToGroup(handle: DbHandle, groupId: string, itemIds: string[]): void {
  handle.db.transaction((tx) => {
    if (!tx.select({ id: groups.id }).from(groups).where(eq(groups.id, groupId)).get()) {
      throw new Error(`分组不存在: ${groupId}`)
    }
    for (const itemId of itemIds) {
      tx.insert(itemGroups)
        .values({ itemId, groupId })
        .onConflictDoNothing()
        .run()
    }
  })
  bumpPapersVersion()
}

/**
 * @description 把单个条目移出分组。
 */
export function removeFromGroup(handle: DbHandle, groupId: string, itemId: string): void {
  handle.db
    .delete(itemGroups)
    .where(and(eq(itemGroups.groupId, groupId), eq(itemGroups.itemId, itemId)))
    .run()
  bumpPapersVersion()
}

/**
 * @description 按传入 id 顺序重写 sortOrder（0..n-1），未列出的分组保持原值排在其后由调用方保证传入全集。
 */
export function reorderGroups(handle: DbHandle, ids: string[]): void {
  handle.db.transaction((tx) => {
    ids.forEach((id, i) => {
      tx.update(groups).set({ sortOrder: i }).where(eq(groups.id, id)).run()
    })
  })
  bumpPapersVersion()
}
