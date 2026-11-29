import type { LibrarySearchProgress, LibrarySearchResult } from '@shared/search-local/types'
import type { PaperDetail } from '@shared/types'
import type { UtilityProcess } from 'electron'
import type { Emitter } from '../../infra/core'
import type { RefreshRequestPayload, SearchRequestPayload, WorkerRequest, WorkerResponse, WorkerSearchItem } from './protocol'
import { join } from 'node:path'
// 检索 worker 的主进程侧 RPC 客户端：懒 spawn、请求-响应配对、进度转播与进程生命周期。
// worker 未启动时置脏直接忽略——首扫覆盖一切，无需为未存在的会话记账。
import { utilityProcess } from 'electron'

/**
 * @description 请求-响应配对项。
 */
interface Pending {
  resolve: (value: Extract<WorkerResponse, { reqId: number }>) => void
  reject: (error: Error) => void
}

/**
 * @description 请求载荷类型到响应类型的映射（检索请求含错误响应分支）。
 */
type ResponseFor<T extends SearchRequestPayload | RefreshRequestPayload> = T extends SearchRequestPayload
  ? Extract<WorkerResponse, { type: 'search:ok' | 'search:err' }>
  : Extract<WorkerResponse, { type: 'refresh:ok' }>

/**
 * @description 可等待响应的请求类型（dirty 单向直发，无响应）。
 */
/**
 * @description 本地文库检索 worker 的主进程门面：search/refresh 走 RPC，置脏单向直发。
 */
export class LibrarySearchClient {
  private proc: UtilityProcess | null = null
  private nextReqId = 1
  private pending = new Map<number, Pending>()

  /**
   * @description 创建检索 worker 客户端。
   * @param dataDir 存储根目录（库文件定位与迁移重建键）。
   * @param emit 事件广播器（索引进度转播）。
   * @param getPaper 论文完整行读取端口（命中组装用；worker 只回论文 id）。
   */
  constructor(
    private readonly dataDir: string,
    private readonly emit: Emitter,
    private readonly getPaper: (id: string) => PaperDetail | null,
  ) {}

  /**
   * @description 搜索本地文库并按论文分组返回命中摘录。
   * @param query 空白分隔的检索词。
   * @param cursor 页码偏移游标。
   * @param limit 单页论文数。
   * @returns 本页论文、续页状态和索引进度。
   */
  async search(query: string, cursor: string | null, limit: number): Promise<LibrarySearchResult> {
    const res = await this.requestSearch(query, cursor, limit)
    if (res.type === 'search:err')
      throw new Error(res.message)
    const items = res.items.flatMap((item: WorkerSearchItem) => {
      const paper = this.getPaper(item.paperId)
      if (!paper)
        return []
      return [
        {
          paper,
          matches: item.matches,
          score: item.score,
          approximate: item.approximate,
        },
      ]
    })
    return {
      items,
      has_more: res.hasMore,
      next: res.next,
      progress: res.progress,
    }
  }

  /**
   * @description 请求刷新索引并返回当前进度（刷新是显式意愿，不受失败阻断）。
   * @returns 当前索引进度。
   */
  async refresh(): Promise<LibrarySearchProgress> {
    const res = await this.requestRefresh()
    return res.progress
  }

  /**
   * @description 登记文库变更；worker 未启动时忽略（下次检索/刷新的首扫覆盖全部变更）。
   * @param paperIds 受影响论文 id；缺省视为全库变更。
   * @remarks worker 已启动时立即触发后台重扫，不等下一次检索/刷新。
   */
  markDirty(paperIds?: string[]): void {
    if (!this.proc)
      return
    this.proc.postMessage({ type: 'dirty', paperIds } satisfies WorkerRequest)
  }

  /**
   * @description 停止 worker 并拒绝在途请求（存储迁移复制前调用；此后调用按需重新 spawn）。
   */
  dispose(): void {
    if (!this.proc)
      return
    const proc = this.proc
    this.proc = null
    this.rejectAllPending(new Error('本地检索进程已停止'))
    try {
      proc.kill()
    }
    catch (error) {
      console.warn(`停止本地检索进程失败: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /**
   * @description 懒启动检索 worker 并接线消息与退出事件。
   * @returns worker 进程。
   */
  private ensureProc(): UtilityProcess {
    if (this.proc)
      return this.proc
    const child = utilityProcess.fork(join(__dirname, 'libraryWorker.js'), [this.dataDir], {
      serviceName: 'library-search-worker',
    })
    child.on('message', (msg: WorkerResponse) => {
      if (msg.type === 'progress') {
        this.emit('library-search-index-progress', msg.progress)
        return
      }
      if (msg.type === 'scan:failed') {
        console.warn(`本地索引扫描失败: ${msg.message}`)
        return
      }
      const p = this.pending.get(msg.reqId)
      if (!p)
        return
      this.pending.delete(msg.reqId)
      p.resolve(msg)
    })
    child.on('exit', (code) => {
      if (this.proc === child)
        this.proc = null
      this.rejectAllPending(new Error(`本地检索进程已退出（code=${code ?? 'unknown'}）`))
    })
    this.proc = child
    return child
  }

  /**
   * @description 发送检索请求并等待响应；worker 崩溃时在途请求统一拒绝。
   * @param query 空白分隔的检索词。
   * @param cursor 页码偏移游标。
   * @param limit 单页论文数。
   * @returns 检索成功或错误响应。
   */
  private requestSearch(query: string, cursor: string | null, limit: number): Promise<Extract<WorkerResponse, { type: 'search:ok' | 'search:err' }>> {
    return this.request({ type: 'search', query, cursor, limit })
  }

  /**
   * @description 发送刷新请求并等待响应。
   * @returns 刷新后的索引进度响应。
   */
  private requestRefresh(): Promise<Extract<WorkerResponse, { type: 'refresh:ok' }>> {
    return this.request({ type: 'refresh' })
  }

  /**
   * @description 发送请求并等待同 reqId 的响应；worker 崩溃时在途请求统一拒绝。
   * @param msg 请求载荷（reqId 在此统一分配）。
   * @returns 与载荷类型对应的 worker 响应。
   */
  private request<T extends SearchRequestPayload | RefreshRequestPayload>(msg: T): Promise<ResponseFor<T>> {
    const proc = this.ensureProc()
    const reqId = this.nextReqId++
    return new Promise<ResponseFor<T>>((resolve, reject) => {
      this.pending.set(reqId, {
        resolve: resolve as Pending['resolve'],
        reject,
      })
      try {
        proc.postMessage({ ...msg, reqId } satisfies WorkerRequest)
      }
      catch (error) {
        this.pending.delete(reqId)
        reject(error instanceof Error
          ? error
          : new Error(String(error)))
      }
    })
  }

  /**
   * @description 拒绝全部在途请求（进程退出/主动停止）。
   * @param error 拒绝原因。
   */
  private rejectAllPending(error: Error): void {
    const waiting = [
      ...this.pending.values(),
    ]
    this.pending.clear()
    for (const p of waiting) p.reject(error)
  }
}
