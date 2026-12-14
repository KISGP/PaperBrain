import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { type IndexChange } from '@main/domains/search/local/protocol'

const UPSERT = 'ON CONFLICT(paper_id, attachment_id) DO UPDATE SET revision = excluded.revision'

/**
 * @description 在主库唯一写连接安装临时触发器，队列与业务写入共同提交或回滚。空附件编号代表论文结构化文字。
 * @param db 主库写连接。
 * @param wake 延迟通知已启动的检索进程，回滚后的空通知无需处理。
 */
export function installIndexQueue(db: Database.Database, wake: () => void): void {
  db.function('library_revision', () => {
    wake()
    return randomUUID()
  })
  /**
   * @description 只监视影响索引的列。更新归属时同时清理原归属。
   */
  const watch = (table: string, columns: string, select: (row: string) => string, owner?: string): void => {
    const changed = columns.split(' ').map(c => `OLD.${c} IS NOT NEW.${c}`).join(' OR ')
    const enqueue = (row: string): string => `INSERT INTO library_search_pending ${select(row)} ${UPSERT};`
    db.exec(`
      CREATE TEMP TRIGGER search_${table}_insert AFTER INSERT ON main.${table}
      BEGIN ${enqueue('NEW')} END;
      CREATE TEMP TRIGGER search_${table}_delete AFTER DELETE ON main.${table}
      BEGIN ${enqueue('OLD')} END;
      CREATE TEMP TRIGGER search_${table}_update AFTER UPDATE ON main.${table} WHEN ${changed}
      BEGIN ${enqueue('NEW')} END;
      ${owner
        ? `CREATE TEMP TRIGGER search_${table}_move AFTER UPDATE ON main.${table}
           WHEN OLD.${owner} IS NOT NEW.${owner} BEGIN ${enqueue('OLD')} END;`
        : ''}
    `)
  }
  const metadata = (column: string) => (row: string): string => `SELECT ${row}.${column}, '', library_revision() WHERE ${row}.${column} IS NOT NULL`
  watch('papers', 'title authors abstract doi comment url bibtex volume issue pages year venue_id deleted', metadata('id'))
  watch('items', 'deleted', metadata('id'))
  for (const table of ['items', 'papers']) {
    db.exec(`CREATE TEMP TRIGGER search_${table}_restore AFTER UPDATE OF deleted ON main.${table}
      WHEN OLD.deleted <> 0 AND NEW.deleted = 0 BEGIN
        INSERT INTO library_search_pending SELECT item_id, id, library_revision()
        FROM attachments WHERE item_id = NEW.id AND deleted = 0 ${UPSERT};
      END;`)
  }
  watch('attachments', 'item_id file_name ext deleted', row =>
    `VALUES (${row}.item_id, '', library_revision()), (${row}.item_id, ${row}.id, library_revision())`, 'item_id')
  watch('item_tags', 'item_id tag_id deleted', metadata('item_id'), 'item_id')
  watch('item_groups', 'item_id group_id deleted', metadata('item_id'), 'item_id')
  watch('groups', 'name deleted', row =>
    `SELECT item_id, '', library_revision() FROM item_groups WHERE group_id = ${row}.id AND deleted = 0`)
  watch('tags', 'name deleted', row =>
    `SELECT item_id, '', library_revision() FROM effective_paper_tag_memberships WHERE tag_id = ${row}.id`)
  watch('venues', 'name deleted', row =>
    `SELECT id, '', library_revision() FROM papers WHERE venue_id = ${row}.id`)
  const venuePapers = (row: string): string => `SELECT id, '', library_revision() FROM papers WHERE venue_id = ${row}.venue_id`
  watch('venue_tags', 'venue_id tag_id', venuePapers, 'venue_id')
  watch('venue_easyscholar', 'venue_id publication_name', venuePapers, 'venue_id')
  watch('venue_easyscholar_metrics', 'venue_id tag_id taken_over_value value', venuePapers, 'venue_id')
  const attached = (row: string): string => `SELECT item_id, '', library_revision() FROM attachments WHERE id = ${row}.attachment_id`
  watch('annotations', 'attachment_id page comment segments deleted', attached, 'attachment_id')
  watch('attachment_outlines', 'attachment_id nodes deleted', attached, 'attachment_id')
  for (const [table, field] of [
    ['figures', 'caption'],
    ['formulas', 'latex'],
    ['paper_refs', 'raw'],
  ])
    watch(table, `paper_id attachment_id page ${field} deleted`, metadata('paper_id'), 'paper_id')
}

/**
 * @description 磁盘内容变化不一定伴随登记行变化，只登记实际涉及的附件。
 * @param db 主库写连接。
 * @param paperId 论文编号。
 * @param fileNames 变更路径，未提供时核对这篇论文的全部附件。
 */
export function queueFiles(db: Database.Database, paperId: string, fileNames?: string[]): void {
  db.prepare(`INSERT INTO library_search_pending
    SELECT item_id, id, library_revision() FROM attachments
    WHERE item_id = ? AND deleted = 0 AND (? IS NULL OR file_name IN (SELECT value FROM json_each(?)))
    ${UPSERT}`).run(paperId, fileNames?.length || null, JSON.stringify(fileNames ?? []))
}

/**
 * @description 同步仅替换文件内容时，登记对应附件，避免依赖文件监听的时序。
 * @param db 主库写连接。
 * @param attachmentIds 已下载的附件编号。
 */
export function queueDownloadedFiles(db: Database.Database, attachmentIds: string[]): void {
  if (!attachmentIds.length)
    return
  db.prepare(`INSERT INTO library_search_pending
    SELECT item_id, id, library_revision() FROM attachments
    WHERE id IN (SELECT value FROM json_each(?)) AND deleted = 0
    ${UPSERT}`).run(JSON.stringify(attachmentIds))
}

/**
 * @description 只确认已成功落库的那一版，保留扫描期间再次变更的任务。
 */
export function acknowledgeChanges(db: Database.Database, changes: IndexChange[]): void {
  const remove = db.prepare('DELETE FROM library_search_pending WHERE paper_id = ? AND attachment_id = ? AND revision = ?')
  db.transaction(() => {
    for (const row of changes)
      remove.run(row.paper_id, row.attachment_id, row.revision)
  })()
}
