import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { attachments, figures } from '@main/infra/db/drizzle'
import { type FigureItem, type FigureKind } from '@shared/types'
import { and, eq } from 'drizzle-orm'
import log from 'electron-log/main'

/**
 * @description 清除指定附件的图表记录，供提交事务替换结果。
 */
export function clearFiguresFor(handle: DbHandle, paperId: string, attachmentId: string): void {
  handle.db
    .delete(figures)
    .where(and(eq(figures.paperId, paperId), eq(figures.attachmentId, attachmentId)))
    .run()
}

/**
 * @description 写入一条已完成裁剪的图表记录。
 */
export function insertFigure(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  page: number,
  kind: FigureKind,
  num: number,
  caption: string,
  file: string,
): void {
  handle.db
    .insert(figures)
    .values({
      id: newId(),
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
}

/**
 * @description 列表带来源文件名（attachments 联接；寻址 paperId + fileName + kind + file）。
 */
export function listFigures(handle: DbHandle, paperId: string): FigureItem[] {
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
    .flatMap((r) => {
      if (r.kind !== 'figure' && r.kind !== 'table') {
        log.warn('忽略类型无效的图表记录', r.id)
        return []
      }
      const item: FigureItem = {
        ...r,
        kind: r.kind,
        paperId,
        caption: r.caption ?? null,
      }
      return [item]
    })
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
) {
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
