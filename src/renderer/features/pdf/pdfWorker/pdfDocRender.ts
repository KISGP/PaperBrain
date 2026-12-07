/**
 * @description 渲染域：串行渲染队列（共用工作 canvas）、按请求 id 取消、整页缓存 LRU 裁剪。
 */

import { type RenderJob } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import { docRef, getPage } from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import { type PdfRenderResult } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { type RenderTask } from 'pdfjs-dist'

/** 渲染工作 canvas（串行复用）；位图被 transferToImageBitmap 取走后 canvas 可继续复用 */
let workCanvas: OffscreenCanvas | null = null
let workCtx: OffscreenCanvasRenderingContext2D | null = null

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

/**
 * @description 串行队列当前任务在取页和光栅化阶段共用的取消状态。
 */
interface ActiveRender {
  id: number
  cancelled: boolean
  task: RenderTask | null
}

const THUMBNAIL_WIDTH = 256
const THUMBNAIL_MAX_EDGE = 512
const renderQueue: QueueItem[] = []
let renderBusy = false
let activeRender: ActiveRender | null = null

/**
 * @description 串行复用工作 canvas，正文优先于排队中的缩略图。
 */
async function pumpRenders(): Promise<void> {
  if (renderBusy)
    return
  renderBusy = true
  try {
    while (renderQueue.length) {
      const pageIndex = renderQueue.findIndex(item => item.job.kind === 'page')
      const [item] = renderQueue.splice(Math.max(0, pageIndex), 1)
      const active: ActiveRender = { id: item.job.id, cancelled: false, task: null }
      activeRender = active
      try {
        item.resolve(await renderPage(item.job, active))
      }
      catch (err) {
        if (active.cancelled) {
          item.resolve(null)
        }
        else {
          item.reject(err instanceof Error
            ? err
            : new Error(String(err)))
        }
      }
      finally {
        activeRender = null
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

/**
 * @description 移除排队任务，或取消当前任务并丢弃其结果。
 */
export function cancelRender(id: number): void {
  if (activeRender?.id === id) {
    activeRender.cancelled = true
    try {
      activeRender.task?.cancel()
    }
    catch (error) {
      console.warn('取消 PDF 渲染任务失败', error)
    }
    return
  }
  const index = renderQueue.findIndex(item => item.job.id === id)
  if (index >= 0) {
    const [item] = renderQueue.splice(index, 1)
    item.resolve(null)
  }
}

async function renderPage(job: RenderJob, active: ActiveRender): Promise<PdfRenderResult | null> {
  const pg = await getPage(job.page)
  if (active.cancelled)
    return null
  const dpr = job.kind === 'page'
    ? job.dpr
    : 1
  let scale: number
  if (job.kind === 'thumbnail') {
    const { width, height } = pg.getViewport({ scale: 1 })
    scale = Math.min(THUMBNAIL_WIDTH / width, THUMBNAIL_MAX_EDGE / Math.max(width, height))
  }
  else {
    scale = job.scale * dpr
  }
  const vp = pg.getViewport({ scale })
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
  active.task = task
  await task.promise
  if (active.cancelled)
    return null
  const bitmap = workCanvas.transferToImageBitmap()
  return { bitmap, cssWidth: vp.width / dpr, cssHeight: vp.height / dpr }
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
