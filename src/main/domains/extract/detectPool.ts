import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { LayoutBox } from '@shared/lib/layoutModel'
import type { UtilityProcess } from 'electron'
import type { DbHandle } from '../../infra/db/client'
import { join } from 'node:path'
import {
  normalizeOnnxGpuDeviceId,

} from '@shared/lib/inferenceDevice'
import { LAYOUT_MODEL } from '@shared/lib/layoutModel'
// 版面检测池：页级请求的内存调度器——同页 in-flight 合并 + 优先级队列（业务任务优先级
// 传导，交互任务不排在批量自动检测后面）+ 失败重试 1 次 + 独立 UtilityProcess 槽位池
// （懒 fork、全部空闲 10 分钟 kill）。检测结果按附件写入页面缓存（无附件关联的请求只
// 回框不写缓存），业务任务经 request() 等待单页检测框。
import { utilityProcess } from 'electron'
import log from 'electron-log/main'
import { missingModelsError } from './modelAssets'
import * as layoutCache from './repos/layoutCache'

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
 * @description 并发上限（设置页 1–4）。
 */
const MAX_CONCURRENCY = 4
const IDLE_DESTROY_MS = 10 * 60_000

/**
 * @description 页级检测请求（排队与运行共用；waiters 为 in-flight 合并的全部等待者）。
 */
interface PageRequest {
  /** 合并键 pdfPath␟model␟page */
  key: string
  pdfPath: string
  modelPath: string
  page: number
  attachmentId: string | null
  /** 发起业务任务的行 id（取消定位用） */
  taskId: string
  priority: number
  /** 全局单调序号（同优先级保持插入序） */
  seq: number
  attempts: number
  waiters: Array<{ resolve: (boxes: LayoutBox[]) => void, reject: (e: Error) => void }>
  timer: NodeJS.Timeout | null
}

/**
 * @description 检测池槽位：proc=null 待 fork；req 非空即占用。
 */
interface Slot {
  proc: UtilityProcess | null
  req: PageRequest | null
  inferenceDevice: OnnxInferenceDevice | null
  gpuDeviceId: number | null
}

/**
 * @description 检测池依赖。
 */
export interface DetectPoolDeps {
  /** 本机库句柄（版面缓存读写） */
  localHandle: DbHandle
}

export class DetectPool {
  private localHandle: DbHandle
  private queue: PageRequest[] = []
  /** key → 排队或运行中的请求（in-flight 合并） */
  private pending = new Map<string, PageRequest>()
  private slots: Slot[] = []
  private maxConcurrency = 2
  private inferenceDevice: OnnxInferenceDevice = 'cpu'
  private gpuDeviceId = 0
  private seq = 0
  private idleTimer: NodeJS.Timeout | null = null
  private disposed = false
  private dispatching = false
  private wantDispatch = false

  constructor(deps: DetectPoolDeps) {
    this.localHandle = deps.localHandle
  }

  /**
   * @description 请求单页检测框：同键请求合并复用；缓存命中直接返回，缺页入队等检测。
   * @param args 页定位、缓存归属与发起任务持有的模型权重路径。
   * @param priority 业务任务优先级（传导进检测池排队）。
   * @param taskId 发起业务任务的行 id。
   */
  request(
    args: { pdfPath: string, page: number, attachmentId: string | null, modelPath: string | null },
    priority: number,
    taskId: string,
  ): Promise<LayoutBox[]> {
    if (this.disposed)
      return Promise.reject(new Error('页面检测池已关闭'))
    if (args.attachmentId) {
      const cached = layoutCache.get(this.localHandle, args.attachmentId, LAYOUT_MODEL.id, args.page)
      if (cached)
        return Promise.resolve(cached)
    }
    if (!args.modelPath)
      return Promise.reject(missingModelsError(['layout']))
    const key = `${args.pdfPath}\u001F${args.modelPath}\u001F${args.page}`
    const existing = this.pending.get(key)
    if (existing) {
      return new Promise<LayoutBox[]>((resolve, reject) => {
        existing.waiters.push({ resolve, reject })
      })
    }
    const req: PageRequest = {
      key,
      pdfPath: args.pdfPath,
      modelPath: args.modelPath,
      page: args.page,
      attachmentId: args.attachmentId,
      taskId,
      priority,
      seq: ++this.seq,
      attempts: 0,
      waiters: [],
      timer: null,
    }
    const promise = new Promise<LayoutBox[]>((resolve, reject) => {
      req.waiters.push({ resolve, reject })
    })
    this.pending.set(key, req)
    this.queue.push(req)
    this.dispatch()
    return promise
  }

  /**
   * @description 取消业务任务的排队页请求（运行中的让它跑完——结果写缓存仍有效）。
   */
  cancelForTask(taskId: string): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i].taskId !== taskId)
        continue
      const req = this.queue[i]
      this.pending.delete(req.key)
      this.queue.splice(i, 1)
      // 结算等待者（空结果）：任务已取消，悬挂的 promise 链只滞留闭包；引擎侧 settled 守卫保证空结果不会被误用
      for (const w of req.waiters) w.resolve([])
      req.waiters = []
    }
  }

  /**
   * @description 并发上限（1–4）：调大后立即派发，调小时在跑请求不动，超限空闲槽随后被裁。
   */
  setConcurrency(n: number): void {
    const v = Math.min(MAX_CONCURRENCY, Math.max(1, Math.round(n) || 1))
    this.maxConcurrency = v
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > v; i--) {
      const s = this.slots[i]
      if (!s.req) {
        this.destroySlot(s)
        this.slots.splice(i, 1)
      }
    }
    this.dispatch()
  }

  /**
   * @description 更新 ONNX 推理设备；空闲进程立即回收，运行请求完成后回收旧设备进程。
   * @param device 当前设备设置。
   * @param gpuDeviceId 当前 GPU 适配器编号。
   */
  setInferenceDevice(device: OnnxInferenceDevice, gpuDeviceId = this.gpuDeviceId): void {
    const normalizedGpuDeviceId = normalizeOnnxGpuDeviceId(gpuDeviceId)
    if (device === this.inferenceDevice && normalizedGpuDeviceId === this.gpuDeviceId)
      return
    this.inferenceDevice = device
    this.gpuDeviceId = normalizedGpuDeviceId
    for (const slot of this.slots) {
      if (
        !slot.req
        && slot.proc
        && (slot.inferenceDevice !== device || slot.gpuDeviceId !== normalizedGpuDeviceId)
      ) {
        this.destroySlot(slot)
      }
    }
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
        const busy = this.slots.filter(s => s.req).length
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
      this.requeue(req)
      this.dispatch()
      return
    }
    req.attempts++
    slot.req = req
    req.timer = setTimeout(() => {
      poolLog.error(`page detect timeout ${req.pdfPath}#${req.page}（attempt ${req.attempts}）`)
      // 推理挂死的进程不可复用：先销毁槽位，重试由新进程承接
      const stuck = this.slots.find(slotItem => slotItem.req === req)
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
   * @description 结算单请求：成功写缓存（有附件归属时）并 resolve 全部等待者；失败重试
   *  （未达上限重新入队）或 reject 全部等待者。
   */
  private finish(req: PageRequest, boxes: LayoutBox[] | null, error?: string): void {
    if (req.timer) {
      clearTimeout(req.timer)
      req.timer = null
    }
    const slot = this.slots.find(s => s.req === req)
    if (slot) {
      slot.req = null
      if (
        slot.inferenceDevice !== this.inferenceDevice
        || slot.gpuDeviceId !== this.gpuDeviceId
      ) {
        this.destroySlot(slot)
      }
    }
    this.pending.delete(req.key)
    if (boxes) {
      if (req.attachmentId) {
        try {
          layoutCache.put(this.localHandle, req.attachmentId, LAYOUT_MODEL.id, req.page, boxes)
        }
        catch (e) {
          poolLog.warn(`缓存写入失败 ${req.pdfPath}#${req.page}: ${e instanceof Error
            ? e.message
            : String(e)}`)
        }
      }
      for (const w of req.waiters) w.resolve(boxes)
    }
    else if (req.attempts < PAGE_MAX_ATTEMPTS) {
      poolLog.warn(`页面检测失败将重试 ${req.pdfPath}#${req.page}: ${error}`)
      this.requeue(req)
      this.dispatch()
      return
    }
    else {
      for (const w of req.waiters) w.reject(new Error(error ?? '页面检测失败'))
    }
    this.scheduleIdleSweep()
    this.dispatch()
  }

  /**
   * @description 请求重回队列（重试保留原 seq 保持插入序）。
   * @remarks 同键已有在队请求（取消后旧请求超时重试撞上新请求）时，把旧等待者并入新请求并
   * 丢弃旧请求——覆盖 pending 登记会让同页出现两个并发检测请求。
   */
  private requeue(req: PageRequest): void {
    const cur = this.pending.get(req.key)
    if (cur && cur !== req) {
      cur.waiters.push(...req.waiters)
      req.waiters = []
      return
    }
    this.pending.set(req.key, req)
    this.queue.push(req)
  }

  /**
   * @description 取空闲槽；占用数达上限则拒绝，未达上限且无空闲则新建。
   */
  private acquireSlot(): Slot | null {
    const busy = this.slots.filter(s => s.req).length
    if (busy >= this.maxConcurrency)
      return null
    const free = this.slots.find(s => !s.req)
    if (free)
      return free
    const s: Slot = {
      proc: null,
      req: null,
      inferenceDevice: null,
      gpuDeviceId: null,
    }
    this.slots.push(s)
    return s
  }

  /**
   * @description 槽位绑定的工作进程（懒 fork）：result/error 按 reqId 定位请求结算。
   */
  private ensureProcess(slot: Slot): UtilityProcess {
    if (
      slot.proc
      && slot.inferenceDevice === this.inferenceDevice
      && slot.gpuDeviceId === this.gpuDeviceId
    ) {
      return slot.proc
    }
    if (slot.proc) {
      const stale = slot.proc
      slot.proc = null
      slot.inferenceDevice = null
      slot.gpuDeviceId = null
      stale.kill()
    }
    const child = utilityProcess.fork(join(__dirname, 'detectWorker.js'), [], {
      serviceName: 'detect-worker',
    })
    slot.proc = child
    slot.inferenceDevice = this.inferenceDevice
    slot.gpuDeviceId = this.gpuDeviceId
    child.on('message', (msg: Record<string, unknown>) => {
      const req = [
        ...this.pending.values(),
      ].find(r => r.seq === Number(msg.reqId))
      if (!req)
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
    })
    child.on('exit', () => {
      if (slot.proc !== child)
        return
      const req = slot.req
      slot.proc = null
      slot.inferenceDevice = null
      slot.gpuDeviceId = null
      if (req)
        this.finish(req, null, '检测工作进程异常退出')
    })
    return child
  }

  /**
   * @description 销毁槽位的工作进程并解除占用。
   */
  private destroySlot(slot: Slot): void {
    slot.req = null
    const proc = slot.proc
    slot.proc = null
    slot.inferenceDevice = null
    slot.gpuDeviceId = null
    proc?.kill()
  }

  /**
   * @description 空闲回收：GPU 池空闲后立即 kill 工作进程释放显存，CPU 池空闲 IDLE_DESTROY_MS 后回收。
   */
  private scheduleIdleSweep(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!this.slots.length || this.slots.some(s => s.req))
      return
    const idleDelay = this.inferenceDevice === 'gpu'
      ? 0
      : IDLE_DESTROY_MS
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.slots.some(s => s.req))
        return
      for (const s of this.slots) this.destroySlot(s)
      this.slots = []
      poolLog.info(
        this.inferenceDevice === 'gpu'
          ? 'GPU 池空闲，关闭检测工作进程并释放显存'
          : `空闲 ${IDLE_DESTROY_MS / 60000} 分钟，关闭检测工作进程`,
      )
    }, idleDelay)
  }

  /**
   * @description 停止派发、拒绝全部等待者并终止工作进程。
   */
  dispose(): void {
    this.disposed = true
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    for (const req of this.pending.values()) {
      if (req.timer)
        clearTimeout(req.timer)
      for (const w of req.waiters) w.reject(new Error('应用退出，页面检测中止'))
    }
    this.pending.clear()
    this.queue = []
    for (const s of this.slots) this.destroySlot(s)
    this.slots = []
  }
}
