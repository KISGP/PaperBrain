/**
 * @description 批注定位域：agent 给出的「页码 + 引用原文」在 worker 内文本流上匹配，输出归一化 quads segments。
 * 拼接与规范化规则必须与全文注入侧（features/agent/pdfText.ts）一致，quote 才能与定位基准同源。
 */

import type { FindMatch } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import type { TextItemLike } from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import type { AnnotationSegment } from '@shared/types'
import { splitSentences } from '@renderer/features/pdf/lib/pdfSentenceSplit'
import { alignKeywordSpan, findOccurrences, isDehyphenJoin, separatorBetween } from '@renderer/features/pdf/pdfWorker/pdfAnchorMatch'
import { docRef, getPage } from '@renderer/features/pdf/pdfWorker/pdfDocCtx'
import * as pdfjsLib from 'pdfjs-dist'

/**
 * @description 单个文本项的显示 bbox（viewport scale=1；yTop/yBottom 以基线 ± 字形高近似）。
 */
interface FlowItem { x: number, x2: number, yTop: number, yBottom: number, y: number, h: number }

interface PageFlow {
  /** 规范化文本流（空白折叠为单空格） */
  norm: string
  /** 每个字符归属的 FlowItem 下标 */
  map: number[]
  items: FlowItem[]
  /** 每个 item 在 norm 中首个字符的下标（-1 = 该 item 无字符） */
  start: number[]
  /** 每个 item 拥有的 norm 字符数（子串近似框的横向内插分母） */
  counts: number[]
}

/**
 * @description 把某页 textContent 构建为规范化文本流：按 text item 的几何位置重建词间距与换行——
 *              同行内水平间距 > SPACE_GAP_RATIO×字号 补空格；基线跳变 > 0.5×行高 视作换行（折叠为空格），
 *              避免相邻 item 直接拼接产生 word1word2 / end.Next 粘连。
 * @remarks 空白一律折叠为单空格；换行由几何判定，hasEOL 不单独补换行。
 */
async function buildFlow(pageNum: number): Promise<PageFlow> {
  const page = await getPage(pageNum)
  const tc = await page.getTextContent()
  const vp = page.getViewport({ scale: 1 })
  const items: FlowItem[] = []
  const normChars: string[] = []
  const map: number[] = []
  const pushSep = (idx: number): void => {
    if (normChars.length === 0)
      return
    if (normChars[normChars.length - 1] === ' ')
      return
    normChars.push(' ')
    map.push(idx)
  }
  let prev: FlowItem | null = null
  for (const it of tc.items.filter((it): it is TextItemLike => 'str' in it)) {
    if (typeof it?.str !== 'string' || !it.str)
      continue
    // 官方 Util.transform 返回标 any；矩阵恒为 6 元素
    const m = pdfjsLib.Util.transform(vp.transform, it.transform) as number[]
    const x = m[4]
    const w = it.width
    const h = typeof it.height === 'number' && it.height > 0
      ? it.height
      : 10
    const y = m[5]
    const idx = items.length
    const item: FlowItem = {
      x,
      x2: x + w,
      yTop: y - h * 0.85,
      yBottom: y + h * 0.3,
      y,
      h,
    }
    items.push(item)
    if (prev) {
      const sep = separatorBetween(prev, item)
      if (sep > 0) {
        let last = normChars.length - 1
        while (last >= 0 && normChars[last] === ' ') last--
        const tail = last >= 0
          ? normChars[last]
          : ''
        if (isDehyphenJoin(sep, tail, it.str[0] ?? '')) {
          // 行末连字断词（如 con- / straints）：去掉连字符并按同词接合，不补分隔
          while (normChars.length > 0 && normChars[normChars.length - 1] === ' ') {
            normChars.pop()
            map.pop()
          }
          normChars.pop()
          map.pop()
        }
        else {
          pushSep(idx)
        }
      }
    }
    let prevSpace = normChars.length > 0 && normChars[normChars.length - 1] === ' '
    for (const ch of it.str) {
      if (/\s/.test(ch)) {
        if (prevSpace)
          continue
        normChars.push(' ')
        map.push(idx)
        prevSpace = true
      }
      else {
        normChars.push(ch)
        map.push(idx)
        prevSpace = false
      }
    }
    prev = item
  }
  const norm = normChars.join('')
  const start = Array.from({ length: items.length }, () => -1)
  const counts = Array.from({ length: items.length }, () => 0)
  for (let i = 0; i < map.length; i++) {
    const k = map[i]
    if (start[k] < 0)
      start[k] = i
    counts[k]++
  }
  return { norm, map, items, start, counts }
}

/** 页文本流缓存（构建含 getTextContent 解析，逐页只算一次；换文档由 init 清空） */
const flowCache = new Map<number, Promise<PageFlow>>()

/**
 * @description 取页文本流（带缓存；构建失败自动逐出缓存条目允许重试）。
 */
function flowOf(pageNum: number): Promise<PageFlow> {
  const hit = flowCache.get(pageNum)
  if (hit)
    return hit
  const p = buildFlow(pageNum)
  p.catch(() => {
    flowCache.delete(pageNum)
  })
  flowCache.set(pageNum, p)
  return p
}

/**
 * @description 清空页文本流缓存（换文档时由 init 调用）。
 */
export function clearFlowCache(): void {
  flowCache.clear()
}

/**
 * @description 把「字符区间」换算为命中的 FlowItem 下标集合（去重升序）。
 * @remarks map 是「字符下标 → item 下标」，因此区间端点必须传字符下标；直接拿 map 的值当区间会命中页首无关文本。
 */
function itemIdxsInCharRange(map: number[], from: number, to: number): number[] {
  if (map.length === 0)
    return []
  const lo = Math.max(0, Math.min(from, to))
  const hi = Math.min(map.length - 1, Math.max(from, to))
  const set = new Set<number>()
  for (let i = lo; i <= hi; i++) set.add(map[i])
  return [...set].sort((a, b) => a - b)
}

/**
 * @description 在指定页文本流中定位引用原文，输出归一化 quads（命中 items 逐项一个矩形）。
 * @returns found=false 表示整页匹配不到（调用侧直接报告）。
 */
export async function locateQuote(page: number, quote: string): Promise<{ found: boolean, segments: AnnotationSegment[] }> {
  if (!docRef.doc || page < 1 || page > docRef.numPages)
    return { found: false, segments: [] }
  const flow = await flowOf(page)
  const q = quote.replace(/\s+/g, ' ').trim()
  if (!q)
    return { found: false, segments: [] }
  const start = flow.norm.indexOf(q)
  if (start >= 0) {
    const idxs = itemIdxsInCharRange(flow.map, start, start + q.length - 1)
    return {
      found: true,
      segments: [
        segmentFromItems(page, flow, idxs),
      ],
    }
  }
  // 二次尝试：双方都去空白（模型常见的跨行连字/断词差异）
  const bare: string[] = []
  const bareMap: number[] = []
  for (let i = 0; i < flow.norm.length; i++) {
    if (flow.norm[i] === ' ')
      continue
    bare.push(flow.norm[i])
    bareMap.push(flow.map[i])
  }
  const qBare = q.replace(/\s+/g, '')
  // 过短的去空白匹配极易命中无关片段（页首标题/图注），直接放弃以免错标
  if (qBare.length < 8)
    return { found: false, segments: [] }
  const qi = bare.join('').indexOf(qBare)
  if (qi < 0)
    return { found: false, segments: [] }
  const idxs = itemIdxsInCharRange(bareMap, qi, qi + qBare.length - 1)
  return {
    found: true,
    segments: [
      segmentFromItems(page, flow, idxs),
    ],
  }
}

/**
 * @description 命中 items 下标集合 → 页尺寸归一化 quads。
 */
function segmentFromItems(page: number, flow: PageFlow, itemIdxs: number[]): AnnotationSegment {
  const info = docRef.pageInfos[page - 1]
  const W = info?.width || 1
  const H = info?.height || 1
  const quads = itemIdxs
    .map(idx => flow.items[idx])
    .filter((it): it is FlowItem => !!it)
    .map(it => ({
      x: it.x / W,
      y: Math.max(0, it.yTop) / H,
      w: Math.max(0, it.x2 - it.x) / W,
      h: Math.max(0.002, it.yBottom - it.yTop) / H,
    }))
    .filter(q => q.w > 0.0005)
  return { page, quads, text: undefined }
}

/**
 * @description 把「句子锚点 id + 关键词」解析为该句中关键词的 quads：只在锚点句子字符范围内匹配，
 *              高亮对齐到词边界（拉丁整词向两侧扩展、中文按原样连续段），必要去空白兜底。
 * @returns found=false 时 reason 说明失败原因（锚点非法/越界/keyword 不在句内）。
 */
export async function locateKeyword(
  page: number,
  anchorId: string,
  keyword: string,
): Promise<{ found: boolean, segments: AnnotationSegment[], reason?: string }> {
  const fail = (reason: string): { found: false, segments: AnnotationSegment[], reason: string } => ({
    found: false,
    segments: [],
    reason,
  })
  if (!docRef.doc || page < 1 || page > docRef.numPages)
    return fail('页码越界')
  const id = anchorId.replace(/[〔〕]/g, '').trim()
  const m = /^p(\d+)s(\d+)(?:-p(\d+)s(\d+))?$/.exec(id)
  if (!m)
    return fail(`锚点 id 非法：${anchorId}`)
  const pageA = Number(m[1])
  const sA = Number(m[2])
  const pageB = m[3]
    ? Number(m[3])
    : pageA
  const sB = m[4]
    ? Number(m[4])
    : sA
  if (pageA !== page || pageB !== page)
    return fail('锚点页码与请求不一致')
  if (sB < sA)
    return fail('锚点区间非法')
  const flow = await flowOf(page)
  const sents = splitSentences(flow.norm)
  if (sA < 1 || sB > sents.length)
    return fail(`锚点句子越界（共 ${sents.length} 句）`)
  const rangeFrom = sents[sA - 1].from
  const rangeTo = sents[sB - 1].to
  const kw = keyword.replace(/^〔[^〕]*〕/, '').replace(/\s+/g, ' ').trim()
  if (!kw)
    return fail('keyword 为空')

  const sent = flow.norm.slice(rangeFrom, rangeTo + 1)
  let from = -1
  let to = -1
  const rel = sent.indexOf(kw)
  if (rel >= 0) {
    from = rangeFrom + rel
    to = from + kw.length - 1
  }
  else {
    const rel2 = sent.toLowerCase().indexOf(kw.toLowerCase())
    if (rel2 >= 0) {
      from = rangeFrom + rel2
      to = from + kw.length - 1
    }
    else {
      // 去空白兜底：句内建「去空白」序列与映射再搜
      const bareChars: string[] = []
      const bareMap: number[] = []
      for (let i = rangeFrom; i <= rangeTo; i++) {
        if (/\s/.test(flow.norm[i]))
          continue
        bareChars.push(flow.norm[i])
        bareMap.push(i)
      }
      const kwBare = kw.replace(/\s+/g, '')
      const bi = bareChars.join('').indexOf(kwBare)
      if (bi >= 0) {
        from = bareMap[bi]
        to = bareMap[bi + kwBare.length - 1]
      }
      else {
        // 三级兜底：再去连字符（容忍行末连字断词 con- / straints）
        const dhChars: string[] = []
        const dhMap: number[] = []
        for (let i = rangeFrom; i <= rangeTo; i++) {
          const c = flow.norm[i]
          if (/\s/.test(c) || c === '-' || c === '‐' || c === '–')
            continue
          dhChars.push(c)
          dhMap.push(i)
        }
        const kwDh = kw.replace(/[\s\-‐–]/g, '')
        const di = dhChars.join('').indexOf(kwDh)
        if (di < 0)
          return fail(`keyword 不在该句内：${keyword}`)
        from = dhMap[di]
        to = dhMap[di + kwDh.length - 1]
      }
    }
  }
  // 词边界对齐：拉丁整词向两侧扩展，避免切在词中间
  const span = alignKeywordSpan(flow.norm, from, to, rangeFrom, rangeTo)
  from = span.from
  to = span.to
  const idxs = itemIdxsInCharRange(flow.map, from, to)
  if (!idxs.length)
    return fail('keyword 未定位到文本片段')
  return {
    found: true,
    segments: [
      segmentFromItems(page, flow, idxs),
    ],
  }
}

/**
 * @description 构建全文档「带句子锚点 id 的逐页文本」与锚点表（id→页/句文本/归一化 quads）。
 * @remarks 每页按文本流切句，id 形如 p{页}s{句序}（页内从 1 起）；与 get_page_text 注入同源。
 */
export async function buildAnchoredPages(): Promise<{
  pages: string[]
  anchors: Array<{ id: string, page: number, text: string, quads: AnnotationSegment['quads'] }>
}> {
  const pages: string[] = []
  const anchors: Array<{ id: string, page: number, text: string, quads: AnnotationSegment['quads'] }> = []
  const total = docRef.doc ? docRef.numPages : 0
  for (let page = 1; page <= total; page++) {
    const flow = await flowOf(page)
    const lines: string[] = []
    const segs = splitSentences(flow.norm)
    for (let i = 0; i < segs.length; i++) {
      const { from, to } = segs[i]
      const text = flow.norm.slice(from, to + 1)
      const id = `p${page}s${i + 1}`
      const itemIdxs = itemIdxsInCharRange(flow.map, from, to)
      const seg = segmentFromItems(page, flow, itemIdxs)
      anchors.push({ id, page, text, quads: seg.quads })
      lines.push(`〔${id}〕${text}`)
    }
    pages.push(lines.join('\n'))
  }
  return { pages, anchors }
}

/**
 * @description 命中字符区间 → 页尺寸归一化近似 quads：命中字符按 item 分组，item 内横向按字符占比线性内插，
 *              纵向取整 item 行带（行级 y 精确、行内 x 近似）；渲染页的精确框由渲染侧 DOM 精确化覆盖。
 */
function quadsForCharSpan(page: number, flow: PageFlow, from: number, to: number): FindMatch['quads'] {
  const info = docRef.pageInfos[page - 1]
  const W = info?.width || 1
  const H = info?.height || 1
  const spans = new Map<number, { f1: number, f2: number }>()
  for (let i = from; i <= to; i++) {
    const k = flow.map[i]
    const s = flow.start[k]
    if (s < 0 || flow.counts[k] === 0)
      continue
    const f1 = (i - s) / flow.counts[k]
    const f2 = (i - s + 1) / flow.counts[k]
    const cur = spans.get(k)
    if (cur) {
      cur.f1 = Math.min(cur.f1, f1)
      cur.f2 = Math.max(cur.f2, f2)
    }
    else {
      spans.set(k, { f1, f2 })
    }
  }
  const quads: FindMatch['quads'] = []
  for (const k of [
    ...spans.keys(),
  ].sort((a, b) => a - b)) {
    const it = flow.items[k]
    if (!it)
      continue
    const sp = spans.get(k)!
    const x1 = it.x + (it.x2 - it.x) * sp.f1
    const x2 = it.x + (it.x2 - it.x) * sp.f2
    const w = (x2 - x1) / W
    if (w <= 0.0005)
      continue
    quads.push({
      x: x1 / W,
      y: Math.max(0, it.yTop) / H,
      w,
      h: Math.max(0.002, it.yBottom - it.yTop) / H,
    })
  }
  return quads
}

/**
 * @description 页区间内查找全部命中（查找浮条的数据源）：与批注定位同源的规范化匹配，
 *              空白折叠对齐、行末连字断词已接合（跨行断词可直接命中）；大小写可关。
 * @returns 按页序、页内按文本流顺序的命中列表；quads 为近似框（渲染页由 DOM 精确化替换）。
 * @remarks 单次调用限制在小区间（渲染侧分块驱动），长任务会挤占 worker 的页面渲染调度。
 */
export async function findRange(
  fromPage: number,
  toPage: number,
  query: string,
  caseSensitive: boolean,
): Promise<FindMatch[]> {
  if (!docRef.doc)
    return []
  const q = query.replace(/\s+/g, ' ').trim()
  if (!q)
    return []
  const lo = Math.max(1, fromPage)
  const hi = Math.min(docRef.numPages, toPage)
  const out: FindMatch[] = []
  for (let page = lo; page <= hi; page++) {
    const flow = await flowOf(page)
    for (const sp of findOccurrences(flow.norm, q, caseSensitive)) {
      out.push({
        page,
        quads: quadsForCharSpan(page, flow, sp.from, sp.to),
      })
    }
  }
  return out
}
