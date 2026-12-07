/**
 * @description PDF 文档 Worker 与主线程共享的纯数据类型（structured clone 安全）。
 * 主线程不再持有 pdf.js 文档：页尺寸/文本/大纲/链接/引用/位图全部经此契约传输。
 */

import { type PdfOutlineNode } from '@shared/types'

export interface PageInfo {
  /** scale=1 viewport 宽高（CSS px） */
  width: number
  height: number
  rotation: number
  /** pdf.js PageViewport.rawDims：文本层定位所需（scale=1 原始页框） */
  rawDims: { pageX: number, pageY: number, pageWidth: number, pageHeight: number }
}

/**
 * @description 文档初始化结果：pages 为每页 scale=1 尺寸。
 * @remarks 首屏只解析第 1 页，第 2 页起为第 1 页尺寸的占位值；真实尺寸由 init 的
 * onPagesMeasured 回调整体替换。
 */
export interface PdfDocInit { numPages: number, pages: PageInfo[] }

/**
 * @description PDF 链接注释：url=外部链接；dest=内部跳转目标（worker 内已解析）。
 */
export interface LinkInfo {
  rect: { x: number, y: number, w: number, h: number }
  url?: string
  dest?: { page: number, ratioY: number | null } | null
}

/**
 * @description PDF 阅读大纲节点。
 */
export type OutlineNode = PdfOutlineNode

export interface CitationResult {
  num: string | null
  target: { page: number, ratioY: number } | null
}

/**
 * @description 渲染结果：位图 + 对应 CSS 尺寸（未乘 dpr）。
 */
export interface PdfRenderResult {
  bitmap: ImageBitmap
  cssWidth: number
  cssHeight: number
}
