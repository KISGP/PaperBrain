import type { DbHandle } from '../../infra/db/client'
// wordbook 域存储：词句收藏（单词/短语 + 释义，跨论文全局一本）。
import { desc, eq, sql } from 'drizzle-orm'
import { newId, nowTs } from '../../infra/db/client'
import { wordbook } from '../../infra/db/drizzle'

/**
 * @description 词句收藏条目（含毫秒时间戳字符串）。
 */
export interface WordbookRow {
  id: string
  text: string
  meaning: string
  createdAt: string | null
}

/** 列表硬上限:wordbook 无分页形态,防条目无界增长撑大载荷。 */
const LIST_LIMIT = 1000

/**
 * @description 词条列表，最新在前。
 * @param handle 数据库句柄。
 * @returns 按创建时间倒序的词条数组（最多 LIST_LIMIT 条）。
 */
export function list(handle: DbHandle): WordbookRow[] {
  return handle.db
    .select({
      id: wordbook.id,
      text: wordbook.text,
      meaning: wordbook.meaning,
      createdAt: wordbook.createdAt,
    })
    .from(wordbook)
    .orderBy(desc(wordbook.createdAt))
    .limit(LIST_LIMIT)
    .all()
}

/**
 * @description 是否已存在同名词条（trim 后忽略大小写比对）。
 * @param handle 数据库句柄。
 * @param text 待比对文本（调用方已 trim）。
 * @returns 存在返回 true。
 * @remarks 仅做 ASCII 大小写归一，不做词形还原。
 */
export function exists(handle: DbHandle, text: string): boolean {
  const row = handle.db
    .select({ id: wordbook.id })
    .from(wordbook)
    .where(sql`lower(${wordbook.text}) = lower(${text})`)
    .get()
  return !!row
}

/**
 * @description 新增一条词条。
 * @param handle 数据库句柄。
 * @param text 词或短语原文。
 * @param meaning 释义（可空串）。
 * @remarks 去重由调用方先用 exists 判定；本函数不做冲突处理。
 */
export function insert(handle: DbHandle, text: string, meaning: string): void {
  handle.db.insert(wordbook).values({
    id: newId(),
    text,
    meaning,
    createdAt: nowTs(),
  }).run()
}

/**
 * @description 更新某条释义。
 * @param handle 数据库句柄。
 * @param id 词条 id。
 * @param meaning 新释义。
 */
export function updateMeaning(handle: DbHandle, id: string, meaning: string): void {
  handle.db.update(wordbook).set({ meaning }).where(eq(wordbook.id, id)).run()
}

/**
 * @description 删除某条词条。
 * @param handle 数据库句柄。
 * @param id 词条 id。
 */
export function remove(handle: DbHandle, id: string): void {
  handle.db.delete(wordbook).where(eq(wordbook.id, id)).run()
}
