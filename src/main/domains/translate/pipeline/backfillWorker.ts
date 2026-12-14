import { readFileSync, writeFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { buildTranslatedPdf } from '@main/domains/translate/pipeline/backfill'
import { type TranslatePageData } from '@shared/types'

if (!parentPort)
  throw new Error('回填线程缺少通信端口')
const port = parentPort
const pages: TranslatePageData[] = []
const { pdfPath, stagingPath } = workerData as { pdfPath: string, stagingPath: string }

port.on('message', (batch: TranslatePageData[] | null) => {
  if (batch) {
    pages.push(...batch)
    port.postMessage('next')
    return
  }
  void render()
})
port.postMessage('next')

/**
 * @description 所有页到齐后生成暂存文件，仅在写入完成后通知主线程。
 */
async function render(): Promise<void> {
  try {
    const bytes = await buildTranslatedPdf(readFileSync(pdfPath), pages)
    writeFileSync(stagingPath, bytes, { flag: 'wx' })
    port.postMessage('done')
  }
  catch (error) {
    port.postMessage(error instanceof Error
      ? error
      : new Error(String(error)))
  }
  finally {
    port.close()
  }
}
