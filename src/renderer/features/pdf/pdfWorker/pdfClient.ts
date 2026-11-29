import type { AnnotationSegment } from '@shared/types'
import type { FindMatch, PdfDocApi, TextContentLike } from './pdfDocApi'
import type {
  CitationResult,
  LinkInfo,
  OutlineNode,
  PageInfo,
  PdfDocInit,
  PdfRenderResult,
} from './pdfDocTypes'
// PDF 文档 Worker 的主线程客户端（Comlink）：按用途 key 取消渲染、生命周期。
// 页面渲染与缩略图渲染共用 worker，用 key 区分（如 "page:3" / "thumb:3"）。
import * as Comlink from 'comlink'

export class PdfDocClient {
  private worker: Worker
  private api: Comlink.Remote<PdfDocApi>
  private seq = 0
  /** 渲染用途 key → 请求 id（新请求会取消同 key 的旧请求） */
  private renderKeys = new Map<string, number>()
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
    if (this.destroyed)
      return Promise.resolve(null)
    this.cancel(key)
    const id = ++this.seq
    this.renderKeys.set(key, id)
    const p = this.api.render({ id, page, scale, dpr })
    const clear = () => {
      if (this.renderKeys.get(key) === id)
        this.renderKeys.delete(key)
    }
    p.then(clear, clear)
    return p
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
    try {
      void this.api[Comlink.releaseProxy]()
    }
    catch {
      /* ignore */
    }
    this.worker.terminate()
  }
}
