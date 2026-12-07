/**
 * @description 版面检测池：页级请求的内存调度器——同页 in-flight 合并 + 优先级队列（业务任务优先级
 * 传导，交互任务不排在批量自动检测后面）+ 失败重试 1 次 + 独立 UtilityProcess 槽位池
 * （懒 fork、全部空闲 10 分钟 kill）。检测结果按附件写入页面缓存（无附件关联的请求只
 * 回框不写缓存），业务任务经 request() 等待单页检测框。
 */

import type { PoolSlot } from '@main/domains/extract/slotPool'
import type { DbHandle } from '@main/infra/db/client'
import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { LayoutBox } from '@shared/lib/layoutModel'
import type { UtilityProcess } from 'electron'
import { missingModelsError } from '@main/domains/extract/modelAssets'
import { get, put } from '@main/domains/extract/repos/layoutCache'
import { SLOT_IDLE_DESTROY_MS, SlotPoolBase } from '@main/domains/extract/slotPool'
import { LAYOUT_MODEL } from '@shared/lib/layoutModel'
import { clampRange, DETECT_CONCURRENCY } from '@shared/lib/settingsMeta'
import log from 'electron-log/main'

const poolLog = log.scope('detect-pool')

/**
 * @description 单页检测超时（毫秒）：冷启动含模型加载与整页渲染，单页正常秒级，60s 已留足量。
 */
const PAGE_TIMEOUT_MS = 60_000
/**
 * @description 单页失败重试上限：达到后整个请求判失败。
 */
const PAGE_MAX_ATTEMPTS = 2

/**
 * @description 合并页请求中可独立取消的等待者。
 */
interface PageWaiter {
  attachmentId: string | null
  priority: number
  resolve: (boxes: LayoutBox[]) => void
  reject: (error: Error) => void
  release?: () => void
}

/**
 * @description 页级检测请求（排队与运行共用；waiters 为 in-flight 合并的全部等待者）。
 */
interface PageRequest {
  /** 合并键 pdfPath␟model␟page */
  key: string
  pdfPath: string
  modelPath: string
  page: number
  // 所有活跃等待者中的最高优先级。
  priority: number
  /** 全局单调序号（同优先级保持插入序） */
  seq: number
  attempts: number
  waiters: Set<PageWaiter>
  timer: NodeJS.Timeout | null
}

/**
 * @description 检测池依赖。
 */
export interface DetectPoolDeps {
  /** 本机库句柄（版面缓存读写） */
  localHandle: DbHandle
}

export class DetectPool extends SlotPoolBase<PageRequest> {
  private localHandle: DbHandle
  private queue: PageRequest[] = []
  /** key → 排队或运行中的请求（in-flight 合并） */
  private pending = new Map<string, PageRequest>()
  private seq = 0
  private disposed = false
  private dispatching = false
  private wantDispatch = false

  protected override readonly workerEntryName = 'detectWorker.js'
  protected override readonly serviceName = 'detect-worker'

  constructor(deps: DetectPoolDeps) {
    super()
    this.localHandle = deps.localHandle
    this.maxConcurrency = DETECT_CONCURRENCY.def
  }

  /**
   * @description 请求单页检测框：同键请求合并复用；缓存命中直接返回，缺页入队等检测。
   * @param args 页定位与检测模型。
   * @param args.pdfPath PDF 路径。
   * @param args.page 从一开始的页码。
   * @param args.attachmentId 版面缓存归属，无附件时为 null。
   * @param args.modelPath 本次派发持有的模型权重路径。
   * @param priority 业务任务优先级（传导进检测池排队）。
   * @param signal 本次等待的取消信号，同页其他等待者可继续复用检测。
   */
  request(
    args: { pdfPath: string, page: number, attachmentId: string | null, modelPath: string | null },
    priority: number,
    signal?: AbortSignal,
  ): Promise<LayoutBox[]> {
    if (this.disposed)
      return Promise.reject(new Error('页面检测池已关闭'))
    if (signal?.aborted)
      return Promise.reject(new Error('页面检测已取消'))
    if (args.attachmentId) {
      const cached = get(this.localHandle, args.attachmentId, LAYOUT_MODEL.id, args.page)
      if (cached)
        return Promise.resolve(cached)
    }
    if (!args.modelPath)
      return Promise.reject(missingModelsError(['layout']))
    const key = `${args.pdfPath}\u001F${args.modelPath}\u001F${args.page}`
    const existing = this.pending.get(key)
    if (existing)
      return this.waitForPage(existing, args.attachmentId, priority, signal)
    const req: PageRequest = {
      key,
      pdfPath: args.pdfPath,
      modelPath: args.modelPath,
      page: args.page,
      priority,
      seq: ++this.seq,
      attempts: 0,
      waiters: new Set(),
      timer: null,
    }
    const promise = this.waitForPage(req, args.attachmentId, priority, signal)
    this.pending.set(key, req)
    this.queue.push(req)
    this.dispatch()
    return promise
  }

  /**
   * @description 按等待者登记缓存归属和优先级，最后一个等待者取消时回收页请求。
   */
  private waitForPage(
    req: PageRequest,
    attachmentId: string | null,
    priority: number,
    signal?: AbortSignal,
  ): Promise<LayoutBox[]> {
    return new Promise((resolve, reject) => {
      const waiter: PageWaiter = {
        attachmentId,
        priority,
        resolve,
        reject,
      }
      req.waiters.add(waiter)
      req.priority = Math.max(req.priority, priority)
      if (signal) {
        const onAbort = (): void => {
          req.waiters.delete(waiter)
          reject(new Error('页面检测已取消'))
          if (!req.waiters.size) {
            this.cancelPage(req)
          }
          else if (priority === req.priority) {
            req.priority = -Infinity
            for (const remaining of req.waiters)
              req.priority = Math.max(req.priority, remaining.priority)
          }
        }
        signal.addEventListener('abort', onAbort, { once: true })
        waiter.release = () => signal.removeEventListener('abort', onAbort)
      }
    })
  }

  /**
   * @description 回收已无等待者的页请求，禁止迟到的结果再次结算。
   */
  private cancelPage(req: PageRequest): void {
    this.pending.delete(req.key)
    if (req.timer)
      clearTimeout(req.timer)
    req.timer = null
    const queued = this.queue.indexOf(req)
    if (queued >= 0)
      this.queue.splice(queued, 1)
    const slot = this.slots.find(slot => slot.occupant === req)
    if (slot)
      this.destroySlot(slot)
    this.scheduleIdleSweep()
    this.dispatch()
  }

  /**
   * @description 并发上限（按设置区间钳制）：调大后立即派发，调小时在跑请求不动，超限空闲槽随后被裁。
   */
  setConcurrency(n: number): void {
    this.shrinkTo(clampRange(n, DETECT_CONCURRENCY))
    this.dispatch()
  }

  /**
   * @description 更新 ONNX 推理设备；空闲进程立即回收，运行请求完成后回收旧设备进程。
   * @param device 当前设备设置。
   * @param gpuDeviceId 当前 GPU 适配器编号。
   */
  setInferenceDevice(device: OnnxInferenceDevice, gpuDeviceId = this.gpuDeviceId): void {
    this.setDevice(device, gpuDeviceId)
  }

  /**
   * @description 派发循环：空闲槽按优先级取队首请求；重入合并（microtask 补派发）。
   */
  private dispatch(): void {
    if (this.disposed)
      return
    if (this.dispatching) {
      this.wantDispatch = true
      return
    }
    this.dispatching = true
    try {
      let guard = 0
      while (guard++ < 64) {
        const busy = this.slots.filter(s => s.occupant).length
        if (busy >= this.maxConcurrency)
          break
        const next = this.takeNext()
        if (!next)
          break
        this.launch(next)
      }
    }
    finally {
      this.dispatching = false
      if (this.wantDispatch) {
        this.wantDispatch = false
        queueMicrotask(() => this.dispatch())
      }
    }
  }

  /**
   * @description 取队首请求（priority 降序、seq 升序）并移出队列。
   */
  private takeNext(): PageRequest | null {
    if (!this.queue.length)
      return null
    let best = 0
    for (let i = 1; i < this.queue.length; i++) {
      const a = this.queue[i]
      const b = this.queue[best]
      if (a.priority > b.priority || (a.priority === b.priority && a.seq < b.seq))
        best = i
    }
    return this.queue.splice(best, 1)[0]
  }

  /**
   * @description 请求 → worker 派发：挂超时；fork/postMessage 同步失败按失败处理。
   */
  private launch(req: PageRequest): void {
    const slot = this.acquireSlot()
    if (!slot) {
      this.queue.push(req)
      return
    }
    req.attempts++
    slot.occupant = req
    req.timer = setTimeout(() => {
      poolLog.error(`page detect timeout ${req.pdfPath}#${req.page}（attempt ${req.attempts}）`)
      // 推理挂死的进程不可复用：先销毁槽位，重试由新进程承接
      const stuck = this.slots.find(slotItem => slotItem.occupant === req)
      if (stuck)
        this.destroySlot(stuck)
      this.finish(req, null, `页面检测超时（${PAGE_TIMEOUT_MS / 1000}s）`)
    }, PAGE_TIMEOUT_MS)
    let child: UtilityProcess
    try {
      child = this.ensureProcess(slot)
      child.postMessage({
        type: 'run',
        reqId: req.seq,
        pdfPath: req.pdfPath,
        page: req.page,
        modelPath: req.modelPath,
        inferenceDevice: this.inferenceDevice,
        gpuDeviceId: this.gpuDeviceId,
      })
    }
    catch (e) {
      poolLog.error(`检测工作进程启动失败 ${req.pdfPath}#${req.page}: ${e instanceof Error
        ? e.message
        : String(e)}`)
      this.destroySlot(slot)
      this.finish(req, null, '检测工作进程启动失败')
    }
  }

  /**
   * @description 成功时按活跃等待者的附件写缓存并返回检测框，重试耗尽后拒绝剩余等待者。
   */
  private finish(req: PageRequest, boxes: LayoutBox[] | null, error?: string): void {
    if (this.pending.get(req.key) !== req)
      return
    if (req.timer) {
      clearTimeout(req.timer)
      req.timer = null
    }
    const slot = this.slots.find(s => s.occupant === req)
    if (slot)
      this.releaseSlot(slot)
    if (!boxes && req.attempts < PAGE_MAX_ATTEMPTS) {
      poolLog.warn(`页面检测失败将重试 ${req.pdfPath}#${req.page}: ${error}`)
      this.queue.push(req)
      this.dispatch()
      return
    }
    this.pending.delete(req.key)
    if (boxes) {
      const attachmentIds = new Set<string>()
      for (const { attachmentId } of req.waiters) {
        if (attachmentId)
          attachmentIds.add(attachmentId)
      }
      for (const attachmentId of attachmentIds) {
        try {
          put(this.localHandle, attachmentId, LAYOUT_MODEL.id, req.page, boxes)
        }
        catch (e) {
          poolLog.warn(`缓存写入失败 ${attachmentId} ${req.pdfPath}#${req.page}: ${e instanceof Error
            ? e.message
            : String(e)}`)
        }
      }
    }
    for (const waiter of req.waiters) {
      waiter.release?.()
      if (boxes)
        waiter.resolve(boxes)
      else
        waiter.reject(new Error(error ?? '页面检测失败'))
    }
    req.waiters.clear()
    this.scheduleIdleSweep()
    this.dispatch()
  }

  /** @description 空闲回收完成日志（GPU 即时释放显存 / CPU 保活到期）。 */
  protected override onIdleSwept(): void {
    poolLog.info(
      this.inferenceDevice === 'gpu'
        ? 'GPU 池空闲，关闭检测工作进程并释放显存'
        : `空闲 ${SLOT_IDLE_DESTROY_MS / 60000} 分钟，关闭检测工作进程`,
    )
  }

  /**
   * @description 槽位消息路由：result/error 按 reqId 定位请求结算，warning 只记日志。
   */
  protected override onSlotMessage(slot: PoolSlot<PageRequest>, child: UtilityProcess, msg: Record<string, unknown>): void {
    if (slot.proc !== child)
      return
    const req = slot.occupant
    if (!req || req.seq !== Number(msg.reqId))
      return
    if (msg.type === 'warning') {
      poolLog.warn(`GPU 推理初始化失败 ${req.pdfPath}#${req.page}，回退 CPU: ${String(msg.message ?? '')}`)
    }
    else if (msg.type === 'result') {
      this.finish(req, (msg.boxes ?? []) as LayoutBox[])
    }
    else if (msg.type === 'error') {
      this.finish(req, null, String(msg.message ?? '页面检测失败'))
    }
  }

  /**
   * @description 槽位进程意外退出：运行中的请求按失败结算（finish 内释放槽位并补派发）。
   */
  protected override onSlotExit(slot: PoolSlot<PageRequest>): void {
    const req = slot.occupant
    if (req)
      this.finish(req, null, '检测工作进程异常退出')
  }

  /**
   * @description 停止派发、拒绝全部等待者并终止工作进程。
   */
  dispose(): void {
    this.disposed = true
    this.stopIdleSweep()
    for (const req of this.pending.values()) {
      if (req.timer)
        clearTimeout(req.timer)
      for (const waiter of req.waiters) {
        waiter.release?.()
        waiter.reject(new Error('应用退出，页面检测中止'))
      }
      req.waiters.clear()
    }
    this.pending.clear()
    this.queue = []
    this.destroyAllSlots()
  }
}
