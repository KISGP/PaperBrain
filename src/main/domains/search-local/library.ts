import type { LibrarySearchMatch, LibrarySearchProgress } from '@shared/search-local/types'
import type { WorkerResponse, WorkerSearchItem } from './protocol'
import { stat } from 'node:fs/promises'
// 检索 worker 进程内的本地文库全文检索服务：FTS 内容与附件版本状态在 local.sqlite，
// 论文/附件源数据经只读连接直查 server.sqlite（全库 WAL，多连接并发读安全）。
// 进度与终态经 post 回主进程转播；论文完整行由主进程回填，此处只回论文 id。
import { readFile } from 'fs-extra'
import { attachmentPathIn } from '../../infra/paths'
import { extractPdfPages } from '../../infra/pdfiumText'
import { buildExcerpt } from './excerpt'
import { TypoSuggest } from './typosuggest'

const PAGE_SIZE_MAX = 50
/** 每篇论文最终返回的证据行数。 */
const MATCH_LINES_MAX = 6
/** 参与摘录构造与去重的候选行数（去重后截回 MATCH_LINES_MAX）。 */
const EXCERPT_ROWS_MAX = 10
/** 索引数据格式版本：提取或入库语义变更时递增，不匹配即自动全量重建。 */
const INDEX_FORMAT_VERSION = '2'
const INDEXED_EXTS = new Set([
  'pdf',
  'txt',
  'md',
  'markdown',
  'tex',
  'csv',
  'excalidraw',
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
/** 连续扫描失败达到该次数后停止自动触发，手动刷新成功后恢复。 */
const FAIL_STREAK_MAX = 2
/** 页内 References/Bibliography 标题（命中即其后文本不入正文索引）。 */
const REFS_HEADING = /(?:^|\n)[ \t]*(?:references|bibliography|参考文献)[ \t]*(?=\n|$)/i
/** 纯文献页判定的行首编号行数下限。 */
const REFS_PAGE_MIN_LINES = 3
const REFS_NUM_LINE = /(?:^|\n)[ \t]*\[\d{1,3}\]/g

interface AttachmentRow {
  id: string
  paper_id: string
  file_name: string
  ext: string
}

interface PaperRow {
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
 * @description 同时携带论文排序信息和一处命中原文的查询行。
 */
interface FtsHit {
  paper_id: string
  cost: number
  score: number
  source_kind: string
  source_id: string | null
  file_name: string | null
  page: number | null
  // 命中所在索引行原文（摘录构造与跨行去重的输入）。
  body: string
  matched_text: string
  // 该行命中的全部检索词（\u001f 连接；主命中单列于 matched_text）。
  matched_terms: string | null
}

/**
 * @description 一篇论文内一条证据行的摘录产物。
 */
interface Evidence {
  row: FtsHit
  excerpt: string
  terms: string[]
}

interface FileState {
  file_size: number
  file_mtime: number
  state: string
  indexed_pages: number | null
  total_pages: number | null
}

/** 摘录互含判定阈值（归一化后字符数，短摘录不做互含判定）。 */
const DUP_EXCERPT_MIN = 80
/** 正文前缀取样长度与启用下限（短行不参与前缀判定）。 */
const DUP_BODY_PREFIX = 200
const DUP_BODY_PREFIX_MIN = 120
/** 批注行的入库分段分隔符（评注␟摘录…），查询端按它拆出去重与展示文本。 */
const ANNOTATION_SEP = '\u001F'

/**
 * @description 汇总一行命中的全部检索词，主命中排首。
 * @param row FTS 命中行。
 * @returns 去重后的检索词列表。
 */
function matchedTermsOf(row: FtsHit): string[] {
  const others = [
    ...new Set(
      (row.matched_terms ?? '').split(ANNOTATION_SEP).filter(term => term !== '' && term !== row.matched_text),
    ),
  ]
  return [row.matched_text, ...others]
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
 * @description 归一化文本：小写并压缩连续空白。
 * @param value 原文。
 * @returns 归一化文本。
 */
function normText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * @description 判定候选证据行是否与已收行重复：摘录互含（同段命中换行切片），或已收行
 * 正文前缀出现在候选行正文中（摘要行对应包含摘要的 PDF 页、参考文献行对应文献页）。
 * @param candidate 候选行的摘录与原文。
 * @param kept 该论文已收的证据行。
 * @returns 重复时为真。
 */
function isDuplicateEvidence(candidate: { excerpt: string, body: string }, kept: Evidence[]): boolean {
  const cExcerpt = normText(candidate.excerpt)
  const cBody = normText(candidate.body)
  for (const prev of kept) {
    const pExcerpt = normText(prev.excerpt)
    if (cExcerpt === pExcerpt)
      return true
    if (
      cExcerpt.length >= DUP_EXCERPT_MIN
      && pExcerpt.length >= DUP_EXCERPT_MIN
      && (cExcerpt.includes(pExcerpt) || pExcerpt.includes(cExcerpt))
    ) {
      return true
    }
    // 批注行的正文探针取摘录部分（分隔符后的段），用户评注不参与比对。
    const prevBody
      = prev.row.source_kind === 'annotation'
        ? prev.row.body.split(ANNOTATION_SEP).slice(1).join(' ')
        : prev.row.body
    const pPrefix = normText(prevBody).slice(0, DUP_BODY_PREFIX)
    if (pPrefix.length >= DUP_BODY_PREFIX_MIN && cBody.includes(pPrefix))
      return true
  }
  return false
}

/**
 * @description 本地文库全文检索服务（运行于检索 worker 进程）。
 */
export class LibrarySearch {
  private ready = false
  private suggest: TypoSuggest | undefined
  private scanRunning = false
  private scanFinished = false
  private failStreak = 0
  private blocked = false
  /** 增量脏集：已定位受影响论文的写路径逐篇登记；无参置脏（字典/批量/同步）置全库标记。 */
  private dirtyIds = new Set<string>()
  private dirtyAll = false
  private lastProgressAt = 0
  private lastProgressCompleted = -1
  private progress: LibrarySearchProgress = {
    indexing: false,
    total: 0,
    completed: 0,
    failed: 0,
  }

  /**
   * @description 创建 worker 进程内的本地全文检索服务。
   * @param serverDb 主库只读连接。
   * @param localDb 设备库读写连接（FTS、附件版本表与拼写词表）。
   * @param dataDir 存储根目录（附件路径构造与库文件定位）。
   * @param post 向主进程回传消息的出口。
   */
  constructor(
    private readonly serverDb: Db,
    private readonly localDb: Db,
    private readonly dataDir: string,
    private readonly post: (msg: WorkerResponse) => void,
  ) {}

  /**
   * @description 登记文库变更：指定论文走增量脏集，无参为全库重扫。
   * @param paperIds 受影响论文 id；缺省视为全库变更。
   * @remarks 扫描期间的变更合并到下一轮；连续失败被阻断时只登记变更。
   */
  markDirty(paperIds?: string[]): void {
    if (paperIds == null) {
      this.dirtyAll = true
    }
    else {
      for (const id of paperIds) {
        if (id)
          this.dirtyIds.add(id)
      }
    }
    if (!this.blocked)
      this.kickScan()
  }

  /**
   * @description 搜索本地文库并按论文分组返回命中摘录。
   * @param query 空白分隔的检索词。
   * @param cursor 页码偏移游标。
   * @param limit 单页论文数。
   * @returns 本页命中、续页状态和索引进度；论文完整行由主进程回填。
   * @remarks 索引待刷新时自动触发扫描；连续失败被阻断后不再自动触发（refresh 手动重试）。
   */
  search(query: string, cursor: string | null, limit: number): {
    items: WorkerSearchItem[]
    hasMore: boolean
    next: string | null
    progress: LibrarySearchProgress
  } {
    this.ensureSchema()
    if (!this.blocked)
      this.kickScan()
    const terms = [
      ...new Set(query.trim().split(/\s+/u).filter(Boolean)),
    ]
    if (!terms.length) {
      return {
        items: [],
        hasMore: false,
        next: null,
        progress: this.snapshotProgress(),
      }
    }

    const safeLimit = Math.max(1, Math.min(PAGE_SIZE_MAX, Math.floor(limit) || 20))
    const offset = Math.max(0, Number.parseInt(cursor ?? '0', 10) || 0)
    const variants = terms.flatMap((term, index) => [
      { index, text: term, cost: 0 },
      ...(this.suggest?.candidates(term) ?? []).map(({ word, distance }) =>
        ({
          index,
          text: word,
          cost: Math.max(1, distance),
        })),
    ]).map(variant => ({
      ...variant,
      phrase: [...variant.text].length >= 3
        ? this.ftsPhrase(variant.text)
        : null,
    }))
    const rows = this.readPage(JSON.stringify(variants), terms.length, safeLimit + 1, offset)
    const hits = new Map<string, FtsHit[]>()
    for (const row of rows) {
      const paperHits = hits.get(row.paper_id)
      if (paperHits)
        paperHits.push(row)
      else hits.set(row.paper_id, [row])
    }

    const hasMore = hits.size > safeLimit
    const items = [...hits].slice(0, safeLimit).map(([paperId, paperHits]) => {
      const kept: Evidence[] = []
      for (const row of paperHits) {
        if (kept.length >= MATCH_LINES_MAX)
          break
        // 同来源同位置的行只收一条（同名附件重复入库、同页重复索引等）。
        const samePlace = kept.some(
          prev =>
            prev.row.source_kind === row.source_kind
            && prev.row.file_name === row.file_name
            && prev.row.page === row.page,
        )
        if (samePlace)
          continue
        const terms = matchedTermsOf(row)
        // 分段分隔符只用于入库结构，摘录与去重比较统一还原为空格（等长替换不移动命中位置）。
        const excerpt = buildExcerpt({ body: row.body, terms }).replaceAll(ANNOTATION_SEP, ' ')
        if (isDuplicateEvidence({ excerpt, body: row.body }, kept))
          continue
        kept.push({ row, excerpt, terms })
      }
      const matches: LibrarySearchMatch[] = kept.map(({ row, excerpt, terms }) => ({
        sourceKind: row.source_kind,
        sourceId: row.source_id,
        fileName: row.file_name,
        page: row.page,
        excerpt,
        matchedTerms: terms,
      }))
      return {
        paperId,
        matches,
        score: paperHits[0].score,
        approximate: paperHits[0].cost > 0,
      }
    })

    return {
      items,
      hasMore,
      next: hasMore
        ? String(offset + safeLimit)
        : null,
      progress: this.snapshotProgress(),
    }
  }

  /**
   * @description 请求刷新元数据与附件索引，并立即返回当前进度。
   * @returns 当前索引进度。
   * @remarks 刷新是显式意愿，不受连续失败阻断；扫描成功即解除阻断。
   */
  refresh(): LibrarySearchProgress {
    this.ensureSchema()
    this.kickScan()
    return this.snapshotProgress()
  }

  /**
   * @description 建立本地 FTS 表、附件版本表（含断页进度）与拼写词表。
   */
  private ensureSchema(): void {
    if (this.ready)
      return
    this.localDb.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS library_search_fts USING fts5(
        paper_id UNINDEXED,
        source_kind UNINDEXED,
        source_id UNINDEXED,
        file_name UNINDEXED,
        page UNINDEXED,
        body,
        tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS library_search_files (
        attachment_id TEXT PRIMARY KEY,
        paper_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        file_mtime REAL NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        indexed_pages INTEGER,
        total_pages INTEGER
      );
      CREATE TABLE IF NOT EXISTS library_search_vocab (
        word TEXT PRIMARY KEY,
        freq INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS library_search_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) WITHOUT ROWID;`,
    )
    const meta = this.localDb
      .prepare('SELECT value FROM library_search_meta WHERE key = \'index_format\'')
      .get() as { value: string } | undefined
    if (meta?.value !== INDEX_FORMAT_VERSION) {
      // 提取/入库语义已变：清空索引与断点表，启动后的全量扫描按新语义重建（不删库）。
      this.localDb.exec('DELETE FROM library_search_fts; DELETE FROM library_search_files;')
      this.localDb
        .prepare('INSERT OR REPLACE INTO library_search_meta (key, value) VALUES (\'index_format\', ?)')
        .run(INDEX_FORMAT_VERSION)
    }
    this.suggest = new TypoSuggest(this.localDb)
    this.ready = true
  }

  /**
   * @description 是否还有尚未纳入扫描的文库变更。
   */
  private get hasDirtyChanges(): boolean {
    return this.dirtyAll || this.dirtyIds.size > 0
  }

  /**
   * @description 启动一次索引刷新，并在结束后处理期间累积的变更。
   */
  private kickScan(): void {
    if (this.scanRunning || (this.scanFinished && !this.hasDirtyChanges))
      return
    this.scanRunning = true
    this.progress = {
      indexing: true,
      total: 0,
      completed: 0,
      failed: 0,
    }
    this.publishProgress(true)
    void this.runScan()
      .catch((error: unknown) => {
        const message = error instanceof Error
          ? error.message
          : String(error)
        this.scanFinished = false
        this.failStreak += 1
        if (this.failStreak >= FAIL_STREAK_MAX)
          this.blocked = true
        this.progress = { ...this.progress, indexing: false, error: message }
        this.publishProgress(true)
        this.post({ type: 'scan:failed', message })
      })
      .finally(() => {
        this.scanRunning = false
        if (!this.blocked && this.hasDirtyChanges)
          this.kickScan()
      })
  }

  /**
   * @description 首次建索引、全库变更或上一轮扫描异常退出时全量扫描，否则只重建脏集论文。
   */
  private async runScan(): Promise<void> {
    const full = !this.scanFinished || this.dirtyAll
    if (full) {
      this.dirtyAll = false
      this.dirtyIds.clear()
      await this.runFullScan()
    }
    else {
      const ids = [...this.dirtyIds]
      this.dirtyIds.clear()
      await this.runIncrementalScan(ids)
    }
    this.failStreak = 0
    this.blocked = false
  }

  /**
   * @description 清理论文索引行：FTS 全部 kind 与附件版本状态。
   * @param paperId 论文 id。
   */
  private deletePaperIndex(paperId: string): void {
    this.localDb.prepare('DELETE FROM library_search_fts WHERE paper_id = ?').run(paperId)
    this.localDb.prepare('DELETE FROM library_search_files WHERE paper_id = ?').run(paperId)
  }

  /**
   * @description 全量扫描：刷新论文元数据和附件文本，并清理已删除条目的索引。
   */
  private async runFullScan(): Promise<void> {
    const papers = this.serverDb.prepare(
      `SELECT p.id, p.title, p.authors, p.abstract, p.doi, p.comment, p.url,
              p.bibtex, p.volume, p.issue, p.pages, p.year, v.name AS venue
       FROM papers p
       INNER JOIN items i ON i.id = p.id
       LEFT JOIN venues v ON v.id = p.venue_id
       WHERE p.deleted = 0 AND i.deleted = 0
       ORDER BY p.id`,
    ).all() as PaperRow[]
    const attachments = this.serverDb.prepare(
      `SELECT a.id, a.item_id AS paper_id, a.file_name, a.ext
       FROM attachments a
       INNER JOIN papers p ON p.id = a.item_id
       INNER JOIN items i ON i.id = p.id
       WHERE a.deleted = 0 AND p.deleted = 0 AND i.deleted = 0
       ORDER BY a.item_id, a.file_name`,
    ).all() as AttachmentRow[]
    const supportedAttachments = attachments.filter(row => INDEXED_EXTS.has(row.ext.toLowerCase()))
    const paperIds = new Set(papers.map(paper => paper.id))
    const attachmentIds = new Set(supportedAttachments.map(row => row.id))
    this.progress = {
      indexing: true,
      total: papers.length + supportedAttachments.length,
      completed: 0,
      failed: 0,
    }
    this.publishProgress(true)

    const indexedPaperIds = this.localDb
      .prepare('SELECT DISTINCT paper_id FROM library_search_fts')
      .all() as Array<{ paper_id: string }>
    for (const row of indexedPaperIds) {
      if (!paperIds.has(row.paper_id))
        this.deletePaperIndex(row.paper_id)
    }
    const knownFiles = this.localDb
      .prepare('SELECT attachment_id, paper_id FROM library_search_files')
      .all() as Array<{ attachment_id: string, paper_id: string }>
    for (const row of knownFiles) {
      if (!attachmentIds.has(row.attachment_id) || !paperIds.has(row.paper_id)) {
        this.deleteAttachmentIndex(row.attachment_id)
      }
    }

    for (const paper of papers) {
      try {
        this.indexMetadata(paper)
      }
      catch (error) {
        this.progress.failed += 1
        console.error(`论文元数据索引失败 paper=${paper.id}: ${String((error as Error)?.message ?? error)}`)
      }
      this.progress.completed += 1
      this.publishProgress()
      await this.yieldToMain()
    }
    for (const attachment of supportedAttachments) {
      const result = await this.indexAttachment(attachment)
      if (result.error)
        this.progress.failed += 1
      this.progress.completed += 1
      this.publishProgress()
      await this.yieldToMain()
    }
    await this.suggest?.rebuild()
    this.finishScan()
  }

  /**
   * @description 增量扫描：刷新脏集内论文的元数据与附件文本，并清理失效索引。
   * @param ids 受影响论文 id。
   */
  private async runIncrementalScan(ids: string[]): Promise<void> {
    if (!ids.length)
      return
    const placeholders = ids.map(() => '?').join(', ')
    const papers = this.serverDb.prepare(
      `SELECT p.id, p.title, p.authors, p.abstract, p.doi, p.comment, p.url,
              p.bibtex, p.volume, p.issue, p.pages, p.year, v.name AS venue
       FROM papers p
       INNER JOIN items i ON i.id = p.id
       LEFT JOIN venues v ON v.id = p.venue_id
       WHERE p.deleted = 0 AND i.deleted = 0 AND p.id IN (${placeholders})
       ORDER BY p.id`,
    ).all(...ids) as PaperRow[]
    const attachments = this.serverDb.prepare(
      `SELECT a.id, a.item_id AS paper_id, a.file_name, a.ext
       FROM attachments a
       INNER JOIN papers p ON p.id = a.item_id
       INNER JOIN items i ON i.id = p.id
       WHERE a.deleted = 0 AND p.deleted = 0 AND i.deleted = 0 AND a.item_id IN (${placeholders})
       ORDER BY a.item_id, a.file_name`,
    ).all(...ids) as AttachmentRow[]
    const supportedAttachments = attachments.filter(row => INDEXED_EXTS.has(row.ext.toLowerCase()))
    const attachmentIds = new Set(supportedAttachments.map(row => row.id))
    const foundIds = new Set(papers.map(paper => paper.id))
    for (const id of ids) {
      if (!foundIds.has(id))
        this.deletePaperIndex(id)
    }
    const knownFiles = this.localDb.prepare<string[], { attachment_id: string }>(
      `SELECT attachment_id FROM library_search_files WHERE paper_id IN (${placeholders})`,
    ).all(...ids)
    for (const row of knownFiles) {
      if (!attachmentIds.has(row.attachment_id))
        this.deleteAttachmentIndex(row.attachment_id)
    }
    this.progress = {
      indexing: true,
      total: papers.length + supportedAttachments.length,
      completed: 0,
      failed: 0,
    }
    this.publishProgress(true)

    for (const paper of papers) {
      try {
        this.indexMetadata(paper)
      }
      catch (error) {
        this.progress.failed += 1
        console.error(`论文元数据索引失败 paper=${paper.id}: ${String((error as Error)?.message ?? error)}`)
      }
      this.progress.completed += 1
      this.publishProgress()
      await this.yieldToMain()
    }
    for (const attachment of supportedAttachments) {
      const result = await this.indexAttachment(attachment)
      if (result.error)
        this.progress.failed += 1
      this.progress.completed += 1
      this.publishProgress()
      await this.yieldToMain()
    }
    this.finishScan()
  }

  /**
   * @description 结束一轮扫描：置完成标记并广播终态进度。
   */
  private finishScan(): void {
    this.progress = {
      ...this.progress,
      indexing: false,
      currentFile: undefined,
      currentPage: undefined,
      totalPages: undefined,
    }
    this.scanFinished = true
    this.publishProgress(true)
  }

  /**
   * @description 替换单篇论文的结构化文字索引。
   * @param paper 论文元数据行。
   */
  private indexMetadata(paper: PaperRow): void {
    const db = this.serverDb
    const local = this.localDb
    const deleteKinds = METADATA_KINDS.map(() => '?').join(', ')
    local.prepare(`DELETE FROM library_search_fts WHERE paper_id = ? AND source_kind IN (${deleteKinds})`)
      .run(paper.id, ...METADATA_KINDS)
    const insert = local.prepare(
      `INSERT INTO library_search_fts (paper_id, source_kind, source_id, file_name, page, body)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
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

    const attachmentRows = db.prepare(
      'SELECT id, file_name FROM attachments WHERE item_id = ? AND deleted = 0',
    ).all(paper.id) as Array<{ id: string, file_name: string }>
    for (const row of attachmentRows) add('attachment_name', row.id, row.file_name, null, row.file_name)

    const tagRows = db.prepare(
      `SELECT t.id, t.name FROM item_tags it INNER JOIN tags t ON t.id = it.tag_id
       WHERE it.item_id = ? AND it.deleted = 0 AND t.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, name: string }>
    for (const row of tagRows) add('tag', row.id, null, null, row.name)
    const groupRows = db.prepare(
      `SELECT g.id, g.name FROM item_groups ig INNER JOIN groups g ON g.id = ig.group_id
       WHERE ig.item_id = ? AND ig.deleted = 0 AND g.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, name: string }>
    for (const row of groupRows) add('group', row.id, null, null, row.name)

    const annotations = db.prepare(
      `SELECT a.id, a.page, a.comment, a.segments, att.id AS attachment_id, att.file_name
       FROM annotations a INNER JOIN attachments att ON att.id = a.attachment_id
       WHERE att.item_id = ? AND a.deleted = 0 AND att.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, page: number, comment: string | null, segments: string | null, attachment_id: string, file_name: string }>
    for (const row of annotations) {
      // 结构化入库：首段恒为评注位（可为空串），其后是摘录段；查询端去重只取摘录段比对。
      add('annotation', row.attachment_id, row.file_name, row.page, [
        row.comment ?? '',
        ...this.textFields(row.segments, ['text']),
      ].join(ANNOTATION_SEP))
    }

    const figures = db.prepare(
      `SELECT f.id, f.page, f.caption, att.id AS attachment_id, att.file_name
       FROM figures f INNER JOIN attachments att ON att.id = f.attachment_id
       WHERE f.paper_id = ? AND f.deleted = 0 AND att.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, page: number, caption: string | null, attachment_id: string, file_name: string }>
    for (const row of figures) add('figure', row.attachment_id, row.file_name, row.page, row.caption)

    const formulas = db.prepare(
      `SELECT f.id, f.page, f.latex, att.id AS attachment_id, att.file_name
       FROM formulas f INNER JOIN attachments att ON att.id = f.attachment_id
       WHERE f.paper_id = ? AND f.deleted = 0 AND att.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, page: number, latex: string, attachment_id: string, file_name: string }>
    for (const row of formulas) add('formula', row.attachment_id, row.file_name, row.page, row.latex)

    const references = db.prepare(
      `SELECT r.id, r.page, r.raw, att.id AS attachment_id, att.file_name
       FROM paper_refs r INNER JOIN attachments att ON att.id = r.attachment_id
       WHERE r.paper_id = ? AND r.deleted = 0 AND att.deleted = 0`,
    ).all(paper.id) as Array<{ id: string, page: number, raw: string, attachment_id: string, file_name: string }>
    for (const row of references) add('reference', row.attachment_id, row.file_name, row.page, row.raw)

    const outlines = db.prepare(
      `SELECT o.nodes, att.id AS attachment_id, att.file_name
       FROM attachment_outlines o INNER JOIN attachments att ON att.id = o.attachment_id
       WHERE att.item_id = ? AND o.deleted = 0 AND att.deleted = 0`,
    ).all(paper.id) as Array<{ nodes: string, attachment_id: string, file_name: string }>
    for (const row of outlines) add('outline', row.attachment_id, row.file_name, null, this.textFields(row.nodes, ['title', 'text', 'label']))

    const write = local.transaction(() => {
      for (const [kind, sourceId, fileName, page, body] of rows) {
        insert.run(paper.id, kind, sourceId, fileName, page, body)
      }
    })
    write()
  }

  /**
   * @description 根据文件版本复用或重建单个附件的文字索引。
   * @param attachment 附件登记行。
   * @returns 是否出现可记录的附件错误。
   */
  private async indexAttachment(attachment: AttachmentRow): Promise<{ error?: string }> {
    let filePath: string
    try {
      filePath = attachmentPathIn(this.dataDir, attachment.paper_id, attachment.file_name)
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      this.recordFileFailure(attachment, 0, 0, message)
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
      this.recordFileFailure(attachment, 0, 0, message)
      return { error: message }
    }
    if (!fileInfo.isFile()) {
      const message = '附件路径不是普通文件'
      this.recordFileFailure(attachment, fileInfo.size, fileInfo.mtimeMs, message)
      return { error: message }
    }
    const previous = this.localDb
      .prepare(
        'SELECT file_size, file_mtime, state, indexed_pages, total_pages FROM library_search_files WHERE attachment_id = ?',
      )
      .get(attachment.id) as FileState | undefined
    const unchanged
      = previous != null
        && previous.file_size === fileInfo.size
        && previous.file_mtime === fileInfo.mtimeMs
    if (previous?.state === 'indexed' && unchanged)
      return {}
    // 文件未变且上次提取中断 → 从断页续传（已索引页行仍有效，不删除）
    const resumePage
      = previous?.state === 'partial' && unchanged
        ? (previous.indexed_pages ?? 0) + 1
        : null
    if (resumePage == null)
      this.deleteAttachmentRows(attachment.id)
    this.progress.currentFile = attachment.file_name
    this.progress.currentPage = undefined
    this.progress.totalPages = undefined
    this.publishProgress()
    try {
      const ext = attachment.ext.toLowerCase()
      if (ext === 'pdf') {
        const pageCount = await this.indexPdf(
          attachment,
          filePath,
          resumePage,
          fileInfo.size,
          fileInfo.mtimeMs,
        )
        this.localDb.prepare(
          `INSERT OR REPLACE INTO library_search_files
           (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
           VALUES (?, ?, ?, ?, ?, 'indexed', NULL, ?, ?)`,
        ).run(attachment.id, attachment.paper_id, attachment.file_name, fileInfo.size, fileInfo.mtimeMs, pageCount, pageCount)
      }
      else {
        const raw = await readFile(filePath, 'utf8')
        const body = ext === 'excalidraw'
          ? this.canvasText(raw)
          : raw
        this.insertText(attachment, 'attachment', null, body)
        this.localDb.prepare(
          `INSERT OR REPLACE INTO library_search_files
           (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
           VALUES (?, ?, ?, ?, ?, 'indexed', NULL, NULL, NULL)`,
        ).run(attachment.id, attachment.paper_id, attachment.file_name, fileInfo.size, fileInfo.mtimeMs)
      }
      return {}
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      console.warn(`附件文字索引失败 paper=${attachment.paper_id} file=${attachment.file_name}: ${message}`)
      this.recordFileFailure(attachment, fileInfo.size, fileInfo.mtimeMs, message)
      return { error: message }
    }
  }

  /**
   * @description 经提取单点取 PDF 各页文本，经文献门控后逐页写入索引，逐页记录断点供中断续传。
   * @param attachment 附件登记行。
   * @param filePath 已校验的附件绝对路径。
   * @param resumePage 续传起始页（从该页起提取）；全新提取时为 null。
   * @param size 校验用文件大小。
   * @param mtimeMs 校验用文件修改时间。
   * @returns 本册总页数（终态记录用）。
   * @remarks 断点续传自中断页重启时文献越界状态重置，后续页由行首编号密度重新判定。
   */
  private async indexPdf(
    attachment: AttachmentRow,
    filePath: string,
    resumePage: number | null,
    size: number,
    mtimeMs: number,
  ): Promise<number> {
    const bytes = await readFile(filePath)
    const { total: pageCount, pages } = await extractPdfPages(bytes, resumePage ?? 1)
    this.progress.totalPages = pageCount
    let refsMode = false
    for (const { page: pageNumber, text } of pages) {
      const kept = referencesGate(text, refsMode)
      refsMode = kept.inRefs
      if (kept.text)
        this.insertText(attachment, 'pdf', pageNumber, kept.text)
      this.progress.currentPage = pageNumber
      this.recordPartialPages(attachment, size, mtimeMs, pageNumber, pageCount)
      if (pageNumber % 8 === 0 || pageNumber === pageCount) {
        this.publishProgress()
        await this.yieldToMain()
      }
    }
    return pageCount
  }

  /**
   * @description 记录 PDF 提取断点（state='partial' + 已索引页码），中断后按页续传。
   * @param attachment 附件登记行。
   * @param size 文件大小（当前校验值）。
   * @param mtime 文件修改时间（当前校验值）。
   * @param page 已索引到的页码。
   * @param total 总页数。
   */
  private recordPartialPages(attachment: AttachmentRow, size: number, mtime: number, page: number, total: number): void {
    this.localDb.prepare(
      `INSERT OR REPLACE INTO library_search_files
       (attachment_id, paper_id, file_name, file_size, file_mtime, state, error, indexed_pages, total_pages)
       VALUES (?, ?, ?, ?, ?, 'partial', NULL, ?, ?)`,
    ).run(attachment.id, attachment.paper_id, attachment.file_name, size, mtime, page, total)
  }

  /**
   * @description 写入一条附件文字行。
   * @param attachment 附件登记行。
   * @param kind 命中来源类型。
   * @param page 页码；无页码时为空。
   * @param body 待索引文字。
   */
  private insertText(attachment: AttachmentRow, kind: string, page: number | null, body: string): void {
    const text = this.normalizeText(body)
    if (!text)
      return
    this.localDb.prepare(
      `INSERT INTO library_search_fts (paper_id, source_kind, source_id, file_name, page, body)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(attachment.paper_id, kind, attachment.id, attachment.file_name, page, text)
  }

  /**
   * @description 从 Excalidraw JSON 读取画布中有显示意义的文字字段。
   * @param raw 画布 JSON 文本。
   * @returns 合并后的可检索文本。
   */
  private canvasText(raw: string): string {
    return this.textFields(raw, [
      'text',
      'originalText',
      'label',
      'title',
      'description',
    ])
  }

  /**
   * @description 从 JSON 文本中提取指定字段的字符串值。
   * @param raw JSON 原文。
   * @param fields 可见文字字段名。
   * @returns 合并后的字符串值；无效 JSON 时返回空字符串。
   */
  private textFields(raw: string | null, fields: string[]): string {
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
  private normalizeText(value: string): string {
    return value
      .replace(/[\u0000-\u0008\v\f\u000E-\u001F\u007F]/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  /**
   * @description 删除附件对应的 FTS 行和版本状态。
   * @param attachmentId 附件 id。
   */
  private deleteAttachmentIndex(attachmentId: string): void {
    this.deleteAttachmentRows(attachmentId)
    this.localDb.prepare('DELETE FROM library_search_files WHERE attachment_id = ?').run(attachmentId)
  }

  /**
   * @description 删除附件对应的 FTS 行。
   * @param attachmentId 附件 id。
   */
  private deleteAttachmentRows(attachmentId: string): void {
    this.localDb.prepare(
      'DELETE FROM library_search_fts WHERE source_id = ? AND source_kind IN (\'pdf\', \'attachment\')',
    ).run(attachmentId)
  }

  /**
   * @description 记录附件索引失败并清除失效文本。
   * @param attachment 附件登记行。
   * @param size 文件大小。
   * @param mtime 文件修改时间。
   * @param error 错误消息。
   */
  private recordFileFailure(attachment: AttachmentRow, size: number, mtime: number, error: string): void {
    this.deleteAttachmentRows(attachment.id)
    this.localDb.prepare(
      `INSERT OR REPLACE INTO library_search_files
       (attachment_id, paper_id, file_name, file_size, file_mtime, state, error)
       VALUES (?, ?, ?, ?, ?, 'failed', ?)`,
    ).run(attachment.id, attachment.paper_id, attachment.file_name, size, mtime, error)
  }

  /**
   * @description 对每篇论文按各词的最低纠错代价排序，返回候选命中行（含行原文与全部命中词，
   * 摘录由调用方构造）。
   * @param variants 包含原词与候选词的 JSON，各候选沿用原词序号。
   * @param termCount 论文必须命中的原词数。
   * @param limit 结果上限，含用于判断是否还有下一页的额外记录。
   * @param offset 跳过的论文数。
   */
  private readPage(variants: string, termCount: number, limit: number, offset: number): FtsHit[] {
    return this.localDb.prepare<[string, number, number, number, number], FtsHit>(
      `WITH variants AS (
         SELECT json_extract(value, '$.index') AS term_index, json_extract(value, '$.text') AS text,
                json_extract(value, '$.phrase') AS phrase, json_extract(value, '$.cost') AS cost
         FROM json_each(?)
       ), hits AS MATERIALIZED (
         SELECT v.term_index, v.text, v.cost, f.rowid AS row_id, f.paper_id, f.source_kind
         FROM variants v CROSS JOIN library_search_fts f
         WHERE v.phrase IS NOT NULL AND f.body MATCH v.phrase
         UNION ALL
         SELECT v.term_index, v.text, v.cost, f.rowid, f.paper_id, f.source_kind
         FROM variants v CROSS JOIN library_search_fts f
         WHERE v.phrase IS NULL AND instr(lower(f.body), lower(v.text)) > 0
       ), best_terms AS MATERIALIZED (
         SELECT paper_id, term_index, MIN(cost) AS cost FROM hits GROUP BY paper_id, term_index
       ), qualified AS (
         SELECT paper_id, SUM(cost) AS cost FROM best_terms GROUP BY paper_id HAVING COUNT(*) = ?
       ), best_rows AS MATERIALIZED (
         SELECT h.*, CASE h.source_kind
           WHEN 'title' THEN 100 WHEN 'venue' THEN 90 WHEN 'tag' THEN 85 WHEN 'group' THEN 80
           WHEN 'authors' THEN 75 WHEN 'bibliographic' THEN 70 WHEN 'abstract' THEN 60
           WHEN 'attachment_name' THEN 50 WHEN 'annotation' THEN 40 WHEN 'figure' THEN 35
           WHEN 'outline' THEN 30 WHEN 'formula' THEN 25 WHEN 'reference' THEN 20
           WHEN 'attachment' THEN 15 ELSE 10 END AS weight
         FROM hits h INNER JOIN best_terms b USING (paper_id, term_index, cost)
       ), page_results AS MATERIALIZED (
         SELECT q.paper_id, q.cost, MAX(r.weight) * 1000 + COUNT(DISTINCT r.row_id) AS score
         FROM qualified q INNER JOIN best_rows r USING (paper_id)
         GROUP BY q.paper_id, q.cost ORDER BY q.cost, score DESC, q.paper_id LIMIT ? OFFSET ?
       ), page_hits AS (
         SELECT r.*, ROW_NUMBER() OVER (
           PARTITION BY r.row_id ORDER BY (r.cost > 0) DESC, r.cost, r.term_index, r.text
         ) AS row_match
         FROM page_results p INNER JOIN best_rows r USING (paper_id)
       ), excerpts AS (
         SELECT paper_id, row_id, text, ROW_NUMBER() OVER (
           PARTITION BY paper_id ORDER BY (cost > 0) DESC, weight DESC, cost, row_id
         ) AS match_number
         FROM page_hits WHERE row_match = 1
       )
       SELECT p.paper_id, p.cost, p.score, f.source_kind, f.source_id, f.file_name, f.page,
              f.body AS body, e.text AS matched_text,
              (SELECT group_concat(h2.text, char(31)) FROM page_hits h2 WHERE h2.row_id = e.row_id) AS matched_terms
       FROM page_results p INNER JOIN excerpts e USING (paper_id)
       CROSS JOIN library_search_fts f ON f.rowid = e.row_id
       WHERE e.match_number <= ? ORDER BY p.cost, p.score DESC, p.paper_id, e.match_number`,
    ).all(variants, termCount, limit, offset, EXCERPT_ROWS_MAX)
  }

  /**
   * @description 把纯文本检索词编码为 FTS5 短语。
   */
  private ftsPhrase(term: string): string {
    return `"${term.replaceAll('"', '""')}"`
  }

  /**
   * @description 复制当前索引状态，避免调用方观察到后续修改。
   * @returns 当前进度快照。
   */
  private snapshotProgress(): LibrarySearchProgress {
    return { ...this.progress }
  }

  /**
   * @description 按进度变化向主进程节流回传。
   * @param force 是否立即发送进度。
   */
  private publishProgress(force = false): void {
    const now = Date.now()
    const terminal = !this.progress.indexing
    if (
      !force
      && !terminal
      && this.lastProgressCompleted >= 0
      && this.progress.completed - this.lastProgressCompleted < 50
      && now - this.lastProgressAt < 2000
    ) {
      return
    }
    this.lastProgressAt = now
    this.lastProgressCompleted = this.progress.completed
    this.post({
      type: 'progress',
      progress: this.snapshotProgress(),
    })
  }

  /**
   * @description 让出事件循环，使扫描期间 worker 内长任务可分片执行。
   */
  private yieldToMain(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve))
  }
}

/**
 * @description better-sqlite3 连接类型。
 */
type Db = import('better-sqlite3').Database
