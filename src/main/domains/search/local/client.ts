/**
 * @description 检索 worker 的主进程侧 RPC 客户端：懒 spawn、请求-响应配对、进度转播与进程生命周期。
 * 待处理变更保存在主库，进程未启动时无需发送通知。
 */

import type Database from 'better-sqlite3'
import { join } from 'node:path'
import { acknowledgeChanges, installIndexQueue, queueFiles } from '@main/domains/search/local/pending'
import { type RefreshRequestPayload, type SearchRequestPayload, type WorkerRequest, type WorkerResponse, type WorkerSearchItem } from '@main/domains/search/local/protocol'
import { type Emitter } from '@main/infra/core'
import { type LibrarySearchProgress, type LibrarySearchResult } from '@shared/search/local/types'
import { type PaperDetail } from '@shared/types'
import { type UtilityProcess, utilityProcess } from 'electron'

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
 * @description 本地文库检索 worker 的主进程门面：search/refresh 走 RPC，置脏单向直发。
 */
export class LibrarySearchClient {
  private proc: UtilityProcess | null = null
  private wakeTimer?: ReturnType<typeof setTimeout>
  private nextReqId = 1
  private pending = new Map<number, Pending>()

  /**
   * @description 创建检索 worker 客户端。
   * @param dataDir 存储根目录（库文件定位与迁移重建键）。
   * @param db 主库写连接。
   * @param emit 事件广播器（索引进度转播）。
   * @param getPaper 论文完整行读取端口（命中组装用；worker 只回论文 id）。
   */
  constructor(
    private readonly dataDir: string,
    private readonly db: Database.Database,
    private readonly emit: Emitter,
    private readonly getPaper: (id: string) => PaperDetail | null,
  ) {
    installIndexQueue(db, () => {
      if (!this.proc || this.wakeTimer)
        return
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = undefined
        try {
          this.proc?.postMessage({ type: 'dirty' } satisfies WorkerRequest)
        }
        catch (error) {
          console.warn('通知检索进程失败，变更已保存在主库', error)
        }
      }, 100)
    })
  }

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
      has_more: res.has_more,
      next: res.next,
      progress: res.progress,
    }
  }

  /**
   * @description 请求刷新索引并返回当前进度（刷新是显式意愿，不受失败阻断）。
   * @returns 当前索引进度。
   */
  async refresh(rebuild: boolean): Promise<LibrarySearchProgress> {
    const res = await this.request({ type: 'refresh', rebuild })
    return res.progress
  }

  /**
   * @description 将文件系统通知转换为可重试的附件任务。
   */
  filesChanged(paperId: string, fileNames?: string[]): void {
    try {
      queueFiles(this.db, paperId, fileNames)
    }
    catch (error) {
      console.warn(`附件索引登记失败 paper=${paperId}`, error)
    }
  }

  /**
   * @description 停止 worker 并拒绝在途请求（存储迁移复制前调用；此后调用按需重新 spawn）。
   */
  dispose(): void {
    clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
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
      if (child !== this.proc)
        return
      if (msg.type === 'indexed') {
        try {
          acknowledgeChanges(this.db, msg.changes)
        }
        catch (error) {
          console.warn('索引确认失败，任务保留待重试', error)
        }
        return
      }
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
      if (this.proc !== child)
        return
      this.proc = null
      const message = `本地检索进程已退出（code=${code ?? 'unknown'}）`
      this.rejectAllPending(new Error(message))
      this.emit('library-search-index-progress', {
        indexing: false,
        total: 0,
        completed: 0,
        failed: 0,
        error: message,
      })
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
