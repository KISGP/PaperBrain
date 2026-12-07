/**
 * @description PDF 文档 Worker 的 RPC 契约（Comlink expose/wrap 两端共用）。
 */

import {
  type CitationResult,
  type LinkInfo,
  type OutlineNode,
  type PageInfo,
  type PdfDocInit,
  type PdfRenderResult,
} from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { type AnnotationSegment } from '@shared/types'

export interface TextContentLike {
  items: unknown[]
  styles: Record<string, unknown>
}

/**
 * @description 正文使用视口比例，缩略图由 Worker 根据页面尺寸计算比例。
 */
export type RenderOptions
  = | { kind: 'page', scale: number, dpr: number }
    | { kind: 'thumbnail' }

/**
 * @description 文档 Worker 的位图请求，id 用于取消。
 */
export type RenderJob = RenderOptions & { id: number, page: number }

/**
 * @description 单页查找命中：quads 为页尺寸归一化近似框（行带 y 精确、行内 x 按字符占比内插）。
 */
export interface FindMatch { page: number, quads: Array<{ x: number, y: number, w: number, h: number }> }

/**
 * @description Worker 暴露的全部方法；渲染结果用 Comlink.transfer 转移 ImageBitmap。
 */
export interface PdfDocApi {
  /**
   * @description 初始化文档：首屏仅解析第 1 页即返回，其余页尺寸后台补齐后经 onPagesMeasured 推送。
   * @param bytes PDF 原始字节（调用后转移）。
   * @param onPagesMeasured 后台补齐完成后的全量页尺寸回调（主线程侧需 Comlink.proxy 包装）。
   */
  init: (bytes: ArrayBuffer, onPagesMeasured?: (pages: PageInfo[]) => void) => Promise<PdfDocInit>
  /** 优先读取指定页的实际尺寸，保留无法测量页的占位尺寸。 */
  measurePages: (pages: number[]) => Promise<Record<number, PageInfo>>
  text: (page: number) => Promise<TextContentLike>
  /** 全文档每页文本字符数（阅读进度评分的文本量加权；遍历走 text 缓存） */
  textStats: () => Promise<{ totalPages: number, pageChars: number[] }>
  outline: () => Promise<OutlineNode[] | null>
  links: (page: number) => Promise<LinkInfo[]>
  citation: (payload: {
    page: number
    rect: { x: number, y: number, w: number, h: number }
    dest?: { page: number, ratioY: number | null } | null
    num?: string
  }) => Promise<CitationResult>
  /** 批注定位：在页文本流中匹配引用原文，输出归一化 quads segments（agent 批注落库用） */
  locateQuote: (page: number, quote: string) => Promise<{ found: boolean, segments: AnnotationSegment[] }>
  /**
   * @description 全文句子锚点：逐页带 id 文本 + 锚点表（agent 批注按 id 定位用，零字符串匹配）。
   */
  anchorPages: () => Promise<{
    pages: string[]
    anchors: Array<{ id: string, page: number, text: string, quads: AnnotationSegment['quads'] }>
  }>
  /** 按句子锚点 id + 关键词，在该句内定位关键词子片段（词边界对齐），返回高亮 quads */
  locateKeyword: (
    page: number,
    anchorId: string,
    keyword: string,
  ) => Promise<{ found: boolean, segments: AnnotationSegment[], reason?: string }>
  crop: (payload: { page: number, width: number, top: number, height: number }) => Promise<Blob>
  /** 查找浮条：页区间内全部命中（规范化匹配，近似 quads；渲染侧分块驱动避免长任务挤占渲染） */
  findRange: (fromPage: number, toPage: number, query: string, caseSensitive: boolean) => Promise<FindMatch[]>
  /** 返回 null = 该请求已被 cancel（主线程直接忽略） */
  render: (job: RenderJob) => Promise<PdfRenderResult | null>
  cancel: (id: number) => Promise<void>
}
