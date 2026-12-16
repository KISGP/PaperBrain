/**
 * @description 网格封面分阶段限流，等待渲染的封面不占用磁盘读取名额。
 */
function queue(limit: number) {
  let running = 0
  const pending = new Set<() => void>()
  function drain() {
    while (running < limit && pending.size) {
      const start = pending.values().next().value!
      pending.delete(start)
      running++
      start()
    }
  }
  return function schedule<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T | null> {
    if (signal.aborted)
      return Promise.resolve(null)
    return new Promise((resolve, reject) => {
      function cancel() {
        pending.delete(start)
        resolve(null)
      }
      function start() {
        signal.removeEventListener('abort', cancel)
        void Promise.resolve().then(() => signal.aborted
          ? null
          : work()).then(resolve, reject).finally(() => {
          running--
          drain()
        })
      }
      pending.add(start)
      signal.addEventListener('abort', cancel, { once: true })
      drain()
    })
  }
}

export const readQueue = queue(6)
export const writeQueue = queue(2)
const renderQueue = queue(2)
const idle = new Map<Worker, number>()

function takeWorker() {
  const available = idle.keys().next().value
  if (!available)
    return new Worker(new URL('../../pdf/pdfWorker/coverWorker.ts', import.meta.url), { type: 'module' })
  window.clearTimeout(idle.get(available))
  idle.delete(available)
  return available
}

/**
 * @description 仅在取得渲染名额后读入 PDF，正常完成时复用线程，取消或异常时销毁线程。
 */
export function renderCover(id: string, name: string, signal: AbortSignal) {
  return renderQueue(signal, async () => {
    const bytes = await window.api.readPdf(id, name)
    if (signal.aborted)
      return null
    const worker = takeWorker()
    return new Promise<ImageBitmap | null>((resolve, reject) => {
      function release(reuse: boolean) {
        signal.removeEventListener('abort', abort)
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        if (!reuse) {
          worker.terminate()
          return
        }
        idle.set(worker, window.setTimeout(() => {
          idle.delete(worker)
          worker.terminate()
        }, 30000))
      }
      function abort() {
        release(false)
        resolve(null)
      }
      function fail(error: unknown) {
        release(false)
        reject(error instanceof Error
          ? error
          : new Error(String(error)))
      }
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = event => fail(new Error(event.message))
      worker.onmessageerror = () => fail(new Error('封面传输失败'))
      worker.onmessage = (event: MessageEvent<ImageBitmap | string>) => {
        if (typeof event.data === 'string') {
          fail(new Error(event.data))
          return
        }
        release(true)
        resolve(event.data)
      }
      try {
        worker.postMessage(bytes, [bytes])
      }
      catch (error) {
        fail(error)
      }
    })
  })
}
