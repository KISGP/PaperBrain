import type { DbHandle } from '../../../infra/db/client'
// 引用条目域（paper_refs，附件关联 attachment_id）：正文引用点气泡回查条目原文。
import { and, asc, eq, inArray, like } from 'drizzle-orm'
import { newId, nowTs } from '../../../infra/db/client'
import { paperRefs } from '../../../infra/db/drizzle'

/**
 * @description 清某附件的全部引用条目（任务重跑前）。
 */
export function clearReferencesFor(handle: DbHandle, attachmentId: string): void {
  handle.db.delete(paperRefs).where(eq(paperRefs.attachmentId, attachmentId)).run()
}

/**
 * @description 写入一条引用条目原文。
 * @returns 新行 id（失败/取消结算回滚本次运行行用）。
 */
export function insertReference(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  page: number,
  num: string,
  raw: string,
): string {
  const id = newId()
  handle.db
    .insert(paperRefs)
    .values({
      id,
      attachmentId,
      paperId,
      num,
      page,
      raw,
      createdAt: nowTs(),
    })
    .run()
  return id
}

/**
 * @description 按 id 删除引用条目（失败/取消结算回滚本次运行插入的行）。
 */
export function deleteByIds(handle: DbHandle, ids: string[]): void {
  if (!ids.length)
    return
  handle.db.delete(paperRefs).where(inArray(paperRefs.id, ids)).run()
}

/**
 * @description 按附件与编号取匹配的条目原文，避免错误编号的记录进入引用气泡。
 */
export function findReference(
  handle: DbHandle,
  attachmentId: string,
  num: string,
): { raw: string } | null {
  const rows = handle.db
    .select({ raw: paperRefs.raw })
    .from(paperRefs)
    .where(and(eq(paperRefs.attachmentId, attachmentId), eq(paperRefs.num, String(num))))
    .all()
  const requestedNum = String(num).trim().toLowerCase()
  const hasExplicitNumbers = Boolean(
    handle.db
      .select({ id: paperRefs.id })
      .from(paperRefs)
      .where(and(eq(paperRefs.attachmentId, attachmentId), like(paperRefs.raw, '[%')))
      .get(),
  )
  const match = rows
    .filter((row) => {
      if (!hasExplicitNumbers)
        return true
      const label = /^\s*\[(\d{1,3}[a-z]?)\]/i.exec(row.raw)?.[1]
      return label?.toLowerCase() === requestedNum
    })
    .sort((a, b) => b.raw.length - a.raw.length)[0]
  return match
    ? { raw: match.raw }
    : null
}

/**
 * @description 按附件列出提取到的参考文献条目。
 * @param handle 数据库句柄。
 * @param attachmentId PDF 附件 id。
 * @returns 按页码与编号排序的原始参考文献条目。
 */
export function listReferencesForAttachment(
  handle: DbHandle,
  attachmentId: string,
): Array<{ page: number, num: string, raw: string }> {
  return handle.db
    .select({ page: paperRefs.page, num: paperRefs.num, raw: paperRefs.raw })
    .from(paperRefs)
    .where(eq(paperRefs.attachmentId, attachmentId))
    .orderBy(asc(paperRefs.page), asc(paperRefs.num))
    .all()
}
