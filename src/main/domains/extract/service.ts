import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { LayoutBox } from '@shared/lib/layoutModel'
import type { FormulaItem, FormulaRegionRect, TranslateDetectResult } from '@shared/types'
import type { UtilityProcess } from 'electron'
import type { Core } from '../../infra/core'
import type { DbHandle } from '../../infra/db/client'
import type { ExtractTaskRow } from '../../infra/db/drizzle'
import type { ExtractModelPaths } from './modelAssets'
import { join } from 'node:path'
import {
  normalizeOnnxGpuDeviceId,

} from '@shared/lib/inferenceDevice'
import { clampRange, EXTRACT_CONCURRENCY } from '@shared/lib/settingsMeta'
// 统一提取引擎：任务表（extract_tasks）即队列——业务侧插行 + notify() 即时派发，
// 引擎认领-结算，无任何轮询定时器。槽位 = UtilityProcess 工作进程（懒 fork、全部空闲
// 持续 10 分钟即 kill、取消 = kill）；槽满且有更高或同级等待任务时抢占最近开始的
// 运行中任务（victim 回 pending 重跑，不丢任务）。执行体见 extract/worker.ts
// （pdfium wasm + onnxruntime-node）；figures 落库/事件结算由注入的 runner 回调完成。
import { utilityProcess } from 'electron'
import log from 'electron-log/main'
import { installedModels } from './modelAssets'
import * as tasksRepo from './repos/extractTasks'
import * as layoutCache from './repos/layoutCache'

const engLog = log.scope('extractor')

const FIGURES_TIMEOUT_MS = 600_000
const FORMULAS_TIMEOUT_MS = 1_800_000
const PAGE_LAYOUT_TIMEOUT_MS = 20_000
const TRANSLATE_DETECT_TIMEOUT_MS = 180_000
const IDLE_DESTROY_MS = 10 * 60_000

/**
 * @description 按任务种类登记回值形态、派发超时与所需模型。
 */
const KIND_INFO = {
  pageLayout: {
    isDetect: true,
    timeoutMs: PAGE_LAYOUT_TIMEOUT_MS,
    models: ['layout'],
  },
  translateDetect: {
    isDetect: true,
    timeoutMs: TRANSLATE_DETECT_TIMEOUT_MS,
    models: ['layout'],
  },
  outline: {
    isDetect: true,
    timeoutMs: TRANSLATE_DETECT_TIMEOUT_MS,
    models: ['layout'],
  },
  formulas: {
    isDetect: false,
    timeoutMs: FORMULAS_TIMEOUT_MS,
    models: ['layout', 'formula'],
  },
  formulaAt: {
    isDetect: false,
    timeoutMs: FORMULAS_TIMEOUT_MS,
    models: ['formula'],
  },
  figures: {
    isDetect: false,
    timeoutMs: FIGURES_TIMEOUT_MS,
    models: ['layout'],
  },
} as const

/**
 * @description 按模型就绪状态选出可认领的任务种类。
 */
function runnableKinds(models: ExtractModelPaths): string[] {
  return Object.entries(KIND_INFO)
    .filter(([, { models: required }]) => required.every(id => models[id] !== null))
    .map(([kind]) => kind)
}

/**
 * @description 熔断：同一行在窗口内被抢占达到该次数即判 failed，杜绝乒乓。
 */
const PREEMPT_MAX = 5
const PREEMPT_WINDOW_MS = 60_000
/**
 * @description 协作取消等待上限：超过则硬杀进程兜底。
 */
const CANCEL_TIMEOUT_MS = 15_000

/**
 * @description figures 与 formulas 任务经 onEvent 即时转发的 worker 事件（done/error 由引擎结算）。
 */
export type ExtractEvent
  = | { type: 'progress', page: number, totalPages: number, figures: number, references: number }
    | { type: 'outline-progress', page: number, totalPages: number }
    | { type: 'figure', page: number, kind: string, num: number, caption: string, file: string }
    | { type: 'formula', page: number, num: number, latex: string, region: FormulaRegionRect }
    | { type: 'formula-progress', page: number, totalPages: number, formulas: number }
    | { type: 'reference', page: number, num: string, raw: string }

/**
 * @description figures 与 formulas 任务回值：duplicate = 同键活跃任务已存在，本次未入队。
 */
export type ExtractResult
  = | { type: 'done', count: number, references?: number, formula?: FormulaItem }
    | { type: 'error', message: string }
    | { type: 'cancelled' }
    | { type: 'duplicate' }

/**
 * @description pageLayout 任务回值（abstract null = 无摘要框/失败/超时/被取消；error 为失败真因，
 *  正常空结果不带 error——「跑通但未检出」与「跑失败」严格区分）。
 */
export interface PageLayoutResult { abstract: string | null, error?: string }

/**
 * @description 抢占统计（会话累计，重启归零）：count=抢占次数，wastedMs=被抢占任务已运行时长合计。
 */
export interface ExtractStats { count: number, wastedMs: number }

/**
 * @description 运行中任务登记（引擎内部状态：调度参数 + 取消/回流控制位）。
 */
interface Running {
  rowId: string
  row: ExtractTaskRow
  taskId: number
  kind: 'figures' | 'formulas' | 'formulaAt' | 'pageLayout' | 'translateDetect' | 'outline'
  priority: number
  label: string
  job: Record<string, unknown>
  models: ExtractModelPaths
  timeoutMs: number
  /** runner 注入：figures 流式事件转发 / 重跑清理 / 业务结算 */
  onEvent: ((ev: ExtractEvent) => void) | null
  onStart: (() => void) | null
  /** runner 侧每行暂存（如 figures 计数），引擎不解释 */
  mem: Record<string, number>
  entry: Slot | null
  startedAt: number
  /** 启动时全局最大 seq：只有 seq 大于它的等待任务（启动后才插入）才可同级抢占本任务 */
  startedSeq: number
  /** 正在协作取消中（等 worker 回 cancelled），期间不再被选为抢占目标 */
  cancelling: boolean
  /** 取消完成后优先认领的等待行 id（抢占腾位用；null=常规派发） */
  cancelThenClaim: string | null
  /** 取消完成后是否回 pending（抢占回流 true；纯取消 false） */
  requeueOnCancel: boolean
  cancelTimer: NodeJS.Timeout | null
  timer: NodeJS.Timeout | null
  pageAbort: AbortController
  settled: boolean
}

/**
 * @description 进程池槽位：proc=null 表示待 fork；pending 非空即占用。
 */
interface Slot {
  proc: UtilityProcess | null
  pending: Running | null
  inferenceDevice: OnnxInferenceDevice | null
  gpuDeviceId: number | null
}

/**
 * @description 工作进程回报消息（按 taskId 路由结算）。
 */
type Msg = Record<string, unknown>

/**
 * @description 提取引擎的任务载荷、事件、页框、成果提交和结算回调。
 */
export interface RowRunner {
  job: (row: ExtractTaskRow, models: ExtractModelPaths) => Record<string, unknown>
  onStart?: (row: ExtractTaskRow) => void
  onEvent?: (row: ExtractTaskRow, ev: ExtractEvent) => void
  /** 业务任务的页框供给：缓存命中直回，缺页经检测池推理（页级重试耗尽后 reject → 任务失败） */
  boxFor: (row: ExtractTaskRow, page: number, models: ExtractModelPaths, signal: AbortSignal) => Promise<LayoutBox[]>
  // 图表提交抛错时，引擎将工作进程的成功回报转换为任务失败。
  commitFigures: (row: ExtractTaskRow, result: Extract<ExtractResult, { type: 'done' }>) => void
  settled: (row: ExtractTaskRow, result: ExtractResult | PageLayoutResult | TranslateDetectResult) => void
}

/**
 * @description 回值按任务种类归一：检测类带 error 真因（结算记 failed），figures 直接失败
 */
function errorValue(p: Running, message: string): ExtractResult | PageLayoutResult | TranslateDetectResult {
  if (p.kind === 'pageLayout')
    return { abstract: null, error: message }
  if (KIND_INFO[p.kind].isDetect)
    return { pages: null, error: message }
  return { type: 'error', message }
}

export class ExtractorService {
  /** 主库句柄（孤儿清扫的论文/附件存在性校验） */
  private handle: DbHandle
  /** 本机库句柄（任务队列与版面缓存） */
  private localHandle: DbHandle
  private core: Core
  private runner: RowRunner
  private slots: Slot[] = []
  private running = new Map<number, Running>()
  private maxConcurrency = 1
  private inferenceDevice: OnnxInferenceDevice = 'cpu'
  private gpuDeviceId = 0
  private seq = 0
  private stats: ExtractStats = { count: 0, wastedMs: 0 }
  private onStats: ((s: ExtractStats) => void) | null
  /** 排队行被取消时兑现业务 waiter；waiter 表由装配层持有 */
  private onTaskCancelled: ((rowId: string) => void) | null
  private idleTimer: NodeJS.Timeout | null = null
  private dispatchEnabled = false
  private dispatching = false
  /** 派发重入期间合并的补派发请求（microtask 续跑） */
  private wantDispatch = false
  /** 熔断：同一行在窗口内被抢占的计数 */
  private preempts = new Map<string, { count: number, firstAt: number }>()

  /**
   * @description 构造提取引擎。
   * @param core 存储上下文。
   * @param runner 任务结算回调。
   * @param onStats 抢占统计回调。
   * @param onTaskCancelled 排队任务取消时的 waiter 兑现回调。
   */
  constructor(
    core: Core,
    runner: RowRunner,
    onStats?: (s: ExtractStats) => void,
    onTaskCancelled?: (rowId: string) => void,
  ) {
    this.core = core
    this.handle = core.handle
    this.localHandle = core.localHandle
    this.runner = runner
    this.onStats = onStats ?? null
    this.onTaskCancelled = onTaskCancelled ?? null
  }

  /**
   * @description 启用提取任务派发并处理待认领任务。
   */
  start(): void {
    if (this.dispatchEnabled)
      return
    this.dispatchEnabled = true
    this.dispatch()
  }

  /**
   * @description 清理孤儿任务并将中断的 running 行恢复为 pending。
   * @remarks 仅在派发停用且没有运行中的工作进程时调用。
   */
  recoverQueue(): void {
    tasksRepo.sweepOrphans(this.localHandle, this.handle)
    tasksRepo.requeueOrphans(this.localHandle)
  }

  /**
   * @description 业务侧插行后的即时派发通知（入库事务提交 / 摘要路由 / 手动提取改行后调用）。
   */
  notify(): void {
    this.dispatch()
  }

  /**
   * @description 调整并行进程数上限（1–4）；派发启用后按新上限认领任务。
   */
  setConcurrency(n: number): void {
    const v = clampRange(n, EXTRACT_CONCURRENCY)
    this.maxConcurrency = v
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > v; i--) {
      const s = this.slots[i]
      if (!s.pending) {
        this.destroySlot(s)
        this.slots.splice(i, 1)
      }
    }
    this.dispatch()
  }

  /**
   * @description 更新 ONNX 推理设备；空闲进程立即回收，运行任务完成后回收旧设备进程。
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
        !slot.pending
        && slot.proc
        && (slot.inferenceDevice !== device || slot.gpuDeviceId !== normalizedGpuDeviceId)
      ) {
        this.destroySlot(slot)
      }
    }
  }

  /**
   * @description 抢占统计快照（会话累计）。
   */
  getStats(): ExtractStats {
    return { ...this.stats }
  }

  /**
   * @description 取消业务键（key = paperId\u001fattachmentId）：关联排队行置 cancelled、运行任务停止后置 cancelled；无活跃行时静默。
   */
  cancel(key: string): void {
    const [paperId, attachmentId] = key.split('\u001F')
    const runningRows: Running[] = []
    // 先取消排队行再结算运行任务：settle 末尾会 dispatch，避免把尚未取消的排队行重新拉起
    for (const row of tasksRepo.activeForAttachment(this.localHandle, paperId, attachmentId)) {
      const p = this.runningByRow(row.id)
      if (p) {
        runningRows.push(p)
      }
      else {
        tasksRepo.cancelTask(this.localHandle, row.id)
        this.onTaskCancelled?.(row.id)
      }
    }
    for (const p of runningRows) this.settle(p, { type: 'cancelled' })
  }

  /**
   * @description 按行终止单个提取任务并兑现回值，终态行保持原状态。
   */
  cancelTask(rowId: string): void {
    const running = this.runningByRow(rowId)
    if (running) {
      this.settle(running, { type: 'cancelled' })
    }
    else if (tasksRepo.cancelTask(this.localHandle, rowId)) {
      this.onTaskCancelled?.(rowId)
      this.dispatch()
    }
  }

  /**
   * @description 论文删除前的队列清理：取消该论文全部活跃任务（运行中杀槽按 cancelled 结算，排队行置 cancelled）。
   */
  cancelByPaper(paperId: string): void {
    const runningRows = [
      ...this.running.values(),
    ].filter(p => p.row.paperId === paperId)
    const runningIds = new Set(runningRows.map(p => p.rowId))
    const cancelledIds = tasksRepo.cancelByPaper(this.localHandle, paperId)
    for (const id of cancelledIds) {
      if (!runningIds.has(id))
        this.onTaskCancelled?.(id)
    }
    for (const p of runningRows) this.settle(p, { type: 'cancelled' })
  }

  /**
   * @description 论文删除后的本机表清理：清其任务行与版面缓存行（跨库无 FK 级联，删论文命令编排层调用）。
   * @param paperId 论文 id。
   * @param attachmentIds 该论文全部附件 id（命令层已取）。
   */
  purgePaperData(paperId: string, attachmentIds: string[]): void {
    tasksRepo.deleteByPaper(this.localHandle, paperId, attachmentIds)
    layoutCache.deleteByAttachments(this.localHandle, attachmentIds)
  }

  /**
   * @description 附件删除后的本机表清理：清其任务行与版面缓存行（跨库无 FK 级联，删附件命令编排层调用）。
   * @param attachmentId 附件 id。
   */
  purgeAttachmentData(attachmentId: string): void {
    tasksRepo.deleteByAttachment(this.localHandle, attachmentId)
    layoutCache.deleteByAttachments(this.localHandle, [attachmentId])
  }

  /**
   * @description 手动提取（figures 优先级提升到 50）：排队行改行优先级；运行中行抢占后以 50 重排队。
   */
  prioritizeFigures(paperId: string): void {
    for (const row of tasksRepo.activeFigures(this.localHandle, paperId)) {
      const p = this.runningByRow(row.id)
      if (p) {
        tasksRepo.setPriority(this.localHandle, row.id, 50)
        this.preemptRunning(p, { requeue: true, priority: 50 })
      }
      else {
        tasksRepo.setPriority(this.localHandle, row.id, 50)
      }
    }
    this.dispatch()
  }

  /**
   * @description 手动公式提取时提升该论文活跃任务优先级，并让运行中的低优先级任务让位。
   */
  prioritizeFormulas(paperId: string): void {
    for (const row of tasksRepo.activeFormulas(this.localHandle, paperId)) {
      const p = this.runningByRow(row.id)
      if (p) {
        tasksRepo.setPriority(this.localHandle, row.id, 50)
        this.preemptRunning(p, { requeue: true, priority: 50 })
      }
      else {
        tasksRepo.setPriority(this.localHandle, row.id, 50)
      }
    }
    this.dispatch()
  }

  /**
   * @description 派发循环：空闲槽直接认领最高优先级 pending；槽满时若最高 pending 不低于某个运行中任务的优先级（同级可抢），抢占最近开始者腾位并优先派发该等待任务。
   * @remarks 重入合并（microtask 补派发）。
   */
  private dispatch(): void {
    if (!this.dispatchEnabled)
      return
    if (this.dispatching) {
      this.wantDispatch = true
      return
    }
    this.dispatching = true
    try {
      const models = installedModels(this.core)
      const kinds = runnableKinds(models)
      if (!kinds.length)
        return
      // 有界循环：宁可少派发也不能无界阻塞主线程（每轮最多填槽，冲突时最多发起一次协作取消后让位）
      let guard = 0
      while (guard++ < 64) {
        // 占用数为准（而非存在空闲槽）：缩容后超出上限的闲置槽不得再接新任务
        const busy = this.slots.filter(s => s.pending).length
        if (busy < this.maxConcurrency) {
          const claimed = tasksRepo.claimNext(this.localHandle, kinds)
          if (!claimed)
            break
          this.launch(claimed, models)
          continue
        }
        // 槽满：已有任务在协作取消中则等其回 cancelled，避免同时叠多个取消
        if ([
          ...this.running.values(),
        ].some(p => p.cancelling)) {
          break
        }
        const waiter = tasksRepo.peekNextPending(this.localHandle, kinds)
        if (!waiter)
          break
        const victim = this.pickVictim(waiter)
        if (!victim)
          break
        // 协作取消 victim，腾位后由 finishCancel 优先派发 waiter（waiter 仍是 pending，不动）
        this.preemptRunning(victim, { requeue: true, nextClaimId: waiter.id })
        break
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
   * @description 选抢占目标：优先级严格低于等待任务的运行中任务，或同级但「等待任务在其启动后才到达」（waiter.seq > victim.startedSeq，单调序号判先后，绝不解析时间）。取优先级最低者，同级取启动最早者。
   */
  private pickVictim(waiter: ExtractTaskRow): Running | null {
    let best: Running | null = null
    for (const p of this.running.values()) {
      if (p.cancelling)
        continue
      const canPreempt
        = waiter.priority > p.priority
          || (waiter.priority === p.priority && waiter.seq > p.startedSeq)
      if (!canPreempt)
        continue
      if (
        !best
        || p.priority < best.priority
        || (p.priority === best.priority && p.startedSeq < best.startedSeq)
      ) {
        best = p
      }
    }
    return best
  }

  /**
   * @description 抢占运行中任务：统计累计 + 协作取消其槽进程 + 回 pending（可选改优先级）。
   * @remarks 仅由 dispatch/cancel 路径调用，腾位后由调用方继续派发；窗口内反复抢占触发熔断判 failed。
   */
  private preemptRunning(
    p: Running,
    opts: { requeue: boolean, priority?: number, nextClaimId?: string },
  ): void {
    const wastedMs = Math.max(0, Date.now() - p.startedAt)
    this.stats = { count: this.stats.count + 1, wastedMs: this.stats.wastedMs + wastedMs }
    this.onStats?.(this.stats)
    // 熔断：同一行在窗口内被反复抢占则判失败，放弃重排（防止任何规则漏洞再次拖死）
    const now = Date.now()
    const rec = this.preempts.get(p.rowId)
    const inWindow = !!rec && now - rec.firstAt <= PREEMPT_WINDOW_MS
    const count = inWindow
      ? rec.count + 1
      : 1
    this.preempts.set(p.rowId, {
      count,
      firstAt: inWindow ? rec.firstAt : now,
    })
    engLog.debug(`preempt: ${p.label} 已运行 ${wastedMs}ms（窗口内第 ${count} 次）`)
    if (count >= PREEMPT_MAX) {
      this.preempts.delete(p.rowId)
      if (p.entry) {
        this.destroySlot(p.entry)
        p.entry = null
      }
      this.settle(p, errorValue(p, `preempt storm：同一任务被反复抢占（${count} 次）`))
      return
    }
    if (opts.priority !== undefined)
      tasksRepo.setPriority(this.localHandle, p.rowId, opts.priority)
    p.cancelling = true
    p.pageAbort.abort()
    p.cancelThenClaim = opts.nextClaimId ?? null
    p.requeueOnCancel = opts.requeue
    const proc = p.entry?.proc
    if (!proc) {
      this.finishCancel(p)
      return
    }
    try {
      proc.postMessage({ type: 'cancel', taskId: p.taskId })
    }
    catch (e) {
      engLog.error(`取消下发失败 ${p.label}: ${e instanceof Error
        ? e.message
        : String(e)}`)
      this.forceCancelTimeout(p)
      return
    }
    p.cancelTimer = setTimeout(() => this.forceCancelTimeout(p), CANCEL_TIMEOUT_MS)
  }

  /**
   * @description 解除任务的运行态但不结算（抢占回流用）：清计时器（含取消计时器）与运行表登记。
   */
  private detach(p: Running): void {
    if (p.timer) {
      clearTimeout(p.timer)
      p.timer = null
    }
    if (p.cancelTimer) {
      clearTimeout(p.cancelTimer)
      p.cancelTimer = null
    }
    if (p.taskId)
      this.running.delete(p.taskId)
    p.pageAbort.abort()
    if (p.entry)
      p.entry.pending = null
    p.taskId = 0
    p.entry = null
    p.startedAt = 0
  }

  /**
   * @description 运行行 → worker 派发：onStart 清理钩子 → postMessage + 挂超时。
   */
  private launch(row: ExtractTaskRow, models: ExtractModelPaths): void {
    const slot = this.acquireSlot()
    if (!slot) {
      // 认领后无槽（并发窗口）：回 pending 等下一轮
      tasksRepo.requeueTask(this.localHandle, row.id)
      this.dispatch()
      return
    }
    const kind: keyof typeof KIND_INFO
      = row.kind === 'pageLayout'
        || row.kind === 'translateDetect'
        || row.kind === 'outline'
        || row.kind === 'formulas'
        || row.kind === 'formulaAt'
        ? row.kind
        : 'figures'
    const p: Running = {
      rowId: row.id,
      row,
      taskId: ++this.seq,
      kind,
      priority: row.priority,
      label: `${row.paperId ?? ''} :: ${row.pdfPath.split(/[\\/]/).pop() ?? row.pdfPath}`,
      job: this.runner.job(row, models),
      models,
      timeoutMs: KIND_INFO[kind].timeoutMs,
      onEvent: ev => this.runner.onEvent?.(row, ev),
      onStart: () => this.runner.onStart?.(row),
      mem: {},
      entry: slot,
      startedAt: Date.now(),
      startedSeq: tasksRepo.maxSeq(this.localHandle),
      cancelling: false,
      cancelThenClaim: null,
      requeueOnCancel: false,
      cancelTimer: null,
      timer: null,
      pageAbort: new AbortController(),
      settled: false,
    }
    slot.pending = p
    this.running.set(p.taskId, p)
    try {
      p.onStart?.()
    }
    catch (e) {
      const message = e instanceof Error
        ? e.message
        : String(e)
      engLog.error(`onStart 失败 ${p.label}: ${message}`)
      if (kind === 'figures') {
        this.settle(p, errorValue(p, `准备图表临时目录失败：${message}`))
        return
      }
    }
    let child: UtilityProcess
    try {
      child = this.ensureProcess(slot)
      child.postMessage({
        type: 'run',
        taskId: p.taskId,
        kind,
        ...p.job,
        inferenceDevice: this.inferenceDevice,
        gpuDeviceId: this.gpuDeviceId,
      })
    }
    catch (e) {
      // fork/postMessage 同步失败：按失败结算，不留 running 幽灵行与空占槽位
      engLog.error(`工作进程启动失败 ${p.label}: ${e instanceof Error
        ? e.message
        : String(e)}`)
      this.settle(p, errorValue(p, `提取工作进程启动失败: ${e instanceof Error
        ? e.message
        : String(e)}`))
      return
    }
    p.timer = setTimeout(() => {
      engLog.error(`timeout: ${p.label}（${p.timeoutMs / 1000}s）`)
      // 超时真终止：任务循环不可中断，先杀进程再结算——防止被超时任务的循环继续占用
      // CPU，并与复用该槽位的新任务在同一进程并发运行
      if (p.entry) {
        this.destroySlot(p.entry)
        p.entry = null
      }
      this.settle(p, errorValue(p, `提取超时（${p.timeoutMs / 1000}s）：${p.label}`))
    }, p.timeoutMs)
  }

  /**
   * @description 取空闲槽；占用数达上限则拒绝（缩容后超出上限的闲置槽不参与），未达上限且无空闲则新建槽位（进程由 ensureProcess 懒 fork）。
   */
  private acquireSlot(): Slot | null {
    const busy = this.slots.filter(s => s.pending).length
    if (busy >= this.maxConcurrency)
      return null
    const free = this.slots.find(s => !s.pending)
    if (free)
      return free
    const s: Slot = {
      proc: null,
      pending: null,
      inferenceDevice: null,
      gpuDeviceId: null,
    }
    this.slots.push(s)
    return s
  }

  /**
   * @description 槽位绑定的工作进程（懒 fork）：回报消息按 taskId 路由结算，异常退出结算当前任务。
   * @remarks 进程内 pdfium 实例与模型会话按进程缓存，槽位复用即复用。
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
    const child = utilityProcess.fork(join(__dirname, 'extractWorker.js'), [], {
      serviceName: 'extract-worker',
    })
    slot.proc = child
    slot.inferenceDevice = this.inferenceDevice
    slot.gpuDeviceId = this.gpuDeviceId
    child.on('message', (msg: Msg) => {
      const p = this.running.get(Number(msg.taskId))
      if (!p)
        return
      if (msg.type === 'warning') {
        engLog.warn(`GPU 推理初始化失败 ${p.label}，回退 CPU: ${String(msg.message ?? '')}`)
        return
      }
      if (msg.type === 'needBoxes') {
        const signal = p.pageAbort.signal
        const page = Number(msg.page)
        // 页框等待绑定到本次派发。抢占回队后，迟到的回框不能投给再次认领的任务。
        void Promise.resolve()
          .then(() => {
            signal.throwIfAborted()
            return this.runner.boxFor(p.row, page, p.models, signal)
          })
          .then((boxes) => {
            if (!signal.aborted) {
              child.postMessage({
                type: 'boxes',
                taskId: p.taskId,
                page,
                boxes,
              })
            }
          })
          .catch((e: unknown) => {
            if (!signal.aborted) {
              child.postMessage({
                type: 'boxesError',
                taskId: p.taskId,
                page,
                message: e instanceof Error
                  ? e.message
                  : String(e),
              })
            }
          })
        return
      }
      if (msg.type === 'cancelled') {
        this.finishCancel(p)
        return
      }
      if (p.kind === 'figures' && p.cancelling && (msg.type === 'done' || msg.type === 'error')) {
        this.finishCancel(p)
        return
      }
      if (p.kind === 'pageLayout') {
        if (msg.type === 'result') {
          const abstract = String(msg.abstract ?? '').trim()
          this.settle(p, { abstract: abstract || null })
        }
        else if (msg.type === 'error') {
          this.settle(p, errorValue(p, String(msg.message ?? '工作进程错误')))
        }
        return
      }
      if (p.kind === 'translateDetect' || p.kind === 'outline') {
        if (msg.type === 'result') {
          this.settle(p, { pages: (msg.pages ?? null) as TranslateDetectResult['pages'] })
        }
        else if (msg.type === 'error') {
          this.settle(p, errorValue(p, String(msg.message ?? '工作进程错误')))
        }
        else if (p.kind === 'outline' && msg.type === 'progress') {
          try {
            p.onEvent?.({
              type: 'outline-progress',
              page: Number(msg.page ?? 0),
              totalPages: Number(msg.totalPages ?? 0),
            })
          }
          catch (e) {
            engLog.error(`大纲检测进度回调失败 ${p.label}: ${e instanceof Error
              ? e.message
              : String(e)}`)
          }
        }
        return
      }
      if (msg.type === 'done') {
        this.settle(p, {
          type: 'done',
          count: Number((p.kind === 'formulas' || p.kind === 'formulaAt'
            ? msg.formulas
            : msg.figures) ?? 0),
          references: Number(msg.references ?? 0),
        })
      }
      else if (msg.type === 'error') {
        this.settle(p, {
          type: 'error',
          message: String(msg.message ?? ''),
        })
      }
      else {
        // 事件处理可能执行公式落库或广播，单次异常由消息循环记录。
        try {
          this.runner.onEvent?.(p.row, msg as unknown as ExtractEvent)
        }
        catch (e) {
          engLog.error(`事件处理失败 ${p.label}: ${e instanceof Error
            ? e.message
            : String(e)}`)
        }
      }
    })
    child.on('exit', () => {
      // 仅当前绑定进程的退出有效：取消路径先解除引用再 kill，避免殃及复用槽位的新任务
      if (slot.proc !== child)
        return
      const p = slot.pending
      slot.proc = null
      slot.inferenceDevice = null
      slot.gpuDeviceId = null
      if (p)
        this.settle(p, errorValue(p, '提取工作进程异常退出'))
      else this.dispatch()
    })
    return child
  }

  /**
   * @description 提交图表产物后写入任务终态，再通知业务层并继续派发。
   */
  private settle(p: Running, result: ExtractResult | PageLayoutResult | TranslateDetectResult): void {
    if (p.settled)
      return
    const cancelled = 'type' in result && result.type === 'cancelled'
    if (cancelled)
      tasksRepo.cancelTask(this.localHandle, p.rowId)
    p.settled = true
    if (p.timer) {
      clearTimeout(p.timer)
      p.timer = null
    }
    if (p.cancelTimer) {
      clearTimeout(p.cancelTimer)
      p.cancelTimer = null
    }
    this.running.delete(p.taskId)
    this.preempts.delete(p.rowId)
    p.pageAbort.abort()
    if (p.entry) {
      p.entry.pending = null
      if (
        cancelled
        || p.entry.inferenceDevice !== this.inferenceDevice
        || p.entry.gpuDeviceId !== this.gpuDeviceId
      ) {
        this.destroySlot(p.entry)
      }
    }
    p.entry = null
    if (p.kind === 'figures' && 'type' in result && result.type === 'done') {
      try {
        this.runner.commitFigures(p.row, result)
      }
      catch (error) {
        result = errorValue(p, `图表产物提交失败：${error instanceof Error
          ? error.message
          : String(error)}`)
      }
    }
    if ('type' in result && (result.type === 'done' || result.type === 'error')) {
      try {
        if (result.type === 'done')
          tasksRepo.settleTask(this.localHandle, p.rowId, 'done', { resultCount: result.count })
        else
          tasksRepo.settleTask(this.localHandle, p.rowId, 'failed', { lastError: result.message })
      }
      catch (error) {
        if (p.kind !== 'figures')
          throw error
        const message = `图表任务状态写入失败：${error instanceof Error
          ? error.message
          : String(error)}`
        if (result.type === 'error') {
          engLog.error(`${p.label}: ${message}`)
        }
        else {
          result = { type: 'error', message }
          try {
            tasksRepo.settleTask(this.localHandle, p.rowId, 'failed', { lastError: message })
          }
          catch (settleError) {
            engLog.error(`写入图表任务失败状态出错 ${p.label}: ${String(settleError)}`)
          }
        }
      }
    }
    else if ('pages' in result) {
      // translateDetect 终态：带 error = 跑失败（记真因）；无 error 的 pages null 由编排层整篇报错
      const r = result
      if (r.error)
        tasksRepo.settleTask(this.localHandle, p.rowId, 'failed', { lastError: r.error })
      else tasksRepo.settleTask(this.localHandle, p.rowId, 'done', {})
    }
    else if ('abstract' in result) {
      // pageLayout 终态：未检出摘要属正常结果（done+lastError 标记）；带 error = 跑失败（记真因）
      const r = result
      if (r.error) {
        tasksRepo.settleTask(this.localHandle, p.rowId, 'failed', { lastError: r.error })
      }
      else {
        tasksRepo.settleTask(this.localHandle, p.rowId, 'done', {
          lastError: r.abstract ? undefined : '摘要未检出',
        })
      }
    }
    this.scheduleIdleSweep()
    try {
      this.runner.settled(p.row, result)
    }
    catch (e) {
      engLog.error(`结算回调失败 ${p.label}: ${e instanceof Error
        ? e.message
        : String(e)}`)
      if (p.kind !== 'figures' && 'type' in result && result.type === 'done') {
        try {
          tasksRepo.settleTask(this.localHandle, p.rowId, 'failed', {
            lastError: `业务结算失败: ${e instanceof Error
              ? e.message
              : String(e)}`,
          })
        }
        catch (e2) {
          engLog.error(`结算失败改记 failed 失败 ${p.label}: ${e2 instanceof Error
            ? e2.message
            : String(e2)}`)
        }
      }
    }
    this.dispatch()
  }

  /**
   * @description 协作取消完成：清计时器、释放槽位、回 pending（原 seq 不变，天然不反抢）、优先派发等待行。
   */
  private finishCancel(p: Running): void {
    if (p.settled)
      return
    if (p.cancelTimer) {
      clearTimeout(p.cancelTimer)
      p.cancelTimer = null
    }
    const next = p.cancelThenClaim
    const requeue = p.requeueOnCancel
    this.detach(p)
    if (requeue)
      tasksRepo.requeueTask(this.localHandle, p.rowId)
    this.resumeDispatch(next)
  }

  /**
   * @description 取消超时兜底：硬杀进程并按回流处理，避免槽位被永久占用。
   */
  private forceCancelTimeout(p: Running): void {
    if (p.settled)
      return
    if (p.cancelTimer) {
      clearTimeout(p.cancelTimer)
      p.cancelTimer = null
    }
    const next = p.cancelThenClaim
    const requeue = p.requeueOnCancel
    if (p.entry) {
      this.destroySlot(p.entry)
      p.entry = null
    }
    this.detach(p)
    if (requeue)
      tasksRepo.requeueTask(this.localHandle, p.rowId)
    this.resumeDispatch(next)
  }

  /**
   * @description 释放槽位后恢复派发：优先认领指定等待行，否则常规派发。
   */
  private resumeDispatch(nextClaimId: string | null): void {
    this.scheduleIdleSweep()
    if (nextClaimId) {
      const models = installedModels(this.core)
      const c = tasksRepo.claimById(this.localHandle, nextClaimId, runnableKinds(models))
      if (c) {
        this.launch(c, models)
        return
      }
    }
    this.dispatch()
  }

  /**
   * @description 空闲回收：GPU 池空闲后立即 kill 工作进程释放显存，CPU 池空闲 IDLE_DESTROY_MS 后回收；期间任一任务启动则取消。
   */
  private scheduleIdleSweep(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!this.slots.length || this.slots.some(s => s.pending))
      return
    const idleDelay = this.inferenceDevice === 'gpu'
      ? 0
      : IDLE_DESTROY_MS
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.slots.some(s => s.pending))
        return
      for (const s of this.slots) this.destroySlot(s)
      if (this.slots.length > this.maxConcurrency)
        this.slots.length = this.maxConcurrency
      engLog.info(
        this.inferenceDevice === 'gpu'
          ? 'GPU 池空闲，关闭提取工作进程并释放显存'
          : `空闲 ${IDLE_DESTROY_MS / 60000} 分钟，关闭提取工作进程`,
      )
    }, idleDelay)
  }

  /**
   * @description 销毁槽位的工作进程并解除占用与引用（exit 事件回调与之幂等）。
   * @remarks 占用标记随销毁一并解除：取消超时/熔断路径先毁槽再 detach（entry 已置空无从清 pending），槽位释放只能由销毁单一负责——否则空占槽位会让派发永久停摆。
   */
  private destroySlot(slot: Slot): void {
    slot.pending = null
    const proc = slot.proc
    slot.proc = null
    slot.inferenceDevice = null
    slot.gpuDeviceId = null
    proc?.kill()
  }

  /**
   * @description 按任务行 id 查运行中任务。
   */
  private runningByRow(rowId: string): Running | null {
    for (const p of this.running.values()) {
      if (p.rowId === rowId)
        return p
    }
    return null
  }

  /**
   * @description 应用退出清算：清定时器（含取消计时器）、按取消结算全部运行中任务（行置 cancelled）、kill 全部进程。
   */
  destroy(): void {
    const running = [
      ...this.running.values(),
    ]
    this.suspend()
    for (const p of running) {
      try {
        tasksRepo.cancelTask(this.localHandle, p.rowId)
        this.runner.settled(p.row, { type: 'cancelled' })
      }
      catch (e) {
        engLog.error(`退出清算失败 ${p.label}: ${e instanceof Error
          ? e.message
          : String(e)}`)
      }
    }
  }

  /**
   * @description 存储迁移前停摆：杀全部工作进程并清空运行表，运行中任务的行状态保持 running（迁移成功则重启后由 requeueOrphans 回 pending 重跑；取消则 resume 立即重跑）。
   */
  suspend(): void {
    this.dispatchEnabled = false
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    for (const p of this.running.values()) {
      p.settled = true
      this.detach(p)
    }
    this.running.clear()
    for (const s of this.slots) this.destroySlot(s)
    this.slots = []
  }

  /**
   * @description 迁移取消/失败后的恢复：运行行回 pending 并重新派发（与启动修复同一路径）。
   */
  resume(): void {
    if (this.dispatchEnabled)
      return
    this.recoverQueue()
    this.start()
  }
}
