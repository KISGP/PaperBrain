import { setImmediate } from 'node:timers/promises'
import { resolveBulkIds } from '@main/domains/papers'
import { type translate, type TranslateDeps } from '@main/domains/translate/service'
import { papers } from '@main/infra/db/drizzle'
import { isStorageFrozen } from '@main/infra/freeze'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { type TitleBatchAction, type TitleBatchStatus } from '@shared/types'
import { and, eq, sql } from 'drizzle-orm'
import log from 'electron-log/main'

interface Target {
  id: string
  title: string
  previous: string
}

const idle: TitleBatchStatus = {
  state: 'idle',
  filter: null,
  total: 0,
  processed: 0,
  failed: 0,
  skipped: 0,
}

/**
 * @description 标题翻译任务随文库服务存活，切换列表不影响任务。
 */
export class TitleTranslations {
  private status = idle
  private failures: Target[] = []
  private batch?: AbortController
  private pending = new Set<Promise<void>>()
  private singles = new Map<string, AbortController>()

  constructor(private deps: TranslateDeps, private request: typeof translate) {}

  /**
   * @description 原题和旧译文都未改变时才提交，避免覆盖等待期间的编辑。
   */
  private save(target: Target, value: string, batch: boolean): boolean {
    if (isStorageFrozen())
      throw new Error('存储迁移中')
    const { core, emit } = this.deps
    const result = core.handle.db.update(papers).set({ titleTranslation: value || null }).where(and(eq(papers.id, target.id), eq(papers.title, target.title), sql`coalesce(${papers.titleTranslation}, '') = ${target.previous}`)).run()
    if (!result.changes)
      return false
    bumpPapersVersion()
    emit('paper-title-translated', { paperId: target.id, titleTranslation: value, batch })
    return true
  }

  /**
   * @description 单篇和批次共用句子翻译入口，每篇独立超时。
   */
  private async generate(target: Target, settings: Record<string, unknown>, signal: AbortSignal, batch: boolean): Promise<boolean> {
    const timed = AbortSignal.any([
      signal,
      AbortSignal.timeout(30_000),
    ])
    const result = await this.request(this.deps.core.localHandle, target.title, settings, timed, true)
    timed.throwIfAborted()
    if (!result.ok)
      throw new Error(result.error)
    if (!result.text.trim())
      throw new Error('译文为空')
    return this.save(target, result.text.trim(), batch)
  }

  /**
   * @description 记录在途任务，存储迁移前等待收尾。
   */
  private async track(task: Promise<void>): Promise<void> {
    this.pending.add(task)
    try {
      await task
    }
    finally {
      this.pending.delete(task)
    }
  }

  /**
   * @description 显式编辑直接落库，单篇生成每次重新读取设置。
   */
  async single(target: Target, value?: string): Promise<void> {
    if (value !== undefined) {
      if (!this.save(target, value.trim(), false))
        throw new Error('标题或译文已变化，请重新编辑')
      return
    }
    if (this.singles.has(target.id))
      throw new Error('该标题正在翻译')
    const controller = new AbortController()
    this.singles.set(target.id, controller)
    try {
      await this.track(this.generate(target, this.deps.getSettings(), controller.signal, false).then((saved) => {
        if (!saved)
          throw new Error('标题或译文已变化，已丢弃翻译结果')
      }))
    }
    finally {
      this.singles.delete(target.id)
    }
  }

  /**
   * @description 启动时固定列表成员，重试仅使用上一批失败项的原始快照。
   */
  control(action: TitleBatchAction, filter: unknown): TitleBatchStatus {
    if (action === 'status')
      return this.status
    if (action === 'cancel') {
      this.batch?.abort()
      return this.status
    }
    if (this.batch || isStorageFrozen())
      throw new Error('当前无法启动新的标题翻译任务')
    const settings = this.deps.getSettings()
    const ids = action === 'retry'
      ? null
      : new Set(resolveBulkIds(this.deps.core.handle, { scope: 'filter', filter, excludeIds: [] }))
    const targets = !ids
      ? this.failures
      : this.deps.core.handle.db.select({
          id: papers.id,
          title: sql<string>`coalesce(${papers.title}, '')`,
          previous: sql<string>`coalesce(${papers.titleTranslation}, '')`,
        }).from(papers).all().filter(row => ids.has(row.id) && row.title.trim() && (action === 'all' || !row.previous))
    this.failures = []
    const scope = ids ? filter as TitleBatchStatus['filter'] : this.status.filter
    this.status = {
      ...idle,
      filter: scope,
      state: 'running',
      total: targets.length,
    }
    this.batch = new AbortController()
    void this.track(this.run(targets, settings, this.batch.signal)).catch(error => log.error('标题翻译任务异常', error))
    return this.status
  }

  /**
   * @description 逐篇提交，失败不清空旧译文，取消时保留已完成结果。
   */
  private async run(targets: Target[], settings: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    const { emit } = this.deps
    try {
      emit('title-batch-progress', this.status)
      for (const target of targets) {
        if (signal.aborted || isStorageFrozen())
          break
        try {
          if (this.singles.has(target.id) || !await this.generate(target, settings, signal, true))
            this.status.skipped++
        }
        catch (error) {
          if (signal.aborted || isStorageFrozen())
            break
          this.failures.push(target)
          this.status.failed++
          this.status.error = error instanceof Error
            ? error.message
            : String(error)
          log.warn('论文标题翻译失败', target.id, this.status.error)
        }
        this.status.processed++
        emit('title-batch-progress', this.status)
        await setImmediate()
      }
    }
    finally {
      this.batch = undefined
      this.status.state = this.status.processed === targets.length
        ? 'done'
        : 'cancelled'
      emit('title-batch-progress', this.status)
    }
  }

  /**
   * @description 中止单篇和批量请求，等待写入路径退出。
   */
  async stop(): Promise<void> {
    this.batch?.abort()
    for (const controller of this.singles.values())
      controller.abort()
    await Promise.allSettled(this.pending)
  }
}
