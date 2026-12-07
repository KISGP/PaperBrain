/**
 * @description 扫描遍历：全量与增量共用同一取数/清理/推进主线，差异只在过滤范围（ids 过滤 vs 全库）
 * 与词表重建（仅全量）。索引写入委托 indexing，进度经 IndexProgressHandle 回调口注入。
 */

import type { AttachmentRow, IndexProgressHandle, PaperRow } from '@main/domains/search/local/indexing'
import type Database from 'better-sqlite3'
import {
  deleteAttachmentIndex,
  deletePaperIndex,
  indexAttachment,
  INDEXED_EXTS,
  indexMetadata,
} from '@main/domains/search/local/indexing'
import { FILES_TABLE, FTS_TABLE } from '@main/domains/search/local/schema'

/**
 * @description 扫描上下文：连接与回调口（编排类装配，函数不持有跨调用状态）。
 */
export interface ScanContext {
  /** 主库只读连接（论文与附件源数据）。 */
  serverDb: Database.Database
  /** 设备库读写连接（FTS 与附件版本表）。 */
  localDb: Database.Database
  /** 存储根目录（附件路径构造）。 */
  dataDir: string
  /** 进度记账与回传口。 */
  progress: IndexProgressHandle
  /** 词表重建口（仅全量扫描调用；拼写词表随全量扫描刷新）。 */
  rebuildVocab?: () => Promise<void>
}

/**
 * @description 执行一轮索引扫描：ids 给定为增量（只处理这些论文），缺省为全量（含已删条目索引清理与词表重建）。
 * @param ctx 扫描上下文。
 * @param ids 增量扫描的受影响论文 id。
 */
export async function scanScope(ctx: ScanContext, ids?: string[]): Promise<void> {
  const scoped = ids != null
  if (scoped && ids.length === 0)
    return
  const placeholders = ids?.map(() => '?').join(', ') ?? ''
  const params = ids ?? []
  const papers = ctx.serverDb.prepare(
    `SELECT p.id, p.title, p.authors, p.abstract, p.doi, p.comment, p.url,
            p.bibtex, p.volume, p.issue, p.pages, p.year, v.name AS venue
     FROM papers p
     INNER JOIN items i ON i.id = p.id
     LEFT JOIN venues v ON v.id = p.venue_id
     WHERE p.deleted = 0 AND i.deleted = 0 ${scoped
        ? `AND p.id IN (${placeholders})`
        : ''}
     ORDER BY p.id`,
  ).all(...params) as PaperRow[]
  const attachments = ctx.serverDb.prepare(
    `SELECT a.id, a.item_id AS paper_id, a.file_name, a.ext
     FROM attachments a
     INNER JOIN papers p ON p.id = a.item_id
     INNER JOIN items i ON i.id = p.id
     WHERE a.deleted = 0 AND p.deleted = 0 AND i.deleted = 0 ${scoped
        ? `AND a.item_id IN (${placeholders})`
        : ''}
     ORDER BY a.item_id, a.file_name`,
  ).all(...params) as AttachmentRow[]
  const supportedAttachments = attachments.filter(row => INDEXED_EXTS.has(row.ext.toLowerCase()))
  const attachmentIds = new Set(supportedAttachments.map(row => row.id))
  const paperIds = new Set(papers.map(paper => paper.id))

  if (scoped) {
    for (const id of ids) {
      if (!paperIds.has(id))
        deletePaperIndex(ctx.localDb, id)
    }
    const knownFiles = ctx.localDb.prepare<string[], { attachment_id: string }>(
      `SELECT attachment_id FROM ${FILES_TABLE} WHERE paper_id IN (${placeholders})`,
    ).all(...params)
    for (const row of knownFiles) {
      if (!attachmentIds.has(row.attachment_id))
        deleteAttachmentIndex(ctx.localDb, row.attachment_id)
    }
  }
  else {
    const indexedPaperIds = ctx.localDb
      .prepare(`SELECT DISTINCT paper_id FROM ${FTS_TABLE}`)
      .all() as Array<{ paper_id: string }>
    for (const row of indexedPaperIds) {
      if (!paperIds.has(row.paper_id))
        deletePaperIndex(ctx.localDb, row.paper_id)
    }
    const knownFiles = ctx.localDb
      .prepare(`SELECT attachment_id, paper_id FROM ${FILES_TABLE}`)
      .all() as Array<{ attachment_id: string, paper_id: string }>
    for (const row of knownFiles) {
      if (!attachmentIds.has(row.attachment_id) || !paperIds.has(row.paper_id))
        deleteAttachmentIndex(ctx.localDb, row.attachment_id)
    }
  }

  ctx.progress.begin(papers.length + supportedAttachments.length)
  for (const paper of papers) {
    let failed = false
    try {
      indexMetadata(ctx.serverDb, ctx.localDb, paper)
    }
    catch (error) {
      failed = true
      console.error(`论文元数据索引失败 paper=${paper.id}: ${String((error as Error)?.message ?? error)}`)
    }
    ctx.progress.step(failed)
    await ctx.progress.yield()
  }
  for (const attachment of supportedAttachments) {
    const result = await indexAttachment(ctx.localDb, ctx.dataDir, attachment, ctx.progress)
    ctx.progress.step(!!result.error)
    await ctx.progress.yield()
  }
  if (!scoped)
    await ctx.rebuildVocab?.()
}
