import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { UtilityProcess } from 'electron'
import { join } from 'node:path'
import { normalizeOnnxGpuDeviceId } from '@shared/lib/inferenceDevice'
import { utilityProcess } from 'electron'

/**
 * @description 全槽空闲回收延时（毫秒）：GPU 空闲即杀释放显存，CPU 池保活此时长。
 */
export const SLOT_IDLE_DESTROY_MS = 10 * 60_000

/**
 * @description 推理工作进程槽位：proc=null 待 fork；occupant 非空即占用。
 */
export interface PoolSlot<T> {
  proc: UtilityProcess | null
  /** 当前占用者（页请求或运行任务）；null 即空闲。 */
  occupant: T | null
  /** 进程上次加载模型用的推理设备；与期望设备不一致时槽位不复用。 */
  inferenceDevice: OnnxInferenceDevice | null
  gpuDeviceId: number | null
}

/**
 * @description 推理槽位池机械生命周期基类：槽位形状、获取/释放/销毁、懒 fork 与设备复用判定、
 * 空闲回收、并发缩容。调度语义（队列/认领/抢占/超时/重试）与消息路由由子类自行实现。
 * @remarks destroySlot 是槽位释放的唯一入口（清占用与杀进程合一）；exit 回调经子类结算占用者。
 *   占用标记由调用方在 acquireSlot 之后写入 occupant。
 */
export abstract class SlotPoolBase<T> {
  protected slots: PoolSlot<T>[] = []
  protected maxConcurrency = 1
  protected inferenceDevice: OnnxInferenceDevice = 'cpu'
  protected gpuDeviceId = 0
  private idleTimer: NodeJS.Timeout | null = null

  /** 工作进程入口文件名（__dirname 相对）。 */
  protected abstract readonly workerEntryName: string
  /** utilityProcess serviceName。 */
  protected abstract readonly serviceName: string

  /**
   * @description 调整并发上限并裁掉超限的空闲槽（倒序，占用槽不动）。
   */
  protected shrinkTo(v: number): void {
    this.maxConcurrency = v
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > v; i--) {
      const s = this.slots[i]
      if (!s.occupant) {
        this.destroySlot(s)
        this.slots.splice(i, 1)
      }
    }
  }

  /**
   * @description 更新 ONNX 推理设备；空闲且设备不一致的槽立即回收，运行中槽由调用方在结算时回收。
   * @param device 当前设备设置。
   * @param gpuDeviceId 当前 GPU 适配器编号。
   */
  protected setDevice(device: OnnxInferenceDevice, gpuDeviceId = this.gpuDeviceId): void {
    const normalizedGpuDeviceId = normalizeOnnxGpuDeviceId(gpuDeviceId)
    if (device === this.inferenceDevice && normalizedGpuDeviceId === this.gpuDeviceId)
      return
    this.inferenceDevice = device
    this.gpuDeviceId = normalizedGpuDeviceId
    for (const slot of this.slots) {
      if (
        !slot.occupant
        && slot.proc
        && (slot.inferenceDevice !== device || slot.gpuDeviceId !== normalizedGpuDeviceId)
      ) {
        this.destroySlot(slot)
      }
    }
  }

  /**
   * @description 取空闲槽；占用数达上限则拒绝，未达上限且无空闲则新建（进程由 ensureProcess 懒 fork）。
   */
  protected acquireSlot(): PoolSlot<T> | null {
    const busy = this.slots.filter(s => s.occupant).length
    if (busy >= this.maxConcurrency)
      return null
    const free = this.slots.find(s => !s.occupant)
    if (free)
      return free
    const s: PoolSlot<T> = {
      proc: null,
      occupant: null,
      inferenceDevice: null,
      gpuDeviceId: null,
    }
    this.slots.push(s)
    return s
  }

  /**
   * @description 释放槽位占用；设备已切换的旧进程随后销毁，同设备槽位保留复用。
   */
  protected releaseSlot(slot: PoolSlot<T>): void {
    slot.occupant = null
    if (
      slot.inferenceDevice !== this.inferenceDevice
      || slot.gpuDeviceId !== this.gpuDeviceId
    ) {
      this.destroySlot(slot)
    }
  }

  /**
   * @description 销毁槽位的工作进程并解除占用与设备标记（exit 事件回调与之幂等）。
   * @remarks 占用标记随销毁一并解除：取消/超时路径先毁槽再结算（occupant 已置空无从清点），槽位释放只能由销毁单一负责——否则空占槽位会让派发永久停摆。
   */
  protected destroySlot(slot: PoolSlot<T>): void {
    slot.occupant = null
    const proc = slot.proc
    slot.proc = null
    slot.inferenceDevice = null
    slot.gpuDeviceId = null
    proc?.kill()
  }

  /**
   * @description 销毁全部槽位的工作进程并清空槽位表（dispose 用）。
   */
  protected destroyAllSlots(): void {
    for (const s of this.slots) this.destroySlot(s)
    this.slots = []
  }

  /**
   * @description 取消挂起的空闲回收计时器（dispose 等停机路径用）。
   */
  protected stopIdleSweep(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  /**
   * @description 槽位绑定的工作进程（懒 fork）：同设备进程直接复用，设备变更或已死则重 fork；
   *   message/exit 事件经抽象钩子交由子类路由结算。
   */
  protected ensureProcess(slot: PoolSlot<T>): UtilityProcess {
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
    const child = utilityProcess.fork(join(__dirname, this.workerEntryName), [], {
      serviceName: this.serviceName,
    })
    slot.proc = child
    slot.inferenceDevice = this.inferenceDevice
    slot.gpuDeviceId = this.gpuDeviceId
    child.on('message', (msg: Record<string, unknown>) => this.onSlotMessage(slot, child, msg))
    child.on('exit', () => {
      if (slot.proc !== child)
        return
      slot.proc = null
      slot.inferenceDevice = null
      slot.gpuDeviceId = null
      this.onSlotExit(slot)
    })
    return child
  }

  /**
   * @description 空闲回收：GPU 池空闲后立即 kill 工作进程释放显存，CPU 池空闲 SLOT_IDLE_DESTROY_MS
   *   后回收；期间任一占用启动则取消。回收后槽位表保留至并发上限（进程全灭，壳位待复用）。
   */
  protected scheduleIdleSweep(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!this.slots.length || this.slots.some(s => s.occupant))
      return
    const idleDelay = this.inferenceDevice === 'gpu'
      ? 0
      : SLOT_IDLE_DESTROY_MS
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.slots.some(s => s.occupant))
        return
      this.destroyAllSlotsIdle()
      this.onIdleSwept()
    }, idleDelay)
  }

  /**
   * @description 空闲回收执行体：杀全部空闲进程并把槽位表缩到并发上限。
   */
  private destroyAllSlotsIdle(): void {
    for (const s of this.slots) this.destroySlot(s)
    if (this.slots.length > this.maxConcurrency)
      this.slots.length = this.maxConcurrency
  }

  /** 空闲回收完成后的日志点（子类写各自的日志域与文案）。 */
  protected abstract onIdleSwept(): void

  /**
   * @description 槽位进程消息路由钩子（含迟到消息的进程一致性守卫）。
   * @param slot 消息所属槽位。
   * @param child 发出消息的进程实例（用于核对 slot.proc 未被换绑）。
   * @param msg 工作进程原始消息。
   */
  protected abstract onSlotMessage(slot: PoolSlot<T>, child: UtilityProcess, msg: Record<string, unknown>): void

  /**
   * @description 槽位进程意外退出钩子（占用中的任务在此结算失败；空闲进程死亡只清标记）。
   * @param slot 进程已清空的槽位。
   */
  protected abstract onSlotExit(slot: PoolSlot<T>): void
}
