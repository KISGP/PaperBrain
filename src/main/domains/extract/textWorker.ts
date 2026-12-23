import { readFileSync } from 'node:fs'
import { fileVersion } from '@main/infra/files/version'
import { extractPdfPages } from '@main/infra/pdfiumText'
import { serveWorker } from '@main/infra/serialWorker'

export interface TextJob { path: string, fromPage: number, toPage: number }

/**
 * @description 单页文本字符上限：超长页截断并附标记，防止工具输出撑爆会话上下文。
 */
const PAGE_CHAR_CAP = 12_000
/**
 * @description 页文本版式清洗：归并行尾空白与多余空行。
 */
function normalizePageText(s: string): string {
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * @description 超长页截断（保留头部并附截断标记，模型可知非完整页）。
 */
function capPage(text: string): string {
  if (text.length <= PAGE_CHAR_CAP)
    return text
  return `${text.slice(0, PAGE_CHAR_CAP)}…〔本页文本超长已截断〕`
}

// 仅保留最近两份文档的已请求页，不持有 PDF 字节或文档句柄。
interface DocText { version: string, totalPages: number, pages: Map<number, string> }
const cache = new Map<string, DocText>()

serveWorker(async ({ path, fromPage, toPage }: TextJob) => {
  const version = fileVersion(path)
  let doc = cache.get(path)
  if (doc?.version !== version)
    doc = undefined
  const from = Math.max(1, Math.floor(fromPage))
  const to = Math.max(from, Math.floor(toPage))
  if (!doc || needsPages(doc, from, to)) {
    const result = await extractPdfPages(readFileSync(path), from, to, doc?.pages)
    doc ??= {
      version,
      totalPages: result.total,
      pages: new Map(),
    }
    for (const { page, text } of result.pages)
      doc.pages.set(page, capPage(normalizePageText(text)))
  }
  cache.delete(path)
  cache.set(path, doc)
  if (cache.size > 2)
    cache.delete(cache.keys().next().value!)
  const pages = []
  for (let page = from; page <= Math.min(to, doc.totalPages); page++) {
    pages.push({
      page,
      text: doc.pages.get(page)!,
    })
  }
  return { totalPages: doc.totalPages, pages }
})

/**
 * @description 全部命中时跳过文件读取和 PDFium 初始化。
 */
function needsPages(doc: DocText, from: number, to: number): boolean {
  for (let page = from; page <= Math.min(to, doc.totalPages); page++) {
    if (!doc.pages.has(page))
      return true
  }
  return false
}
