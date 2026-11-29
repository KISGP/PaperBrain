import type { DbHandle, Json } from '../../../infra/db/client'
// 图表域（figures，附件关联 attachment_id）。
import { and, count, eq, inArray } from 'drizzle-orm'
import { newId, nowTs } from '../../../infra/db/client'
import { attachments, figures } from '../../../infra/db/drizzle'

/**
 * @description 清该论文 + 附件键的全部图表行（重跑清理用）。
 */
export function clearFiguresFor(handle: DbHandle, paperId: string, attachmentId: string): void {
  handle.db
    .delete(figures)
    .where(and(eq(figures.paperId, paperId), eq(figures.attachmentId, attachmentId)))
    .run()
}

/**
 * @description 该附件是否已有图表提取结果（启动修复「缺任务行但有结果」判据）。
 */
export function hasFiguresFor(handle: DbHandle, attachmentId: string): boolean {
  const n
    = handle.db
      .select({
        n: count(),
      })
      .from(figures)
      .where(eq(figures.attachmentId, attachmentId))
      .get()
      ?.n ?? 0
  return n > 0
}

/**
 * @description 插入图表行（工作进程 figure 事件落库）。
 * @returns 新行 id（失败/取消结算回滚本次运行行用）。
 */
export function insertFigure(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  page: number,
  kind: string,
  num: number,
  caption: string,
  file: string,
): string {
  const id = newId()
  handle.db
    .insert(figures)
    .values({
      id,
      paperId,
      attachmentId,
      page,
      kind,
      num,
      caption,
      file,
      createdAt: nowTs(),
    })
    .run()
  return id
}

/**
 * @description 按 id 删除图表行（失败/取消结算回滚本次运行插入的行，防死行指向已删 PNG）。
 */
export function deleteByIds(handle: DbHandle, ids: string[]): void {
  if (!ids.length)
    return
  handle.db.delete(figures).where(inArray(figures.id, ids)).run()
}

/**
 * @description 列表带来源文件名（attachments 联接；寻址 paperId + fileName + kind + file）。
 */
export function listFigures(handle: DbHandle, paperId: string): Json[] {
  return handle.db
    .select({
      id: figures.id,
      pdfName: attachments.fileName,
      attachmentId: figures.attachmentId,
      page: figures.page,
      kind: figures.kind,
      num: figures.num,
      caption: figures.caption,
      file: figures.file,
    })
    .from(figures)
    .innerJoin(attachments, eq(figures.attachmentId, attachments.id))
    .where(eq(figures.paperId, paperId))
    .orderBy(attachments.createdAt, figures.page, figures.kind, figures.num)
    .all()
    .map(r => ({ ...r, paperId, caption: r.caption ?? null }))
}

/**
 * @description 按附件列出图表裁剪结果，供 PDF 转 Markdown 定位图片。
 * @param handle 数据库句柄。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @returns 按页码和图表编号排序的裁剪记录。
 */
export function listFiguresForAttachment(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
): Json[] {
  return handle.db
    .select({
      page: figures.page,
      kind: figures.kind,
      num: figures.num,
      caption: figures.caption,
      file: figures.file,
    })
    .from(figures)
    .innerJoin(attachments, eq(figures.attachmentId, attachments.id))
    .where(and(eq(figures.paperId, paperId), eq(figures.attachmentId, attachmentId)))
    .orderBy(figures.page, figures.kind, figures.num)
    .all()
    .map(row => ({ ...row, caption: row.caption ?? null }))
}
