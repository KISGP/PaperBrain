import { OffscreenCanvasFactory, WorkerFilterFactory } from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import { getDocument } from 'pdfjs-dist'

async function render(bytes: ArrayBuffer) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    ownerDocument: globalThis as never,
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: WorkerFilterFactory,
  })
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const { width, height } = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({
      scale: Math.min(512 / width, 724 / height),
    })
    const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const context = canvas.getContext('2d')
    if (!context)
      throw new Error('无法创建封面画布')
    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      background: '#ffffff',
    }).promise
    return canvas.transferToImageBitmap()
  }
  finally {
    // 一个线程串行处理多篇论文，必须等上一份文档的解析资源释放后才能接收下一份。
    await task.destroy()
  }
}

globalThis.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    const bitmap = await render(event.data)
    globalThis.postMessage(bitmap, {
      transfer: [bitmap],
    })
  }
  catch (error) {
    globalThis.postMessage(String(error))
  }
}
