// translate 域 LLM 并发闸：跨论文任务共享的动态信号量。容量可在运行中调整
// （设置页并发数变更对后续获取生效），已获准许的持有者不受影响。

/**
 * @description 排队等待条目：放行/拒绝与 abort 清理共用同一份监听引用。
 */
interface Waiter {
  resolve: () => void
  reject: (err: unknown) => void
  signal: AbortSignal
  onAbort: () => void
}

/**
 * @description 动态容量信号量：限制同时在飞的 LLM 请求总数（service 单例持有，跨论文任务共享额度）。
 * @remarks 容量经 tune 运行中调整；容量收缩不影响已获准许的持有者，其归还后按新容量放行。
 */
export class DynamicSemaphore {
  /** 当前允许的最大同时持有数 */
  private capacity: number
  /** 当前已发放的额度数 */
  private inFlight = 0
  /** 容量满时排队等待的获取请求（FIFO） */
  private waiters: Waiter[] = []

  /**
   * @description 建计数信号量。
   * @param capacity 并发上限（下限 1）。
   */
  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.floor(capacity))
  }

  /**
   * @description 调整容量（幂等）；调大时立即放行排队中的等待者。
   */
  tune(capacity: number): void {
    this.capacity = Math.max(1, Math.floor(capacity))
    this.pump()
  }

  /**
   * @description 获取一个额度：有余量立即返回，满则 FIFO 排队等待直至 release 放行。
   * @param signal 取消信号（编排级 AbortController）；信号已中止或等待中触发中止时抛出中止原因且不占额度。
   */
  async acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted)
      throw signal.reason
    if (this.inFlight < this.capacity) {
      this.inFlight++
      return
    }
    return new Promise<void>((resolve, reject) => {
      const entry: Waiter = {
        resolve,
        reject,
        signal,
        onAbort: () => {},
      }
      entry.onAbort = () => {
        const i = this.waiters.indexOf(entry)
        if (i >= 0)
          this.waiters.splice(i, 1)
        reject(signal.reason instanceof Error
          ? signal.reason
          : new Error('等待已取消'))
      }
      signal.addEventListener('abort', entry.onAbort, { once: true })
      this.waiters.push(entry)
    })
  }

  /**
   * @description 归还一个额度并放行队首等待者（若有）。
   */
  release(): void {
    this.inFlight--
    this.pump()
  }

  /**
   * @description 按容量依序放行等待者；放行前移除其 abort 监听，防泄漏。
   */
  private pump(): void {
    while (this.inFlight < this.capacity && this.waiters.length > 0) {
      const entry = this.waiters.shift()
      if (!entry)
        break
      entry.signal.removeEventListener('abort', entry.onAbort)
      this.inFlight++
      entry.resolve()
    }
  }
}
