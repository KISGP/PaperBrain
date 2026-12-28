import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'

export interface ActiveDoc {
  key: string
  kind: 'pdf'
  paperId: string
  fileName: string
  title: string
  /** PDF 文档 Worker 客户端（主线程不持有 pdf.js 文档） */
  client: PdfDocClient | null
  error?: string
}
