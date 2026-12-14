import { parentPort, Worker } from 'node:worker_threads'

type Reply<T> = { value: T } | { error: Error }
type Task<Input, Output, Detail> = (input: Input, request: (page: number) => Promise<Detail>) => Output | Promise<Output>

/**
 * @description 每个入口按需复用一条线程，串行处理以限制内存，并允许任务逐页请求主进程数据。
 * @param entry 主入口解析的绝对路径，共享模块可能单独打包到子目录。
 */
export function serialWorker<Input, Output, Detail = never>(entry: string) {
  let worker: Worker | undefined
  let idle: NodeJS.Timeout | undefined
  let tail = Promise.resolve()
  let fail: ((error: Error) => void) | undefined

  const run = (input: Input, detail?: (page: number) => Promise<Detail>) => new Promise<Output>((resolve, reject) => {
    clearTimeout(idle)
    if (!worker) {
      const child = new Worker(entry)
      worker = child
      const lost = (error: Error) => {
        if (worker !== child)
          return
        worker = undefined
        fail?.(error)
      }
      child.once('error', lost)
      child.once('exit', code => lost(new Error(`${entry} 提前退出（${code}）`)))
    }
    const active = worker
    function finish(): void {
      active.off('message', receive)
      fail = undefined
      if (worker === active) {
        idle = setTimeout(() => {
          worker = undefined
          void active.terminate()
        }, 60_000)
        idle.unref()
        active.unref()
      }
    }
    async function answer(page: number): Promise<void> {
      try {
        if (!detail)
          throw new Error('缺少页面数据提供方')
        active.postMessage({ value: await detail(page) })
      }
      catch (error) {
        active.postMessage({
          error: asError(error),
        })
      }
    }
    function receive(reply: Reply<Output> | { page: number }): void {
      if ('page' in reply) {
        void answer(reply.page)
        return
      }
      finish()
      if ('error' in reply)
        reject(reply.error)
      else
        resolve(reply.value)
    }
    fail = (error) => {
      finish()
      reject(error)
    }
    active.ref()
    active.on('message', receive)
    try {
      active.postMessage(input)
    }
    catch (error) {
      finish()
      reject(asError(error))
    }
  })

  return (input: Input, options?: {
    detail?: (page: number) => Promise<Detail>
    commit?: (output: Output) => void
  }) => {
    // 画布等读改写任务必须先提交上一份结果，下一次读取才能开始。
    const result = tail.then(async () => {
      const output = await run(input, options?.detail)
      options?.commit?.(output)
      return output
    })
    tail = result.then(() => {}, () => {})
    return result
  }
}

/**
 * @description 每次只接收一个任务，任务执行期间端口仅接收逐页请求的应答。
 */
export function serveWorker<Input, Output, Detail = never>(task: Task<Input, Output, Detail>): void {
  const port = parentPort!
  const request = (page: number) => new Promise<Detail>((resolve, reject) => {
    port.once('message', (reply: Reply<Detail>) => {
      if ('error' in reply)
        reject(reply.error)
      else
        resolve(reply.value)
    })
    port.postMessage({ page })
  })
  const accept = (input: Input) => {
    void respond(input)
  }
  async function respond(input: Input): Promise<void> {
    try {
      port.postMessage({ value: await task(input, request) })
    }
    catch (error) {
      port.postMessage({
        error: asError(error),
      })
    }
    port.once('message', accept)
  }
  port.once('message', accept)
}

/**
 * @description 统一跨线程传递的异常，避免非结构化数据导致二次克隆失败。
 */
function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(String(error))
}
