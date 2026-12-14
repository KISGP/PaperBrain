/**
 * @description PDF 文档 Worker：pdf.js 文档、取文、大纲、链接、引用定位与页面光栅全部在本线程。
 * 主线程只接收 TextContent / 纯数据 / ImageBitmap / Blob，不持有 pdf.js 文档。
 * RPC 用 Comlink（expose）；共享状态在 pdfDocCtx，引用域在 pdfDocCitation，渲染队列在 pdfDocRender。
 */

import { type PdfDocApi, type TextContentLike } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import { citation, citationTargetCache, itemCache, resolveDest, rowCache } from '@renderer/features/pdf/pdfWorker/pdfDocCitation'
import {
  docRef,
  getPage,
  linksCache,
  OffscreenCanvasFactory,
  pageCache,
  textCache,
  WorkerFilterFactory,
} from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import { buildAnchoredPages, clearFlowCache, findRange, locateKeyword, locateQuote } from '@renderer/features/pdf/pdfWorker/pdfDocQuote'
import { cancelRender, cropCache, cropRegion, scheduleRender } from '@renderer/features/pdf/pdfWorker/pdfDocRender'
import { type LinkInfo, type OutlineNode, type PageInfo, type PdfDocInit } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import * as Comlink from 'comlink'
import * as pdfjsLib from 'pdfjs-dist'

const measuredPages = new Map<number, Promise<PageInfo>>()

/**
 * @description 共享首屏与后台测量请求，并写入页尺寸缓存。
 */
function measurePage(page: number): Promise<PageInfo> {
  const pending = measuredPages.get(page)
  if (pending)
    return pending
  const measurement = getPage(page).then((pdfPage) => {
    const viewport = pdfPage.getViewport({ scale: 1 })
    const info: PageInfo = {
      width: viewport.width,
      height: viewport.height,
      rotation: viewport.rotation,
      rawDims: { ...viewport.rawDims } as PageInfo['rawDims'],
    }
    docRef.pageInfos[page - 1] = info
    return info
  })
  // 失败页移出共享表：后续请求重建测量，不永久命中被拒 Promise（占位尺寸只作降级）
  measurement.catch(() => measuredPages.delete(page))
  measuredPages.set(page, measurement)
  return measurement
}

/**
 * @description 并行补齐首屏各页的尺寸，单页失败时保留对应的占位尺寸。
 */
async function measurePages(pages: number[]): Promise<Record<number, PageInfo>> {
  const result: Record<number, PageInfo> = {}
  await Promise.all(pages.map(async (page) => {
    try {
      result[page] = await measurePage(page)
    }
    catch (error) {
      console.warn('读取 PDF 页尺寸失败', page, error)
    }
  }))
  return result
}

/**
 * @description 初始化文档：首屏只解析第 1 页即返回，其余页尺寸后台补齐后回调。
 * @param bytes PDF 原始字节。
 * @param onPagesMeasured 后台补齐完成后的全量页尺寸回调（Comlink 结构化克隆传输）。
 */
async function init(
  bytes: ArrayBuffer,
  onPagesMeasured?: (pages: PageInfo[]) => void,
): Promise<PdfDocInit> {
  // Worker 全局 self 自带 FontFaceSet（Baseline 2022-09）：经 ownerDocument 绑定后，pdf.js 的 FontLoader
  // 用 self.fonts 注册嵌入字体并走原生 FontFace + fillText，字形由浏览器字体引擎光栅化（带 hinting）；
  // 单字体加载失败走 pdf.js 逐字体回退路径渲染。cast 同 CanvasFactory：getDocument 参数类型按 DOM 环境声明。
  docRef.doc = await pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    ownerDocument: globalThis as never,
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: WorkerFilterFactory,
  }).promise
  docRef.numPages = docRef.doc.numPages
  pageCache.clear()
  textCache.clear()
  linksCache.clear()
  itemCache.clear()
  rowCache.clear()
  citationTargetCache.clear()
  cropCache.clear()
  clearFlowCache()
  docRef.outlineCache = undefined
  // 打开等待从全文档解析降到单页：页尺寸先全量占位为第 1 页值（绝大多数文档全篇同尺寸），
  // 其余页真实尺寸后台补齐后一次性回调替换
  measuredPages.clear()
  const first = await measurePage(1)
  docRef.pageInfos = Array.from({ length: docRef.numPages }, () => first)
  void (async () => {
    for (let i = 2; i <= docRef.numPages; i++) {
      await measurePages([i])
      await new Promise<void>(r => setTimeout(r, 0))
    }
    onPagesMeasured?.(docRef.pageInfos)
  })()
  return { numPages: docRef.numPages, pages: docRef.pageInfos }
}

async function getText(n: number): Promise<TextContentLike> {
  const hit = textCache.get(n)
  if (hit)
    return hit
  const page = await getPage(n)
  const tc = await page.getTextContent()
  const out: TextContentLike = { items: tc.items, styles: tc.styles }
  textCache.set(n, out)
  return out
}

/**
 * @description 全文档每页文本字符数（阅读进度评分的文本量加权；未缓存的页流式计数，不保留文字和样式）。
 */
async function textStats(): Promise<{ totalPages: number, pageChars: number[] }> {
  const pageChars: number[] = []
  for (let i = 1; i <= docRef.numPages; i++) {
    const hit = textCache.get(i)
    let n = 0
    if (hit) {
      for (const item of hit.items as Array<{ str?: string }>)
        n += item.str?.length ?? 0
    }
    else {
      const stream = (await getPage(i)).streamTextContent() as ReadableStream<{ items: Array<{ str?: string }> }>
      const reader = stream.getReader()
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done)
            break
          for (const item of value.items) {
            if (typeof item.str === 'string')
              n += item.str.length
          }
        }
      }
      finally {
        reader.releaseLock()
      }
    }
    pageChars.push(n)
  }
  return { totalPages: docRef.numPages, pageChars }
}

/* ---------- 链接 / 大纲 ---------- */

async function getLinks(n: number): Promise<LinkInfo[]> {
  const hit = linksCache.get(n)
  if (hit)
    return hit
  if (!docRef.doc)
    throw new Error('文档未初始化')
  const page = await getPage(n)
  const vp = page.getViewport({ scale: 1 })
  const anns = await page.getAnnotations()
  const out: LinkInfo[] = []
  // 官方 getAnnotations 返回标 any；按本链路消费的 Link 注解字段结构收窄
  const linkAnns = (anns || []) as Array<{ subtype?: string, rect?: number[], url?: string, dest?: unknown }>
  for (const a of linkAnns) {
    if (a?.subtype !== 'Link' || !Array.isArray(a.rect))
      continue
    const r = vp.convertToViewportRectangle(a.rect) as number[]
    const x = Math.min(r[0], r[2]) / vp.width
    const y = Math.min(r[1], r[3]) / vp.height
    const w = Math.abs(r[2] - r[0]) / vp.width
    const h = Math.abs(r[3] - r[1]) / vp.height
    if (!(w > 0.001 && h > 0.001))
      continue
    const url = typeof a.url === 'string' && a.url
      ? a.url
      : undefined
    const dest = !url && a.dest
      ? await resolveDest(docRef.doc, a.dest)
      : null
    out.push({
      url,
      dest,
      rect: { x, y, w, h },
    })
  }
  linksCache.set(n, out)
  return out
}

/**
 * @description 大纲条目结构（getOutline 返回项；官方未导出该类型，按实际字段声明）。
 */
interface OutlineItem {
  dest?: unknown
  title?: unknown
  items?: OutlineItem[]
}

async function getOutline(): Promise<OutlineNode[] | null> {
  if (docRef.outlineCache !== undefined)
    return docRef.outlineCache
  if (!docRef.doc)
    throw new Error('文档未初始化')
  const doc = docRef.doc
  const raw = await doc.getOutline()
  if (!raw || raw.length === 0) {
    docRef.outlineCache = null
    return null
  }
  const walk = async (items: OutlineItem[], depth: number): Promise<OutlineNode[]> => {
    const out: OutlineNode[] = []
    for (const it of items) {
      const pos = it.dest
        ? await resolveDest(doc, it.dest)
        : null
      out.push({
        title: String(it.title || '未命名'),
        page: pos?.page ?? 0,
        ratioY: pos?.ratioY ?? 0,
        children:
          depth < 8 && Array.isArray(it.items) && it.items.length
            ? await walk(it.items, depth + 1)
            : [],
      })
    }
    return out
  }
  docRef.outlineCache = await walk(raw, 0)
  return docRef.outlineCache
}

/* ---------- Comlink API ---------- */

const api: PdfDocApi = {
  init,
  measurePages,
  text: getText,
  textStats,
  outline: getOutline,
  links: getLinks,
  citation,
  locateQuote,
  anchorPages: buildAnchoredPages,
  locateKeyword,
  findRange,
  crop: cropRegion,
  render: async (job) => {
    const r = await scheduleRender(job)
    return r
      ? Comlink.transfer(r, [r.bitmap])
      : null
  },
  cancel: (id) => {
    cancelRender(id)
    return Promise.resolve()
  },
}

Comlink.expose(api, globalThis as unknown as Comlink.Endpoint)
