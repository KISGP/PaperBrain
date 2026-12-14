import { type DbHandle, type Json, newId, nowTs } from '@main/infra/db/client'
import { attachments, items } from '@main/infra/db/drizzle'
import { and, eq, gt, inArray } from 'drizzle-orm'

/**
 * @description 条目行是否存在（附件启动修复的归属校验）。
 * @param handle 数据库句柄。
 * @param id 条目 id。
 * @returns 存在时为 true。
 */
export function paperExists(handle: DbHandle, id: string): boolean {
  return !!handle.db.select({ id: items.id }).from(items).where(eq(items.id, id)).get()
}

/**
 * @description 该条目的附件行（按创建时间升序；isMain 转布尔）。
 */
export function attachmentsOf(handle: DbHandle, itemId: string): Json[] {
  return handle.db
    .select({
      id: attachments.id,
      ext: attachments.ext,
      fileName: attachments.fileName,
      createdAt: attachments.createdAt,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .where(eq(attachments.itemId, itemId))
    .orderBy(attachments.createdAt, attachments.id)
    .all()
    .map(r => ({ ...r, isMain: r.isMain === 1 }))
}

/**
 * @description 该条目附件行（attachmentsOf 直通；与业务级 listAttachments 同名故行级版命名区分）。
 */
export function listAttachmentRows(handle: DbHandle, itemId: string): Json[] {
  return attachmentsOf(handle, itemId)
}

/**
 * @description 按条目 + 文件名取附件行（改名/删除/主文件判定用）；不存在返回 null。
 */
export function getAttachmentByItem(
  handle: DbHandle,
  itemId: string,
  fileName: string,
): { id: string, ext: string, isMain: boolean } | null {
  const r = handle.db
    .select({ id: attachments.id, ext: attachments.ext, isMain: attachments.isMain })
    .from(attachments)
    .where(and(eq(attachments.itemId, itemId), eq(attachments.fileName, fileName)))
    .get()
  return r
    ? { id: r.id, ext: r.ext, isMain: r.isMain === 1 }
    : null
}

/**
 * @description 按附件相对路径查找所属条目，用于解析应用内原生文件拖放。
 * @param handle 数据库句柄。
 * @param fileName 附件根目录内的相对路径。
 * @returns 匹配的条目与文件名。
 */
export function attachmentsByFileName(
  handle: DbHandle,
  fileName: string,
): Array<{ item_id: string, file_name: string }> {
  return handle.db
    .select({ item_id: attachments.itemId, file_name: attachments.fileName })
    .from(attachments)
    .where(eq(attachments.fileName, fileName))
    .all()
}

/**
 * @description 按主键游标读取一批 PDF，修复过程中增删附件不会导致偏移量漂移。
 */
export function pdfRepairBatch(handle: DbHandle, after: string, limit: number) {
  return handle.db.select({ id: attachments.id, paperId: attachments.itemId, fileName: attachments.fileName })
    .from(attachments)
    .where(and(gt(attachments.id, after), eq(attachments.ext, 'pdf')))
    .orderBy(attachments.id)
    .limit(limit)
    .all()
}

/**
 * @description 全部附件行（启动修复用）：item_id/file_name 为目录键与附件相对路径。
 */
export function allAttachments(
  handle: DbHandle,
): Array<{ id: string, item_id: string, ext: string, file_name: string, isMain: boolean }> {
  return handle.db
    .select({
      id: attachments.id,
      item_id: attachments.itemId,
      ext: attachments.ext,
      file_name: attachments.fileName,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .all()
    .map(r => ({ ...r, isMain: r.isMain === 1 }))
}

/**
 * @description 按附件 id 取行；不存在返回 null。
 */
export function getAttachment(
  handle: DbHandle,
  id: string,
): { id: string, item_id: string, ext: string, file_name: string, isMain: boolean } | null {
  const r = handle.db
    .select({
      id: attachments.id,
      item_id: attachments.itemId,
      ext: attachments.ext,
      file_name: attachments.fileName,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .where(eq(attachments.id, id))
    .get()
  return r
    ? { ...r, isMain: r.isMain === 1 }
    : null
}

/**
 * @description 该条目 ext='pdf' 中最早创建的一份（无主时的缺省 PDF：封面/缺省打开/缺省页光栅）。
 */
export function firstPdfAttachment(handle: DbHandle, itemId: string): Json | null {
  const r = handle.db
    .select({
      id: attachments.id,
      ext: attachments.ext,
      fileName: attachments.fileName,
      createdAt: attachments.createdAt,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .where(and(eq(attachments.itemId, itemId), eq(attachments.ext, 'pdf')))
    .orderBy(attachments.createdAt, attachments.id)
    .limit(1)
    .get()
  return r
    ? { ...r, isMain: r.isMain === 1 }
    : null
}

/**
 * @description 缺省 PDF：主文件为 PDF 时优先取它，否则回退最早 PDF。
 */
export function defaultPdfAttachment(handle: DbHandle, itemId: string): Json | null {
  const r = handle.db
    .select({
      id: attachments.id,
      ext: attachments.ext,
      fileName: attachments.fileName,
      createdAt: attachments.createdAt,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .where(
      and(eq(attachments.itemId, itemId), eq(attachments.ext, 'pdf'), eq(attachments.isMain, 1)),
    )
    .limit(1)
    .get()
  if (r)
    return { ...r, isMain: true }
  return firstPdfAttachment(handle, itemId)
}

/**
 * @description 该论文的当前主附件（任意 ext），无主返回 null。
 */
export function getMainAttachment(handle: DbHandle, itemId: string): Json | null {
  const r = handle.db
    .select({
      id: attachments.id,
      ext: attachments.ext,
      fileName: attachments.fileName,
      createdAt: attachments.createdAt,
      isMain: attachments.isMain,
    })
    .from(attachments)
    .where(and(eq(attachments.itemId, itemId), eq(attachments.isMain, 1)))
    .limit(1)
    .get()
  return r
    ? { ...r, isMain: true }
    : null
}

/**
 * @description 新建附件行。
 * @remarks 自动设主：当前无主且新增为 PDF 时设为主；检查与插入在同一同步调用内，避免并发双主。
 */
export function insertAttachment(
  handle: DbHandle,
  itemId: string,
  ext: string,
  fileName: string,
  opts?: { isMain?: boolean },
): Json {
  const id = newId()
  const created = nowTs()
  const hasMain
    = handle.db
      .select({ id: attachments.id })
      .from(attachments)
      .where(and(eq(attachments.itemId, itemId), eq(attachments.isMain, 1)))
      .get() != null
  const isMain = opts?.isMain != null
    ? (opts.isMain ? 1 : 0)
    : !hasMain && ext === 'pdf'
        ? 1
        : 0
  handle.db
    .insert(attachments)
    .values({
      id,
      itemId,
      ext,
      fileName,
      createdAt: created,
      isMain,
    })
    .run()
  return {
    id,
    ext,
    fileName,
    createdAt: created,
    isMain: isMain === 1,
  }
}

/**
 * @description 切换某论文的主附件（单事务）：重置全部 is_main=0，再把目标置 1。
 * @param handle 数据库句柄。
 * @param itemId 论文（条目）id。
 * @param newId 目标附件 id，必须属于该论文。
 * @returns 旧主附件 id（无则 null）。
 * @remarks 提取结果按 PDF 附件保留，不随主附件切换删除；先全置 0 再置 1，避免事务中途出现两行 is_main=1 触发部分唯一索引冲突；目标不属于该论文时抛错并回滚。
 */
export function switchMainAttachment(
  handle: DbHandle,
  itemId: string,
  newId: string,
): { prevMainId: string | null } {
  return handle.db.transaction((tx) => {
    const prev = tx
      .select({ id: attachments.id })
      .from(attachments)
      .where(and(eq(attachments.itemId, itemId), eq(attachments.isMain, 1)))
      .get()
    const prevMainId = prev?.id ?? null
    tx.update(attachments).set({ isMain: 0 }).where(eq(attachments.itemId, itemId)).run()
    const res = tx
      .update(attachments)
      .set({ isMain: 1 })
      .where(and(eq(attachments.id, newId), eq(attachments.itemId, itemId)))
      .run()
    if (res.changes === 0)
      throw new Error('主文件设置失败：附件不属于该论文')
    return { prevMainId }
  })
}

/**
 * @description 附件行改文件名（磁盘改名成功后调用）。
 */
export function renameAttachmentRow(handle: DbHandle, id: string, newName: string): void {
  handle.db
    .update(attachments)
    .set({ fileName: newName })
    .where(eq(attachments.id, id))
    .run()
}

/**
 * @description 事务内重命名附件目录下全部登记路径，并拒绝覆盖其他目录的登记附件。
 * @param handle 主库句柄。
 * @param itemId 论文 id。
 * @param oldPrefix 旧目录相对路径。
 * @param newPrefix 新目录相对路径。
 */
export function renameAttachmentFolderRows(
  handle: DbHandle,
  itemId: string,
  oldPrefix: string,
  newPrefix: string,
): void {
  handle.db.transaction((tx) => {
    const rows = tx
      .select({ id: attachments.id, fileName: attachments.fileName })
      .from(attachments)
      .where(eq(attachments.itemId, itemId))
      .all()
    const sourcePrefix = `${oldPrefix}/`
    const moving = rows.filter(row => row.fileName.startsWith(sourcePrefix))
    const movingIds = new Set(moving.map(row => row.id))
    const renamed = moving.map(row => ({
      id: row.id,
      fileName: `${newPrefix}${row.fileName.slice(oldPrefix.length)}`,
    }))
    const targetPaths = new Set(renamed.map(row => row.fileName))
    if (rows.some(row => !movingIds.has(row.id) && targetPaths.has(row.fileName))) {
      throw new Error('目标目录包含已登记附件')
    }
    for (const row of renamed) {
      tx.update(attachments)
        .set({ fileName: row.fileName })
        .where(eq(attachments.id, row.id))
        .run()
    }
  })
}

/**
 * @description 事务内删除附件子文件夹的全部登记附件，并在删除主 PDF 时提升剩余最早 PDF。
 * @param handle 主库句柄。
 * @param itemId 论文 id。
 * @param folderName 附件夹内的目录相对路径。
 */
export function deleteAttachmentFolderRows(
  handle: DbHandle,
  itemId: string,
  folderName: string,
): void {
  handle.db.transaction((tx) => {
    const prefix = `${folderName}/`
    const rows = tx
      .select({ id: attachments.id, fileName: attachments.fileName, isMain: attachments.isMain })
      .from(attachments)
      .where(eq(attachments.itemId, itemId))
      .all()
      .filter(row => row.fileName.startsWith(prefix))
    const ids = rows.map(row => row.id)
    const removedMain = rows.some(row => row.isMain === 1)
    if (ids.length === 0)
      return

    tx.delete(attachments)
      .where(and(eq(attachments.itemId, itemId), inArray(attachments.id, ids)))
      .run()
    if (removedMain) {
      tx.update(attachments).set({ isMain: 0 }).where(eq(attachments.itemId, itemId)).run()
      const next = tx
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(eq(attachments.itemId, itemId), eq(attachments.ext, 'pdf')))
        .orderBy(attachments.createdAt, attachments.id)
        .limit(1)
        .get()
      if (next)
        tx.update(attachments).set({ isMain: 1 }).where(eq(attachments.id, next.id)).run()
    }
  })
}

/**
 * @description 删除附件行。
 * @remarks annotations/figures/paper_refs 引用该附件的行经 ON DELETE CASCADE 连带清除；extract_tasks/layout_page_cache 在本机库，跨库无 FK，由附件删除编排清理。
 */
export function deleteAttachmentRow(handle: DbHandle, id: string): void {
  handle.db.delete(attachments).where(eq(attachments.id, id)).run()
}
