/**
 * @description 索引写入：论文结构化文字与附件文本进 FTS，附件版本状态（断点续传）进文件表。
 * 函数收显式连接参数，不共享类状态；进度经 IndexProgressHandle 回调口由编排类注入。
 */

import type Database from 'better-sqlite3'
import { readFile, stat } from 'node:fs/promises'
import { ANNOTATION_SEP, FILES_TABLE, ROWS_TABLE } from '@main/domains/search/local/schema'
import { attachmentPathIn } from '@main/infra/paths'
import { extractPdfPages } from '@main/infra/pdfiumText'
import { JSON_CANVAS_EXT } from '@shared/lib/attachmentKinds'

export const INDEXED_EXTS = new Set([
  'pdf',
  'txt',
  'md',
  'markdown',
  'tex',
  'csv',
  'excalidraw',
  JSON_CANVAS_EXT,
])

const METADATA_KINDS = [
  'title',
  'authors',
  'abstract',
  'bibliographic',
  'venue',
  'tag',
  'group',
  'attachment_name',
  'annotation',
  'figure',
  'formula',
  'reference',
  'outline',
]

/** 页内 References/Bibliography 标题（命中即其后文本不入正文索引）。 */
const REFS_HEADING = /(?:^|\n)[ \t]*(?:references|bibliography|参考文献)[ \t]*(?=\n|$)/i
/** 纯文献页判定的行首编号行数下限。 */
const REFS_PAGE_MIN_LINES = 3
const REFS_NUM_LINE = /(?:^|\n)[ \t]*\[\d{1,3}\]/g

/**
 * @description 索引/扫描过程的进度记账与回传口（编排类实现，节流与转播由实现方负责）。
 */
export interface IndexProgressHandle {
  /** 开始一轮扫描：置总数并清零完成/失败计数。 */
  begin: (total: number) => void
  /** 记一件索引对象完成；failed 为真时同时计一次失败。 */
  step: (failed: boolean) => void
  /** 标记当前处理的附件文件名并清除页码状态。 */
  currentFile: (name: string) => void
  /** 标记当前 PDF 页码与总页数。 */
  page: (page: number, total: number) => void
  /** 回传进度（force=绕过节流立即发送）。 */
  publish: (force?: boolean) => void
  /** 让出事件循环，使 worker 内长任务可分片执行。 */
  yield: () => Promise<void>
}

/**
 * @description 论文元数据源行（papers + venues 联查）。
 */
export interface PaperRow {
  id: string
  title: string | null
  authors: string | null
  abstract: string | null
  doi: string | null
  comment: string | null
  url: string | null
  bibtex: string | null
  volume: string | null
  issue: string | null
  pages: string | null
  year: number | null
  venue: string | null
}

/**
 * @description 附件登记源行。
 */
export interface AttachmentRow {
  id: string
  paper_id: string
  file_name: string
  ext: string
}

interface FileState {
  file_name: string
  paper_id: string
  file_size: number
  file_mtime: number
  state: string
  indexed_pages: number | null
  total_pages: number | null
}

/**
 * @description 参考文献门控：页内命中 References/Bibliography 标题即从标题处切分
 * （其后不入正文索引，引用内容由 paper_refs 行承载）；已越过标题的页按行首编号密度
 * 判纯文献页整页跳过。
 * @param text 页文本。
 * @param inRefs 进入本页前是否已越过文献标题。
 * @returns 应入索引的页文本（纯文献页为空串）与新的越界状态。
 * @remarks 判据从保守方向取：作者年份制续页与无编号文献不扣（漏放文献段），不错杀正文页。
 */
function referencesGate(text: string, inRefs: boolean): { text: string, inRefs: boolean } {
  const heading = REFS_HEADING.exec(text)
  if (heading) {
    return {
      text: text.slice(0, heading.index).trim(),
      inRefs: true,
    }
  }
  if (!inRefs) {
    return {
      text: text.trim(),
      inRefs: false,
    }
  }
  let count = 0
  const re = new RegExp(REFS_NUM_LINE.source, 'g')
  while (re.exec(text) !== null) count += 1
  return count >= REFS_PAGE_MIN_LINES
    ? { text: '', inRefs: true }
    : {
        text: text.trim(),
        inRefs: true,
      }
}

/**
 * @description 从 JSON 文本中提取指定字段的字符串值。
 * @param raw JSON 原文。
 * @param fields 可见文字字段名。
 * @returns 合并后的字符串值；无效 JSON 时返回空字符串。
 */
function textFields(raw: string | null, fields: string[]): string {
  if (!raw)
    return ''
  try {
    const value: unknown = JSON.parse(raw)
    const accepted = new Set(fields)
    const found: string[] = []
    const visit = (node: unknown, key = ''): void => {
      if (!node || typeof node !== 'object') {
        if (typeof node === 'string' && accepted.has(key) && node.trim())
          found.push(node.trim())
        return
      }
      if (Array.isArray(node)) {
        for (const child of node) visit(child, key)
        return
      }
      for (const [childKey, child] of Object.entries(node)) visit(child, childKey)
    }
    visit(value)
    return [
      ...new Set(found),
    ].join(' ')
  }
  catch (error) {
    console.warn(`本地索引 JSON 文字解析失败: ${String((error as Error)?.message ?? error)}`)
    return ''
  }
}

/**
 * @description 清理 PDF 文本层中的控制字符与多余空行。
 * @param value 原始页面文字。
 * @returns 清洗后的文字。
 */
function normalizeText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\v\f\u000E-\u001F\u007F]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const statements = new WeakMap<Database.Database, Map<string, Database.Statement>>()

/**
 * @description 只缓存当前连接上的固定索引语句，连接释放后一起回收。
 */
function statement(db: Database.Database, sql: string): Database.Statement {
  let cache = statements.get(db)
  if (!cache) {
    cache = new Map()
    statements.set(db, cache)
  }
  let prepared = cache.get(sql)
  if (!prepared) {
    prepared = db.prepare(sql)
    cache.set(sql, prepared)
  }
  return prepared
}

/**
 * @description 替换单篇论文的结构化文字索引。
 * @param serverDb 主库只读连接（题录/标签/批注等源数据）。
 * @param localDb 设备库读写连接（FTS 写入）。
 * @param paper 论文元数据行。
 */
export function indexMetadata(serverDb: Database.Database, localDb: Database.Database, paper: PaperRow): void {
  const deleteKinds = METADATA_KINDS.map(() => '?').join(', ')
  const insert = statement(localDb, `INSERT INTO ${ROWS_TABLE} (paper_id, source_kind, source_id, file_name, page, body)
     VALUES (?, ?, ?, ?, ?, ?)`)
  const rows: Array<[string, string | null, string | null, number | null, string]> = []
  const add = (kind: string, sourceId: string | null, fileName: string | null, page: number | null, body: unknown): void => {
    const text = typeof body === 'string'
      ? body.trim()
      : body == null
        ? ''
        : String(body).trim()
    if (text)
      rows.push([kind, sourceId, fileName, page, text])
  }
  add('title', 'title', null, null, paper.title)
  add('authors', 'authors', null, null, paper.authors)
  add('abstract', 'abstract', null, null, paper.abstract)
  add('bibliographic', 'doi', null, null, paper.doi)
  add('bibliographic', 'comment', null, null, paper.comment)
  add('bibliographic', 'url', null, null, paper.url)
  add('bibliographic', 'bibtex', null, null, paper.bibtex)
  add('bibliographic', 'publication', null, null, [
    paper.year,
    paper.volume,
    paper.issue,
    paper.pages,
  ].filter(Boolean).join(' '))
  add('venue', null, null, null, paper.venue)

  const attachmentRows = statement(serverDb, 'SELECT id, file_name FROM attachments WHERE item_id = ? AND deleted = 0').all(paper.id) as Array<{ id: string, file_name: string }>
  for (const row of attachmentRows) add('attachment_name', row.id, row.file_name, null, row.file_name)

  const tagRows = statement(serverDb, `SELECT t.id, t.name FROM effective_paper_tag_memberships it INNER JOIN tags t ON t.id = it.tag_id
     WHERE it.item_id = ? AND t.deleted = 0`).all(paper.id) as Array<{ id: string, name: string }>
  for (const row of tagRows) add('tag', row.id, null, null, row.name)
  const groupRows = statement(serverDb, `SELECT g.id, g.name FROM item_groups ig INNER JOIN groups g ON g.id = ig.group_id
     WHERE ig.item_id = ? AND ig.deleted = 0 AND g.deleted = 0`).all(paper.id) as Array<{ id: string, name: string }>
  for (const row of groupRows) add('group', row.id, null, null, row.name)

  const annotations = statement(serverDb, `SELECT a.id, a.page, a.comment, a.segments, att.id AS attachment_id, att.file_name
     FROM annotations a INNER JOIN attachments att ON att.id = a.attachment_id
     WHERE att.item_id = ? AND a.deleted = 0 AND att.deleted = 0`).all(paper.id) as Array<{ id: string, page: number, comment: string | null, segments: string | null, attachment_id: string, file_name: string }>
  for (const row of annotations) {
    // 结构化入库：首段恒为评注位（可为空串），其后是摘录段；查询端去重只取摘录段比对。
    add('annotation', row.attachment_id, row.file_name, row.page, [
      row.comment ?? '',
      ...textFields(row.segments, ['text']),
    ].join(ANNOTATION_SEP))
  }

  const figures = statement(serverDb, `SELECT f.id, f.page, f.caption, att.id AS attachment_id, att.file_name
     FROM figures f INNER JOIN attachments att ON att.id = f.attachment_id
     WHERE f.paper_id = ? AND f.deleted = 0 AND att.deleted = 0`).all(paper.id) as Array<{ id: string, page: number, caption: string | null, attachment_id: string, file_name: string }>
  for (const row of figures) add('figure', row.attachment_id, row.file_name, row.page, row.caption)

  const formulas = statement(serverDb, `SELECT f.id, f.page, f.latex, att.id AS attachment_id, att.file_name
     FROM formulas f INNER JOIN attachments att ON att.id = f.attachment_id
     WHERE f.paper_id = ? AND f.deleted = 0 AND att.deleted = 0`).all(paper.id) as Array<{ id: string, page: number, latex: string, attachment_id: string, file_name: string }>
  for (const row of formulas) add('formula', row.attachment_id, row.file_name, row.page, row.latex)

  const references = statement(serverDb, `SELECT r.id, r.page, r.raw, att.id AS attachment_id, att.file_name
     FROM paper_refs r INNER JOIN attachments att ON att.id = r.attachment_id
     WHERE r.paper_id = ? AND r.deleted = 0 AND att.deleted = 0`).all(paper.id) as Array<{ id: string, page: number, raw: string, attachment_id: string, file_name: string }>
  for (const row of references) add('reference', row.attachment_id, row.file_name, row.page, row.raw)

  const outlines = statement(serverDb, `SELECT o.nodes, att.id AS attachment_id, att.file_name
     FROM attachment_outlines o INNER JOIN attachments att ON att.id = o.attachment_id
     WHERE att.item_id = ? AND o.deleted = 0 AND att.deleted = 0`).all(paper.id) as Array<{ nodes: string, attachment_id: string, file_name: string }>
  for (const row of outlines) add('outline', row.attachment_id, row.file_name, null, textFields(row.nodes, ['title', 'text', 'label']))

  // 同页可能有多条完全相同的批注，按出现次数匹配，避免修改标题时重写其余正文和词频。
  const previous = statement(localDb, `SELECT id, source_kind, source_id, file_name, page, body FROM ${ROWS_TABLE}
     WHERE paper_id = ? AND source_kind IN (${deleteKinds})`).raw().all(paper.id, ...METADATA_KINDS) as Array<[number, ...typeof rows[number]]>
  const remaining = new Map<string, number[]>()
  for (const [id, ...row] of previous) {
    const key = JSON.stringify(row)
    const ids = remaining.get(key)
    if (ids)
      ids.push(id)
    else
      remaining.set(key, [id])
  }
  const added = rows.filter(row => remaining.get(JSON.stringify(row))?.pop() == null)
  const remove = statement(localDb, `DELETE FROM ${ROWS_TABLE} WHERE id = ?`)
  localDb.transaction(() => {
    for (const ids of remaining.values()) {
      for (const id of ids)
        remove.run(id)
    }
    for (const row of added)
      insert.run(paper.id, ...row)
  })()
}

/**
 * @description 写入一条附件文字行。
 * @param localDb 设备库读写连接。
 * @param attachment 附件登记行。
 * @param kind 命中来源类型。
 * @param page 页码；无页码时为空。
 * @param body 待索引文字。
 */
function insertText(localDb: Database.Database, attachment: AttachmentRow, kind: string, page: number | null, body: string): void {
  const text = normalizeText(body)
  if (!text)
    return
  statement(localDb, `INSERT INTO ${ROWS_TABLE} (paper_id, source_kind, source_id, file_name, page, body)
     VALUES (?, ?, ?, ?, ?, ?)`).run(attachment.paper_id, kind, attachment.id, attachment.file_name, page, text)
}

/**
 * @description 删除附件对应的 FTS 行。
 * @param localDb 设备库读写连接。
 * @param attachmentId 附件 id。
 */
function deleteAttachmentRows(localDb: Database.Database, attachmentId: string): void {
  statement(localDb, `DELETE FROM ${ROWS_TABLE} WHERE source_id = ? AND source_kind IN ('pdf', 'attachment')`).run(attachmentId)
}

/**
 * @description 记录附件索引失败并清除失效文本。
 * @param localDb 设备库读写连接。
 * @param attachment 附件登记行。
 * @param size 文件大小。
 * @param mtime 文件修改时间。
 * @param error 错误消息。
 */
function recordFileFailure(localDb: Database.Database, attachment: AttachmentRow, size: number, mtime: number, error: string): void {
  localDb.transaction(() => {
    deleteAttachmentRows(localDb, attachment.id)
    statement(localDb, `INSERT OR REPLACE INTO ${FILES_TABLE}
       (attachment_id, paper_id, file_name, file_size, file_mtime, state, error)
       VALUES (?, ?, ?, ?, ?, 'failed', ?)`).run(attachment.id, attachment.paper_id, attachment.file_name, size, mtime, error)
  })()
}

/**
 * @description 记录 PDF 提取断点（state='partial' + 已索引页码），中断后按页续传。
 * @param localDb 设备库读写连接。
 * @param attachment 附件登记行。
 * @param size 文件大小（当前校验值）。
 * @param mtime 文件修改时间（当前校验值）。
 * @param page 已索引到的页码。
 * @param total 总页数。
 */
function recordPartialPages(localDb: Database.Database, attachment: AttachmentRow, size: number, mtime: number, page: number, total: number): void {
  statement(localDb, `INSERT OR REPLACE INTO ${FILES_TABLE}
     (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
     VALUES (?, ?, ?, ?, ?, 'partial', NULL, ?, ?)`).run(attachment.id, attachment.paper_id, attachment.file_name, size, mtime, page, total)
}

/**
 * @description 经提取单点取 PDF 各页文本，经文献门控后逐页写入索引，逐页记录断点供中断续传。
 * @param localDb 设备库读写连接。
 * @param attachment 附件登记行。
 * @param filePath 已校验的附件绝对路径。
 * @param resumePage 续传起始页（从该页起提取）；全新提取时为 null。
 * @param size 校验用文件大小。
 * @param mtimeMs 校验用文件修改时间。
 * @param progress 进度记账与回传口。
 * @returns 本册总页数（终态记录用）。
 * @remarks 断点续传自中断页重启时文献越界状态重置，后续页由行首编号密度重新判定。
 */
async function indexPdf(
  localDb: Database.Database,
  attachment: AttachmentRow,
  filePath: string,
  resumePage: number | null,
  size: number,
  mtimeMs: number,
  progress: IndexProgressHandle,
): Promise<number> {
  const bytes = await readFile(filePath)
  const { total: pageCount, pages } = await extractPdfPages(bytes, resumePage ?? 1)
  let refsMode = false
  const writePages = localDb.transaction((batch: typeof pages) => {
    for (const { page, text } of batch) {
      const kept = referencesGate(text, refsMode)
      refsMode = kept.inRefs
      if (kept.text)
        insertText(localDb, attachment, 'pdf', page, kept.text)
    }
    recordPartialPages(localDb, attachment, size, mtimeMs, batch[batch.length - 1].page, pageCount)
  })
  for (let i = 0; i < pages.length; i += 8) {
    const batch = pages.slice(i, i + 8)
    writePages(batch)
    progress.page(batch[batch.length - 1].page, pageCount)
    progress.publish()
    await progress.yield()
  }
  return pageCount
}

/**
 * @description 根据文件版本复用或重建单个附件的文字索引。
 * @param localDb 设备库读写连接。
 * @param dataDir 存储根目录（附件路径构造）。
 * @param attachment 附件登记行。
 * @param progress 进度记账与回传口。
 * @returns 是否出现可记录的附件错误。
 */
export async function indexAttachment(
  localDb: Database.Database,
  dataDir: string,
  attachment: AttachmentRow,
  progress: IndexProgressHandle,
): Promise<{ error?: string }> {
  let filePath: string
  try {
    filePath = attachmentPathIn(dataDir, attachment.paper_id, attachment.file_name)
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    recordFileFailure(localDb, attachment, 0, 0, message)
    return { error: message }
  }
  let fileInfo: Awaited<ReturnType<typeof stat>>
  try {
    fileInfo = await stat(filePath)
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    recordFileFailure(localDb, attachment, 0, 0, message)
    return { error: message }
  }
  if (!fileInfo.isFile()) {
    const message = '附件路径不是普通文件'
    recordFileFailure(localDb, attachment, fileInfo.size, fileInfo.mtimeMs, message)
    return { error: message }
  }
  const previous = statement(localDb, `SELECT paper_id, file_name, file_size, file_mtime, state, indexed_pages, total_pages FROM ${FILES_TABLE} WHERE attachment_id = ?`)
    .get(attachment.id) as FileState | undefined
  const unchanged
    = previous != null
      && previous.file_name === attachment.file_name
      && previous.paper_id === attachment.paper_id
      && previous.file_size === fileInfo.size
      && previous.file_mtime === fileInfo.mtimeMs
  if (previous?.state === 'indexed' && unchanged)
    return {}
  // 文件未变且上次提取中断 → 从断页续传（已索引页行仍有效，不删除）
  const resumePage
    = previous?.state === 'partial' && unchanged
      ? (previous.indexed_pages ?? 0) + 1
      : null
  progress.currentFile(attachment.file_name)
  try {
    const ext = attachment.ext.toLowerCase()
    if (ext === 'pdf') {
      if (resumePage == null)
        deleteAttachmentIndex(localDb, attachment.id)
      const pageCount = await indexPdf(
        localDb,
        attachment,
        filePath,
        resumePage,
        fileInfo.size,
        fileInfo.mtimeMs,
        progress,
      )
      statement(localDb, `INSERT OR REPLACE INTO ${FILES_TABLE}
         (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
         VALUES (?, ?, ?, ?, ?, 'indexed', NULL, ?, ?)`).run(attachment.id, attachment.paper_id, attachment.file_name, fileInfo.size, fileInfo.mtimeMs, pageCount, pageCount)
    }
    else {
      const raw = await readFile(filePath, 'utf8')
      const body = ext === 'excalidraw'
        ? textFields(raw, [
            'text',
            'originalText',
            'label',
            'title',
            'description',
          ])
        : raw
      localDb.transaction(() => {
        deleteAttachmentRows(localDb, attachment.id)
        insertText(localDb, attachment, 'attachment', null, body)
        statement(localDb, `INSERT OR REPLACE INTO ${FILES_TABLE}
           (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
           VALUES (?, ?, ?, ?, ?, 'indexed', NULL, NULL, NULL)`).run(attachment.id, attachment.paper_id, attachment.file_name, fileInfo.size, fileInfo.mtimeMs)
      })()
    }
    return {}
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    console.warn(`附件文字索引失败 paper=${attachment.paper_id} file=${attachment.file_name}: ${message}`)
    recordFileFailure(localDb, attachment, fileInfo.size, fileInfo.mtimeMs, message)
    return { error: message }
  }
}

/**
 * @description 清理论文索引行：FTS 全部 kind 与附件版本状态。
 * @param localDb 设备库读写连接。
 * @param paperId 论文 id。
 */
export function deletePaperIndex(localDb: Database.Database, paperId: string): void {
  localDb.transaction(() => {
    statement(localDb, `DELETE FROM ${ROWS_TABLE} WHERE paper_id = ?`).run(paperId)
    statement(localDb, `DELETE FROM ${FILES_TABLE} WHERE paper_id = ?`).run(paperId)
  })()
}

/**
 * @description 删除附件对应的 FTS 行和版本状态。
 * @param localDb 设备库读写连接。
 * @param attachmentId 附件 id。
 */
export function deleteAttachmentIndex(localDb: Database.Database, attachmentId: string): void {
  localDb.transaction(() => {
    deleteAttachmentRows(localDb, attachmentId)
    statement(localDb, `DELETE FROM ${FILES_TABLE} WHERE attachment_id = ?`).run(attachmentId)
  })()
}
