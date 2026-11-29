import type { RenderTask } from 'pdfjs-dist'
import type { RenderJob } from './pdfDocApi'
import type { PdfRenderResult } from './pdfDocTypes'
// 渲染域：串行渲染队列（共用工作 canvas）、按请求 id 取消、整页缓存 LRU 裁剪。
import { docRef, getPage } from './pdfDocCtx'

/** 渲染工作 canvas（串行复用）；位图被 transferToImageBitmap 取走后 canvas 可继续复用 */
let workCanvas: OffscreenCanvas | null = null
let workCtx: OffscreenCanvasRenderingContext2D | null = null

/**
 * @description 渲染请求 → pdf.js RenderTask（按请求 id 取消）。
 */
export const renderTasks = new Map<number, RenderTask>()
/**
 * @description 已取消的渲染请求：排队中直接丢弃、渲染中取消后 resolve(null)。
 */
export const cancelledRenders = new Set<number>()

/**
 * @description 气泡裁剪用的整页位图缓存（page|width → canvas），LRU 上限 2 张。
 */
export const cropCache = new Map<string, OffscreenCanvas>()
const CROP_CACHE_MAX = 2

/* ---------- 渲染 ---------- */

interface QueueItem {
  job: RenderJob
  resolve: (v: PdfRenderResult | null) => void
  reject: (e: Error) => void
}
const renderQueue: QueueItem[] = []
let renderBusy = false

/**
 * @description 串行消费：共用工作 canvas；每张渲染后让出宏任务，先处理 text/links/cancel。
 */
async function pumpRenders(): Promise<void> {
  if (renderBusy)
    return
  renderBusy = true
  try {
    while (renderQueue.length) {
      const item = renderQueue.shift()!
      if (cancelledRenders.delete(item.job.id)) {
        item.resolve(null)
        continue
      }
      try {
        item.resolve(await renderPage(item.job))
      }
      catch (err) {
        if (cancelledRenders.delete(item.job.id)) {
          item.resolve(null)
        }
        else {
          item.reject(err instanceof Error
            ? err
            : new Error(String(err)))
        }
      }
      await new Promise<void>(r => setTimeout(r, 0))
    }
  }
  finally {
    renderBusy = false
  }
}

/**
 * @description 渲染任务入队：串行队列消费；已取消的请求 resolve(null)。
 */
export function scheduleRender(job: RenderJob): Promise<PdfRenderResult | null> {
  return new Promise<PdfRenderResult | null>((resolve, reject) => {
    renderQueue.push({ job, resolve, reject })
    void pumpRenders()
  })
}

async function renderPage(job: RenderJob): Promise<PdfRenderResult> {
  const pg = await getPage(job.page)
  const vp = pg.getViewport({ scale: job.scale * job.dpr })
  const w = Math.max(1, Math.floor(vp.width))
  const h = Math.max(1, Math.floor(vp.height))
  if (!workCanvas || workCanvas.width !== w || workCanvas.height !== h) {
    workCanvas = new OffscreenCanvas(w, h)
    workCtx = workCanvas.getContext('2d', { alpha: false })
  }
  else if (workCtx) {
    workCtx.setTransform(1, 0, 0, 1, 0, 0)
    workCtx.fillStyle = '#ffffff'
    workCtx.fillRect(0, 0, w, h)
  }
  if (!workCtx)
    throw new Error('无法创建 2D 上下文')
  // OffscreenCanvas 2D 上下文与 DOM 2D 上下文在 pdf.js 渲染路径 API 面兼容，官方参数类型只声明 DOM 形态
  const task = pg.render({ canvasContext: workCtx as unknown as CanvasRenderingContext2D, viewport: vp, background: '#ffffff' })
  renderTasks.set(job.id, task)
  try {
    await task.promise
  }
  finally {
    renderTasks.delete(job.id)
  }
  const bitmap = workCanvas.transferToImageBitmap()
  return { bitmap, cssWidth: vp.width / job.dpr, cssHeight: vp.height / job.dpr }
}

/**
 * @description 目标区域位图（引用气泡）：整页按 width 渲染后裁剪，整页结果按 page|width 缓存。
 */
export async function cropRegion(payload: {
  page: number
  width: number
  top: number
  height: number
}): Promise<Blob> {
  const info = docRef.pageInfos[payload.page - 1]
  if (!info)
    throw new Error('页码超出范围')
  const key = `${payload.page}|${payload.width}`
  let full = cropCache.get(key)
  if (!full) {
    const pg = await getPage(payload.page)
    const vp = pg.getViewport({ scale: payload.width / info.width })
    full = new OffscreenCanvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height)))
    const ctx = full.getContext('2d', { alpha: false })
    if (!ctx)
      throw new Error('无法创建 2D 上下文')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, full.width, full.height)
    await pg.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp, background: '#ffffff' }).promise
    cropCache.set(key, full)
    while (cropCache.size > CROP_CACHE_MAX) {
      const oldest = cropCache.keys().next().value
      if (oldest === undefined)
        break
      cropCache.delete(oldest)
    }
  }
  const h = full.height
  const winH = Math.max(
    1,
    Math.min(h, Math.round(Math.min(1, Math.max(0.02, payload.height)) * h)),
  )
  const top = Math.min(
    Math.max(0, Math.round(Math.max(0, Math.min(1, payload.top)) * h)),
    h - winH,
  )
  const out = new OffscreenCanvas(full.width, winH)
  const octx = out.getContext('2d')
  if (!octx)
    throw new Error('无法创建 2D 上下文')
  octx.drawImage(full, 0, top, full.width, winH, 0, 0, full.width, winH)
  return await out.convertToBlob({ type: 'image/png' })
}
