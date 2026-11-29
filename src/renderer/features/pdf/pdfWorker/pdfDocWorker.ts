import type { PdfDocApi, TextContentLike } from './pdfDocApi'
import type { LinkInfo, OutlineNode, PageInfo, PdfDocInit } from './pdfDocTypes'
// PDF 文档 Worker：pdf.js 文档、取文、大纲、链接、引用定位与页面光栅全部在本线程。
// 主线程只接收 TextContent / 纯数据 / ImageBitmap / Blob，不持有 pdf.js 文档。
// RPC 用 Comlink（expose）；共享状态在 pdfDocCtx，引用域在 pdfDocCitation，渲染队列在 pdfDocRender。
import * as Comlink from 'comlink'
import * as pdfjsLib from 'pdfjs-dist'
import { citation, citationTargetCache, itemCache, resolveDest, rowCache } from './pdfDocCitation'
import {
  docRef,
  getPage,
  linksCache,
  OffscreenCanvasFactory,
  pageCache,
  textCache,
  WorkerFilterFactory,
} from './pdfDocCtx'
import { buildAnchoredPages, clearFlowCache, findRange, locateKeyword, locateQuote } from './pdfDocQuote'
import { cancelledRenders, cropCache, cropRegion, renderTasks, scheduleRender } from './pdfDocRender'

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
  const first = await getPage(1)
  const vp0 = first.getViewport({ scale: 1 })
  docRef.pageInfos = Array.from({ length: docRef.numPages }, () => ({
    width: vp0.width,
    height: vp0.height,
    rotation: vp0.rotation,
    // 官方 d.ts 把 rawDims 标成 Object；运行时字段为 {pageX,pageY,pageWidth,pageHeight}（项目 PageInfo 契约）
    rawDims: { ...vp0.rawDims } as PageInfo['rawDims'],
  }))
  void (async () => {
    try {
      for (let i = 2; i <= docRef.numPages; i++) {
        const page = await getPage(i)
        const vp = page.getViewport({ scale: 1 })
        docRef.pageInfos[i - 1] = {
          width: vp.width,
          height: vp.height,
          rotation: vp.rotation,
          rawDims: { ...vp.rawDims } as PageInfo['rawDims'],
        }
        // 逐页让出宏任务：页面渲染请求优先于尺寸补齐
        await new Promise<void>(r => setTimeout(r, 0))
      }
    }
    catch {
      /* 单页损坏不致命：以已解析到的部分尺寸交付（未解析页保持占位） */
    }
    finally {
      onPagesMeasured?.(docRef.pageInfos)
    }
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
 * @description 全文档每页文本字符数（阅读进度评分的文本量加权；首遍逐页 getTextContent，之后命中缓存）。
 */
async function textStats(): Promise<{ totalPages: number, pageChars: number[] }> {
  const pageChars: number[] = []
  for (let i = 1; i <= docRef.numPages; i++) {
    const tc = await getText(i)
    let n = 0
    for (const it of (tc.items || []) as Array<{ str?: string }>) {
      if (typeof it.str === 'string')
        n += it.str.length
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
    cancelledRenders.add(id)
    const task = renderTasks.get(id)
    if (task) {
      try {
        task.cancel()
      }
      catch {
        /* ignore */
      }
      renderTasks.delete(id)
    }
    return Promise.resolve()
  },
}

Comlink.expose(api, globalThis as unknown as Comlink.Endpoint)
