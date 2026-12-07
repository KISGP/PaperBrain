/**
 * @description PDF 文档 Worker 的主线程客户端（Comlink）：按用途 key 取消渲染、生命周期。
 * 页面渲染与缩略图渲染共用 worker，用 key 区分（如 "page:3" / "thumb:3"）。
 */

import { type FindMatch, type PdfDocApi, type RenderOptions, type TextContentLike } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import {
  type CitationResult,
  type LinkInfo,
  type OutlineNode,
  type PageInfo,
  type PdfDocInit,
  type PdfRenderResult,
} from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { type AnnotationSegment } from '@shared/types'
import * as Comlink from 'comlink'

const THUMBNAIL_CACHE_MAX = 80

export class PdfDocClient {
  private worker: Worker
  private api: Comlink.Remote<PdfDocApi>
  private seq = 0
  /** 渲染用途 key → 请求 id（新请求会取消同 key 的旧请求） */
  private renderKeys = new Map<string, number>()
  private thumbnailCache = new Map<number, ImageBitmap>()
  private destroyed = false

  constructor() {
    this.worker = new Worker(new URL('./pdfDocWorker.ts', import.meta.url), { type: 'module' })
    this.api = Comlink.wrap<PdfDocApi>(this.worker)
  }

  /**
   * @description 传入的 ArrayBuffer 会被转移到 worker（主线程不再持有 PDF 字节）。
   * @param bytes PDF 原始字节（调用后转移）。
   * @param onPagesMeasured 后台页尺寸补齐完成后的回调（Comlink.proxy 转发；worker 销毁即失效）。
   * @returns 首屏初始化结果，pages 自第 2 页起为第 1 页尺寸占位值。
   */
  init(bytes: ArrayBuffer, onPagesMeasured?: (pages: PageInfo[]) => void): Promise<PdfDocInit> {
    return this.api.init(
      Comlink.transfer(bytes, [bytes]),
      onPagesMeasured
        ? Comlink.proxy(onPagesMeasured)
        : undefined,
    )
  }

  /**
   * @description 在后台测量完成前按需读取首屏页尺寸。
   */
  measurePages(pages: number[]): Promise<Record<number, PageInfo>> {
    return this.api.measurePages(pages)
  }

  text(page: number): Promise<TextContentLike> {
    return this.api.text(page)
  }

  /** 全文档每页文本字符数（阅读进度评分用；worker 线程遍历，首遍较慢） */
  textStats(): Promise<{ totalPages: number, pageChars: number[] }> {
    return this.api.textStats()
  }

  outline(): Promise<OutlineNode[] | null> {
    return this.api.outline()
  }

  links(page: number): Promise<LinkInfo[]> {
    return this.api.links(page)
  }

  citation(
    page: number,
    rect: { x: number, y: number, w: number, h: number },
    dest?: { page: number, ratioY: number | null } | null,
    num?: string,
  ): Promise<CitationResult> {
    return this.api.citation({ page, rect, dest, num })
  }

  /** 批注定位（agent 批注落库用；worker 线程内匹配，命中缓存） */
  locateQuote(page: number, quote: string): Promise<{ found: boolean, segments: AnnotationSegment[] }> {
    return this.api.locateQuote(page, quote)
  }

  /**
   * @description 全文句子锚点（逐页带 id 文本 + 锚点表；agent 批注按 id 定位）。
   */
  anchorPages(): Promise<{
    pages: string[]
    anchors: Array<{ id: string, page: number, text: string, quads: AnnotationSegment['quads'] }>
  }> {
    return this.api.anchorPages()
  }

  /** 按句子锚点 id + 关键词定位关键词子片段（worker 内词边界对齐，返回高亮 quads） */
  locateKeyword(
    page: number,
    anchorId: string,
    keyword: string,
  ): Promise<{ found: boolean, segments: AnnotationSegment[], reason?: string }> {
    return this.api.locateKeyword(page, anchorId, keyword)
  }

  crop(page: number, width: number, top: number, height: number): Promise<Blob> {
    return this.api.crop({ page, width, top, height })
  }

  /** 页区间内查找全部命中（查找浮条用；worker 逐页缓存文本流，重复查找命中缓存） */
  findRange(
    fromPage: number,
    toPage: number,
    query: string,
    caseSensitive: boolean,
  ): Promise<FindMatch[]> {
    return this.api.findRange(fromPage, toPage, query, caseSensitive)
  }

  /**
   * @description 按用途 key 渲染；同 key 的旧请求会被取消并 resolve(null)。
   */
  render(page: number, scale: number, dpr: number, key: string): Promise<PdfRenderResult | null> {
    return this.requestRender(page, key, { kind: 'page', scale, dpr })
  }

  /**
   * @description 使用文档 Worker 的低优先级队列渲染缩略图。
   */
  renderThumbnail(page: number): Promise<PdfRenderResult | null> {
    return this.requestRender(page, `thumb:${page}`, { kind: 'thumbnail' })
  }

  /**
   * @description 借用缓存位图同步绘制，命中时刷新淘汰顺序。
   */
  getCachedThumbnail(page: number): ImageBitmap | undefined {
    const bitmap = this.thumbnailCache.get(page)
    if (bitmap) {
      this.thumbnailCache.delete(page)
      this.thumbnailCache.set(page, bitmap)
    }
    return bitmap
  }

  /**
   * @description 接收已绘制位图的所有权，在替换、淘汰或文档关闭时释放。
   */
  cacheThumbnail(page: number, bitmap: ImageBitmap): void {
    if (this.destroyed) {
      bitmap.close()
      return
    }
    this.thumbnailCache.get(page)?.close()
    this.thumbnailCache.delete(page)
    this.thumbnailCache.set(page, bitmap)
    if (this.thumbnailCache.size > THUMBNAIL_CACHE_MAX) {
      const oldest = this.thumbnailCache.keys().next().value!
      this.thumbnailCache.get(oldest)?.close()
      this.thumbnailCache.delete(oldest)
    }
  }

  /**
   * @description 同用途仅交付最新结果，取消后到达的位图由客户端释放。
   */
  private async requestRender(page: number, key: string, options: RenderOptions): Promise<PdfRenderResult | null> {
    if (this.destroyed)
      return null
    this.cancel(key)
    const id = ++this.seq
    this.renderKeys.set(key, id)
    try {
      const result = await this.api.render({ id, page, ...options })
      if (this.renderKeys.get(key) === id)
        return result
      result?.bitmap.close()
      return null
    }
    catch (error) {
      if (this.renderKeys.get(key) !== id)
        return null
      throw error
    }
    finally {
      if (this.renderKeys.get(key) === id)
        this.renderKeys.delete(key)
    }
  }

  /**
   * @description 取消某个用途的渲染（worker 内取消 RenderTask，原 Promise 变成 resolve(null)）。
   */
  cancel(key: string): void {
    const id = this.renderKeys.get(key)
    if (id === undefined)
      return
    this.renderKeys.delete(key)
    void this.api.cancel(id).catch(() => {
      /* worker 已销毁 */
    })
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.renderKeys.clear()
    for (const bitmap of this.thumbnailCache.values())
      bitmap.close()
    this.thumbnailCache.clear()
    try {
      void this.api[Comlink.releaseProxy]()
    }
    catch {
      /* ignore */
    }
    this.worker.terminate()
  }
}
