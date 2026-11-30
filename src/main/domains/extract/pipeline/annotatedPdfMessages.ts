import type { LayoutBox } from '@shared/lib/layoutModel'

/**
 * @description 标注进程的启动参数与单页检测结果。
 */
export type AnnotatedPdfRequest
  = | { type: 'start', pdfPath: string, stagingPath: string }
    | { type: 'boxes', page: number, boxes: LayoutBox[] }

/**
 * @description 标注进程的单页检测请求与终态。
 */
export type AnnotatedPdfResult
  = | { type: 'detect', page: number }
    | { type: 'done', pageCount: number }
    | { type: 'failed', error: string }
