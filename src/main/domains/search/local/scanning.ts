import type Database from 'better-sqlite3'
import { type AttachmentRow, deleteAttachmentIndex, deletePaperIndex, indexAttachment, INDEXED_EXTS, indexMetadata, type IndexProgressHandle, type PaperRow } from '@main/domains/search/local/indexing'
import { type IndexChange } from '@main/domains/search/local/protocol'
import { FILES_TABLE, META_TABLE, ROWS_TABLE } from '@main/domains/search/local/schema'

interface ScanContext {
  serverDb: Database.Database
  localDb: Database.Database
  dataDir: string
  progress: IndexProgressHandle
  bootstrap: boolean
  checkFiles: boolean
  retryFiles: boolean
}

/**
 * @description 处理变更快照。首次建库补齐全部论文，进程启动时单独核对停机期间可能被外部修改的文件。
 * @param ctx 两库连接、扫描范围和进度出口。
 * @param changes 本轮开始前已提交的任务。
 * @returns 成功写入的版本，失败项留在主库供重试。
 */
export async function scanScope(ctx: ScanContext, changes: IndexChange[]): Promise<IndexChange[]> {
  const { serverDb, localDb, progress } = ctx
  const metadata = new Set<string>()
  const files = new Set<string>()
  for (const change of changes) {
    if (change.attachment_id)
      files.add(change.attachment_id)
    else
      metadata.add(change.paper_id)
  }
  if (ctx.bootstrap) {
    for (const { id } of serverDb.prepare<[], { id: string }>('SELECT id FROM papers').all())
      metadata.add(id)
    for (const { id } of localDb.prepare<[], { id: string }>(`SELECT DISTINCT paper_id AS id FROM ${ROWS_TABLE}`).all())
      metadata.add(id)
  }
  if (ctx.checkFiles) {
    for (const { id } of serverDb.prepare<[], { id: string }>('SELECT id FROM attachments WHERE deleted = 0').all())
      files.add(id)
    for (const { id } of localDb.prepare<[], { id: string }>(`SELECT attachment_id AS id FROM ${FILES_TABLE}`).all())
      files.add(id)
  }
  else if (ctx.retryFiles) {
    for (const { id } of localDb.prepare<[], { id: string }>(`SELECT attachment_id AS id FROM ${FILES_TABLE} WHERE state = 'failed'`).all())
      files.add(id)
  }

  const paperById = serverDb.prepare<[string], PaperRow>(`
    SELECT p.id, p.title, p.authors, p.abstract, p.doi, p.comment, p.url,
           p.bibtex, p.volume, p.issue, p.pages, p.year, v.name AS venue
    FROM papers p JOIN items i ON i.id = p.id LEFT JOIN venues v ON v.id = p.venue_id
    WHERE p.id = ? AND p.deleted = 0 AND i.deleted = 0`)
  const fileById = serverDb.prepare<[string], AttachmentRow>(`
    SELECT a.id, a.item_id AS paper_id, a.file_name, a.ext
    FROM attachments a JOIN papers p ON p.id = a.item_id JOIN items i ON i.id = p.id
    WHERE a.id = ? AND a.deleted = 0 AND p.deleted = 0 AND i.deleted = 0`)
  const failedPapers = new Set<string>()
  const failedFiles = new Set<string>()
  progress.begin(metadata.size + files.size)
  for (const id of metadata) {
    try {
      const paper = paperById.get(id)
      if (paper)
        indexMetadata(serverDb, localDb, paper)
      else
        deletePaperIndex(localDb, id)
    }
    catch (error) {
      failedPapers.add(id)
      console.error(`论文元数据索引失败 paper=${id}`, error)
    }
    progress.step(failedPapers.has(id))
    await progress.yield()
  }
  if (ctx.bootstrap && !failedPapers.size)
    localDb.prepare(`INSERT OR REPLACE INTO ${META_TABLE} VALUES ('ready', '1')`).run()
  for (const id of files) {
    const file = fileById.get(id)
    if (file && INDEXED_EXTS.has(file.ext.toLowerCase())) {
      const result = await indexAttachment(localDb, ctx.dataDir, file, progress)
      if (result.error)
        failedFiles.add(id)
    }
    else {
      deleteAttachmentIndex(localDb, id)
    }
    progress.step(failedFiles.has(id))
    await progress.yield()
  }
  return changes.filter(row => row.attachment_id
    ? !failedFiles.has(row.attachment_id)
    : !failedPapers.has(row.paper_id))
}
