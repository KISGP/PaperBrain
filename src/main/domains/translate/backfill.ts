import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { DynamicSemaphore } from '@main/domains/translate/semaphore'
import { type TranslatePageData } from '@shared/types'

// 每个回填线程都持有整册 PDF 和字体，跨论文串行以限制峰值内存。
const slot = new DynamicSemaphore(1)

/**
 * @description 分批发送版面数据，等待线程退出后返回完整暂存文件。
 * @returns 由调用方发布并清理的暂存路径。
 * @remarks 取消可打断字体子集化和 PDF 序列化。
 */
export async function backfillPdf(pdfPath: string, outputPath: string, pages: TranslatePageData[], signal: AbortSignal): Promise<string> {
  const stagingPath = join(dirname(outputPath), `.translate-${randomUUID()}.tmp`)
  await slot.acquire(signal)
  try {
    signal.throwIfAborted()
    const worker = new Worker(join(__dirname, 'backfillWorker.js'), {
      workerData: { pdfPath, stagingPath },
    })
    const stop = () => {
      void worker.terminate()
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      await new Promise<void>((resolve, reject) => {
        let offset = 0
        let failure: Error | undefined
        let completed = false
        worker.on('message', (message: 'next' | 'done' | Error) => {
          if (signal.aborted)
            return
          if (message instanceof Error) {
            failure = message
            return
          }
          if (message === 'done') {
            completed = true
            return
          }
          try {
            const batch = pages.slice(offset, offset + 16)
            offset += batch.length
            worker.postMessage(batch.length ? batch : null)
          }
          catch (error) {
            failure = error instanceof Error
              ? error
              : new Error(String(error))
            stop()
          }
        })
        worker.on('error', (error) => {
          failure = error
        })
        worker.once('exit', (code) => {
          if (failure || !completed || code !== 0)
            reject(failure ?? new Error(`回填线程异常退出，退出码 ${code}`))
          else resolve()
        })
      })
      signal.throwIfAborted()
      return stagingPath
    }
    catch (error) {
      rmSync(stagingPath, { force: true })
      signal.throwIfAborted()
      throw error
    }
    finally {
      signal.removeEventListener('abort', stop)
    }
  }
  finally {
    slot.release()
  }
}
