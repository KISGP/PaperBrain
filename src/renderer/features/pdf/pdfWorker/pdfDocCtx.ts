/**
 * @description PDF 文档 Worker 共享层：嵌套解析 worker、文档级单例状态（docRef）、页面/文本/链接缓存、
 * OffscreenCanvas 适配工厂与 getPage。
 */

import { type TextContentLike } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import { type LinkInfo, type OutlineNode, type PageInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist'
import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

export type PdfDoc = PDFDocumentProxy
export type PdfPage = PDFPageProxy

/**
 * @description 文本项窄化形态：getTextContent 的 items 是 (TextItem | TextMarkedContent) 联合，
 *   按 'str' in it 收窄到文本项（官方 TextItem 未从包根导出，结构对齐其必填字段）。
 */
export interface TextItemLike {
  str: string
  dir: string
  transform: number[]
  width: number
  height: number
  fontName: string
  hasEOL: boolean
}

// 在 Worker 里自己创建嵌套的 pdf.js 解析 worker，并把 port 交给 getDocument：
// pdf.js 默认路径会读 window.location，在 Worker 里会退化成 fake worker，
// 而 pdf.worker.mjs 在 Worker 里被 import 时会自初始化（向页面发 ready 消息）。
const pdfParserWorker = new Worker(workerUrl, { type: 'module' })
pdfjsLib.GlobalWorkerOptions.workerPort = pdfParserWorker

/** 文档级单例状态与解析后大纲缓存（worker 生命周期 = 单文档语义） */
export const docRef: {
  doc: PdfDoc | null
  numPages: number
  pageInfos: PageInfo[]
  outlineCache: OutlineNode[] | null | undefined
} = {
  doc: null,
  numPages: 0,
  pageInfos: [],
  outlineCache: undefined,
}

/**
 * @description 按最近访问顺序保留有限页，避免全文扫描长期持有解析结果。
 */
export class PdfPageCache<T, K = number> extends Map<K, T> {
  override get(page: K): T | undefined {
    const value = super.get(page)
    if (value !== undefined)
      this.set(page, value)
    return value
  }

  override set(page: K, value: T): this {
    this.delete(page)
    super.set(page, value)
    if (this.size > 24)
      this.delete(this.keys().next().value!)
    return this
  }
}

export const pageCache = new PdfPageCache<PdfPage>()
export const textCache = new PdfPageCache<TextContentLike>()
export const linksCache = new PdfPageCache<LinkInfo[]>()

/**
 * @description pdf.js 内部临时 canvas（透明组/图案）工厂：Worker 里只能用 OffscreenCanvas。
 */
export class OffscreenCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context)
      throw new Error('无法创建 2D 上下文')
    return { canvas, context }
  }

  reset(entry: { canvas: OffscreenCanvas }, width: number, height: number): void {
    entry.canvas.width = width
    entry.canvas.height = height
  }

  destroy(entry: { canvas: OffscreenCanvas | null }): void {
    if (!entry.canvas)
      return
    entry.canvas.width = 0
    entry.canvas.height = 0
    entry.canvas = null
  }
}

/**
 * @description DOM 滤镜（SVG filter 字符串）在 Worker 不可用：返回 none（与 pdf.js Node 渲染一致）。
 */
export class WorkerFilterFactory {
  addFilter(): string {
    return 'none'
  }

  addHCMFilter(): string {
    return 'none'
  }

  addAlphaFilter(): string {
    return 'none'
  }

  addLuminosityFilter(): string {
    return 'none'
  }

  addHighlightHCMFilter(): string {
    return 'none'
  }

  destroy(): void {
    /* noop */
  }
}

/* ---------- 文档 / 页面 ---------- */

/**
 * @description 取页对象（带页缓存）；文档未初始化时抛错。
 */
export async function getPage(n: number): Promise<PdfPage> {
  const hit = pageCache.get(n)
  if (hit)
    return hit
  if (!docRef.doc)
    throw new Error('文档未初始化')
  const page = await docRef.doc.getPage(n)
  pageCache.set(n, page)
  return page
}
