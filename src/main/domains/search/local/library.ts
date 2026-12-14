/**
 * @description 检索 worker 进程内的本地文库全文检索编排：FTS 内容与附件版本状态在 local.sqlite，
 * 论文/附件源数据经只读连接直查 server.sqlite（全库 WAL，多连接并发读安全）。
 * 进度与终态经 post 回主进程转播；论文完整行由主进程回填，此处只回论文 id。
 * schema/写入/扫描/查询分见 schema.ts / indexing.ts / scanning.ts / query.ts。
 */

import type Database from 'better-sqlite3'
import { setImmediate } from 'node:timers/promises'
import { buildExcerpt } from '@main/domains/search/local/excerpt'
import { type IndexProgressHandle } from '@main/domains/search/local/indexing'
import { type IndexChange, type WorkerResponse, type WorkerSearchItem } from '@main/domains/search/local/protocol'
import { DEFAULT_PAGE_SIZE, type Evidence, type FtsHit, ftsPhrase, isDuplicateEvidence, MATCH_LINES_MAX, matchedTermsOf, PAGE_SIZE_MAX, readPage } from '@main/domains/search/local/query'
import { scanScope } from '@main/domains/search/local/scanning'
import { ANNOTATION_SEP, createSchema, gramToken } from '@main/domains/search/local/schema'
import { TypoSuggest } from '@main/domains/search/local/typosuggest'
import { type LibrarySearchMatch, type LibrarySearchProgress } from '@shared/search/local/types'

/** 连续扫描失败达到该次数后停止自动触发，手动刷新成功后恢复。 */
const FAIL_STREAK_MAX = 2
/** 进度节流阈值：完成数增量与时间间隔同时越过才回传（终态/强制除外）。 */
const PROGRESS_MIN_STEP = 50
const PROGRESS_MIN_INTERVAL_MS = 2000

/**
 * @description 本地文库全文检索服务（运行于检索 worker 进程）：脏登记与扫描调度、
 * 查询编排与证据挑选、进度节流回传；写入/遍历/SQL 细节在伴生模块。
 */
export class LibrarySearch {
  private ready = false
  private suggest: TypoSuggest | undefined
  private scanRunning = false
  private bootstrap = false
  private checkFiles = true
  private retryFiles = false
  private pending = true
  private attempted = new Set<string>()
  private failStreak = 0
  private blocked = false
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
    private readonly serverDb: Database.Database,
    private readonly localDb: Database.Database,
    private readonly dataDir: string,
    private readonly post: (msg: WorkerResponse) => void,
  ) {}

  /** 进度记账与回传口（indexing/scanning 经此回写，节流在 publishProgress 统一）。 */
  private readonly progressHandle: IndexProgressHandle = {
    begin: (total) => {
      this.progress = {
        indexing: true,
        total,
        completed: 0,
        failed: 0,
      }
      this.publishProgress(true)
    },
    step: (failed) => {
      this.progress.completed += 1
      if (failed)
        this.progress.failed += 1
      this.publishProgress()
    },
    currentFile: (name) => {
      this.progress.currentFile = name
      this.progress.currentPage = undefined
      this.progress.totalPages = undefined
      this.publishProgress()
    },
    page: (page, total) => {
      this.progress.currentPage = page
      this.progress.totalPages = total
    },
    publish: force => this.publishProgress(force),
    yield: () => setImmediate(),
  }

  /**
   * @description 通知进程消费主库变更，扫描中的通知合并到下一轮。
   */
  markDirty(): void {
    this.pending = true
    if (this.ready && !this.blocked)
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
    has_more: boolean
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
        has_more: false,
        next: null,
        progress: this.snapshotProgress(),
      }
    }

    const safeLimit = Math.max(1, Math.min(PAGE_SIZE_MAX, Math.floor(limit) || DEFAULT_PAGE_SIZE))
    const offset = Math.max(0, Number.parseInt(cursor ?? '0', 10) || 0)
    const variants = terms.flatMap((term, index) => [
      { index, text: term, cost: 0 },
      ...(this.suggest?.candidates(term) ?? []).map(({ word, distance }) =>
        ({
          index,
          text: word,
          cost: Math.max(1, distance),
        })),
    ]).map((variant) => {
      const short = [...variant.text].length < 3
      return {
        ...variant,
        gram: short
          ? gramToken(variant.text)
          : null,
        phrase: short
          ? null
          : ftsPhrase(variant.text),
      }
    })
    const rows = readPage(this.localDb, JSON.stringify(variants), terms.length, safeLimit + 1, offset)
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
      has_more: hasMore,
      next: hasMore
        ? String(offset + safeLimit)
        : null,
      progress: this.snapshotProgress(),
    }
  }

  /**
   * @description 请求刷新元数据与附件索引，并立即返回当前进度。
   * @param rebuild 仅在用户明确请求时重建派生索引。
   * @returns 当前索引进度。
   * @remarks 刷新是显式意愿，不受连续失败阻断；扫描成功即解除阻断。
   */
  refresh(rebuild = false): LibrarySearchProgress {
    if (this.scanRunning)
      return this.snapshotProgress()
    const retry = !!(this.progress.failed || this.progress.error)
    if (retry)
      this.ready = false
    this.ensureSchema(rebuild)
    if (rebuild || retry) {
      this.pending = true
      this.checkFiles = this.checkFiles || rebuild || this.bootstrap
      this.retryFiles = retry
      this.attempted.clear()
    }
    this.kickScan()
    return this.snapshotProgress()
  }

  /**
   * @description 建立本地 FTS 表、附件版本表（含断页进度）与拼写词表。
   */
  private ensureSchema(rebuild = false): void {
    if (this.ready && !rebuild)
      return
    this.bootstrap = createSchema(this.localDb, rebuild)
    this.suggest = new TypoSuggest(this.localDb)
    this.ready = true
  }

  /**
   * @description 启动一次索引刷新，并在结束后处理期间累积的变更。
   */
  private kickScan(): void {
    if (this.scanRunning || !this.pending)
      return
    this.pending = false
    this.scanRunning = true
    void this.runScan()
      .catch((error: unknown) => {
        const message = error instanceof Error
          ? error.message
          : String(error)
        this.pending = true
        this.failStreak += 1
        if (this.failStreak >= FAIL_STREAK_MAX)
          this.blocked = true
        this.progress = { ...this.progress, indexing: false, error: message }
        this.publishProgress(true)
        this.post({ type: 'scan:failed', message })
      })
      .finally(() => {
        this.scanRunning = false
        if (!this.blocked && this.pending)
          this.kickScan()
      })
  }

  /**
   * @description 按版本去重，避免确认消息尚未送达或单个坏文件导致重复处理。
   */
  private async runScan(): Promise<void> {
    const rows = this.serverDb.prepare<[], IndexChange>(
      'SELECT paper_id, attachment_id, revision FROM library_search_pending',
    ).all()
    const changes = rows.filter(row => !this.attempted.has(row.revision))
    if (!changes.length && !this.checkFiles && !this.retryFiles && !this.bootstrap)
      return
    const indexed = await scanScope({
      serverDb: this.serverDb,
      localDb: this.localDb,
      dataDir: this.dataDir,
      progress: this.progressHandle,
      bootstrap: this.bootstrap,
      checkFiles: this.checkFiles,
      retryFiles: this.retryFiles,
    }, changes)
    this.attempted = new Set(rows.map(row => row.revision))
    this.retryFiles = false
    this.checkFiles = false
    this.bootstrap = false
    if (indexed.length)
      this.post({ type: 'indexed', changes: indexed })
    this.failStreak = 0
    this.blocked = false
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
    this.publishProgress(true)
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
      && this.progress.completed - this.lastProgressCompleted < PROGRESS_MIN_STEP
      && now - this.lastProgressAt < PROGRESS_MIN_INTERVAL_MS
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
}
