/**
 * @description 引用定位域：文本项/行缓存、热点编号提取、文末向前匹配、dest 解析。
 */

import { docRef, getPage, type PdfDoc, type PdfPage, PdfPageCache, type TextItemLike } from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import { type CitationResult } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import * as pdfjsLib from 'pdfjs-dist'

/**
 * @description 引用定位缓存（页对象 → 文本项/行；文档级编号 → 目标）。
 */
export const itemCache = new PdfPageCache<Promise<VPItem[]>, PdfPage>()
export const rowCache = new PdfPageCache<Promise<PageRow[]>, PdfPage>()
export const citationTargetCache = new Map<string, { page: number, ratioY: number } | null>()

/* ---------- dest / 引用定位 ---------- */

interface VPItem { x: number, y: number, x2: number, text: string }
interface PageRow { y: number, text: string, x2: number }

/**
 * @description 解析单个 dest：命名 dest 经 getDestination；ref 经 getPageIndex。
 */
export async function resolveDest(
  d: PdfDoc,
  dest: unknown,
): Promise<{ page: number, ratioY: number | null } | null> {
  try {
    // getDestination 官方返回标 any；dest 数组形如 [ref, /XYZ, x, y, zoom]
    let explicit: unknown = dest
    if (typeof dest === 'string')
      explicit = await d.getDestination(dest)
    if (!Array.isArray(explicit) || !explicit[0])
      return null
    const destArr = explicit as unknown[]
    const ref = destArr[0]
    if (typeof ref !== 'object' || ref === null)
      return null
    const pageIndex = await d.getPageIndex(ref as Parameters<PdfDoc['getPageIndex']>[0])
    const page = await d.getPage(pageIndex + 1)
    const vp = page.getViewport({ scale: 1 })
    const kind = destArr[1]
    const kindName
      = kind && typeof kind === 'object'
        ? String((kind as { name?: string }).name || '')
        : ''
    let pdfY: number | null = null
    if (kindName === 'XYZ' && explicit.length >= 4 && typeof explicit[3] === 'number') {
      pdfY = explicit[3]
    }
    else if (
      (kindName === 'FitH' || kindName === 'FitBH')
      && explicit.length >= 3
      && typeof explicit[2] === 'number'
    ) {
      pdfY = explicit[2]
    }
    const ratioY = pdfY == null
      ? null
      : Math.max(0, Math.min(1, 1 - pdfY / vp.height))
    return { page: pageIndex + 1, ratioY }
  }
  catch {
    return null
  }
}

/**
 * @description 某页文本项（viewport 坐标，scale=1；hasEOL 归一个空格）。
 *  只缓存 fulfilled 结果：rejected promise 留在缓存里会把单次瞬态失败毒化成该页永久失效。
 */
function pageItems(page: PdfPage): Promise<VPItem[]> {
  const hit = itemCache.get(page)
  if (hit)
    return hit
  const p = (async () => {
    const tc = await page.getTextContent()
    const vp = page.getViewport({ scale: 1 })
    const out: VPItem[] = []
    for (const it of tc.items.filter((it): it is TextItemLike => 'str' in it)) {
      // 官方 Util.transform 返回标 any；矩阵恒为 6 元素
      const m = pdfjsLib.Util.transform(vp.transform, it.transform) as number[]
      const x = m[4]
      out.push({
        x,
        y: m[5],
        x2: x + it.width,
        text: it.str + (it.hasEOL ? ' ' : ''),
      })
    }
    return out
  })()
  p.catch(() => {
    if (itemCache.get(page) === p)
      itemCache.delete(page)
  })
  itemCache.set(page, p)
  return p
}

/**
 * @description 某页文本按行归组（viewport y 升序；行内保持渲染顺序）。缓存语义同 pageItems：失败即逐出。
 */
function pageRows(page: PdfPage): Promise<PageRow[]> {
  const hit = rowCache.get(page)
  if (hit)
    return hit
  const p = (async () => {
    const tc = await page.getTextContent()
    const vp = page.getViewport({ scale: 1 })
    const pts: { y: number, x: number, x2: number, text: string }[] = []
    for (const it of tc.items.filter((it): it is TextItemLike => 'str' in it)) {
      // 官方 Util.transform 返回标 any；矩阵恒为 6 元素
      const m = pdfjsLib.Util.transform(vp.transform, it.transform) as number[]
      const x = m[4]
      pts.push({
        y: m[5],
        x,
        x2: x + it.width,
        text: it.str + (it.hasEOL ? ' ' : ''),
      })
    }
    pts.sort((a, b) => a.y - b.y)
    const rows: PageRow[] = []
    for (const pt of pts) {
      const last = rows[rows.length - 1]
      if (last && Math.abs(last.y - pt.y) < 2 && pt.x >= last.x2 - 8 && pt.x <= last.x2 + 30) {
        last.text += pt.text
        last.x2 = Math.max(last.x2, pt.x2)
      }
      else {
        rows.push({ y: pt.y, text: pt.text, x2: pt.x2 })
      }
    }
    return rows
  })()
  p.catch(() => {
    if (rowCache.get(page) === p)
      rowCache.delete(page)
  })
  rowCache.set(page, p)
  return p
}

/**
 * @description 热点矩形内引用编号提取：取与矩形相交的文本项（x 升序拼接），匹配数字方括号组。
 */
async function citationNumberAtRect(
  page: PdfPage,
  rect: { x: number, y: number, w: number, h: number },
): Promise<string | null> {
  try {
    const vp = page.getViewport({ scale: 1 })
    const W = vp.width
    const H = vp.height
    const rx0 = rect.x * W - 1
    const rx1 = (rect.x + rect.w) * W + 1
    const ry0 = rect.y * H - 2
    const ry1 = (rect.y + rect.h) * H + 2
    const items = await pageItems(page)
    const hit = items
      .filter(it => it.x < rx1 && it.x2 > rx0 && it.y >= ry0 && it.y <= ry1)
      .sort((a, b) => a.x - b.x)
    const text = hit.map(it => it.text).join('')
    const m = /\[(\d{1,3}[a-z]?)(?:\s*[,;–—-]\s*\d{1,3}[a-z]?)*\]/.exec(text)
    return m ? m[1] : null
  }
  catch {
    return null
  }
}

/**
 * @description 引用编号 → 参考文献条目位置（hintPage 优先，其余从文末向前）。
 */
async function findCitationTarget(
  num: string,
  hintPage: number,
): Promise<{ page: number, ratioY: number } | null> {
  const hit = citationTargetCache.get(num)
  if (hit !== undefined)
    return hit
  try {
    if (!docRef.numPages)
      return null
    const order: number[] = []
    if (hintPage >= 1 && hintPage <= docRef.numPages)
      order.push(hintPage)
    for (let p = docRef.numPages; p >= 1; p--) {
      if (p !== hintPage)
        order.push(p)
    }
    const re = new RegExp(`^\\[${num}\\]`)
    for (const p of order) {
      const page = await getPage(p)
      const vp = page.getViewport({ scale: 1 })
      const rows = await pageRows(page)
      for (const r of rows) {
        if (re.test(r.text.trim())) {
          const res = {
            page: p,
            ratioY: Math.max(0, Math.min(1, r.y / vp.height)),
          }
          citationTargetCache.set(num, res)
          return res
        }
      }
    }
    citationTargetCache.set(num, null)
    return null
  }
  catch {
    return null
  }
}

/**
 * @description 引用定位：热点矩形内提取编号 → 文末向前匹配参考文献条目位置；无编号/无命中回退 dest。
 */
export async function citation(payload: {
  page: number
  rect: { x: number, y: number, w: number, h: number }
  dest?: { page: number, ratioY: number | null } | null
  num?: string
}): Promise<CitationResult> {
  if (!docRef.doc)
    throw new Error('文档未初始化')
  const page = await getPage(payload.page)
  const num = payload.num ?? (await citationNumberAtRect(page, payload.rect))
  let target: { page: number, ratioY: number } | null = null
  if (num)
    target = await findCitationTarget(num, payload.dest?.page ?? 0)
  if (!target && payload.dest && payload.dest.ratioY != null) {
    target = { page: payload.dest.page, ratioY: payload.dest.ratioY }
  }
  return { num, target }
}
