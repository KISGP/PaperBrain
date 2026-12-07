/**
 * @description 页面几何纯函数：选区→quads（行分组/行带钳制/区间并集）、批注 segments 工具、下划线路径、色值转换。
 */

import { type Annotation, type AnnotationSegment } from '@shared/types'

export interface Rect { x: number, y: number, w: number, h: number }

/**
 * @description 批注的 segments 规范形态：segments 是唯一几何。
 */
export function segmentsOf(a: Annotation): AnnotationSegment[] {
  return a.segments ?? []
}

/**
 * @description 逐文本节点收集选区矩形（DOM 顺序）。
 *  一次性对整个大 Range 调 getClientRects 在 pdf.js 绝对定位文本层上会偶发漏掉
 *  部分 span 的矩形（行尾短词高发）；对每个文本节点建子 Range 再取矩形，
 *  每个被选中字符必然贡献矩形，构造上不可能丢。
 */
function collectSelectionRects(range: Range, container: HTMLElement): DOMRect[] {
  const out: DOMRect[] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node))
      continue
    const text = node as Text
    const len = text.data.length
    if (!len)
      continue
    let start = 0
    let end = len
    if (range.startContainer === text)
      start = range.startOffset
    if (range.endContainer === text)
      end = range.endOffset
    // 选区边界恰好压在节点边界之外时子区间为空，跳过
    if (start >= end)
      continue
    const sub = document.createRange()
    sub.setStart(text, start)
    sub.setEnd(text, end)
    for (const rect of sub.getClientRects()) out.push(rect)
  }
  return out
}

/**
 * @description 行内矩形区间并集：按 x 排序，间隙 ≤1.2% 页宽合并为一条（吃掉词间隙与「紧字框+行高框」。
 *  成对矩形；双栏栏沟必然超出该容差被切开），纵向取 min 顶/max 底的真实并集保证条带平齐。
 *  选区、拖边重排共用同一几何规则。
 */
function unionLineRects(raw: Rect[]): Rect[] {
  const quads: Rect[] = []
  for (const q of [...raw].sort((a, b) => a.x - b.x)) {
    const cur = quads[quads.length - 1]
    if (cur && q.x <= cur.x + cur.w + 0.012) {
      const right = Math.max(cur.x + cur.w, q.x + q.w)
      const bottom = Math.max(cur.y + cur.h, q.y + q.h)
      cur.y = Math.min(cur.y, q.y)
      cur.h = bottom - cur.y
      cur.w = right - cur.x
    }
    else {
      quads.push({ ...q })
    }
  }
  return quads
}

function selectionQuadsFromRects(
  inputRects: DOMRect[],
  wrapRect: DOMRect,
): { quads: Rect[], rects: DOMRect[] } {
  const rects = inputRects.filter(x => x.width > 1 && x.height > 1)
  const rawQuads: Rect[] = rects
    .map(rr => ({
      x: (rr.left - wrapRect.left) / wrapRect.width,
      y: (rr.top - wrapRect.top) / wrapRect.height,
      w: rr.width / wrapRect.width,
      h: rr.height / wrapRect.height,
    }))
    .filter(q => q.w > 0.002 && q.h > 0.002)
  // 视觉行分组：矩形按纵向中点排序后顺序游走，与当前行的成员中点均值比距离，
  // 超过 0.35×较大矩形高即开新行。文本层选区矩形高可达 ~1.4×字号（>行距），
  // 上下标碎片的中点落在两行之间——「任意成员匹配 + 0.5×max 容差」会经碎片链式吸附
  // 把相邻行并成一条双行带；顺序游走只与当前行比较，容差压到上下标偏移（≤~0.3 行高）
  // 与行距（≥1 行高）之间的空档，两种盒模型下都不跨行合并。
  const lines: Rect[][] = []
  for (const q of [...rawQuads].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x)) {
    const mid = q.y + q.h / 2
    const line = lines[lines.length - 1]
    if (line) {
      const ref = line.reduce((s, p) => s + p.y + p.h / 2, 0) / line.length
      const hMax = line.reduce((m, p) => Math.max(m, p.h), q.h)
      if (Math.abs(ref - mid) < 0.35 * hMax) {
        line.push(q)
        continue
      }
    }
    lines.push([q])
  }
  // 文本层矩形高度可能大于实际行距；相邻行重叠时按中线分割，使行带互不越界。
  lines.sort((a, b) => Math.min(...a.map(q => q.y)) - Math.min(...b.map(q => q.y)))
  const bands = lines.map(ls => ({
    top: Math.min(...ls.map(q => q.y)),
    bottom: Math.max(...ls.map(q => q.y + q.h)),
  }))
  for (let i = 0; i + 1 < lines.length; i++) {
    const overlap = bands[i].bottom - bands[i + 1].top
    if (overlap <= 0)
      continue
    const boundary = bands[i].bottom - overlap / 2
    for (const q of lines[i]) {
      if (q.y + q.h > boundary)
        q.h = Math.max(0.001, boundary - q.y)
    }
    for (const q of lines[i + 1]) {
      if (q.y < boundary) {
        const d = boundary - q.y
        q.y = boundary
        q.h = Math.max(0.001, q.h - d)
      }
    }
    bands[i].bottom = boundary
    bands[i + 1].top = boundary
  }
  for (const ls of lines) {
    for (let i = ls.length - 1; i >= 0; i--) {
      if (ls[i].h <= 0.002)
        ls.splice(i, 1)
    }
  }
  const quads: Rect[] = []
  for (const line of lines) {
    quads.push(...unionLineRects(line))
  }
  return { quads, rects }
}

/**
 * @description 距给定点最近的字符位置（归一化点 → DOM 位置）：边缘拖动的锚点定位。
 *  after=true 返回该字符之后的位置（终点锚），false 返回之前（起点锚）。
 */
export function charPosNear(
  container: HTMLElement,
  wrapRect: DOMRect,
  pt: { x: number, y: number },
  after: boolean,
): { node: Text, offset: number } | null {
  const px = pt.x * wrapRect.width + wrapRect.left
  const py = pt.y * wrapRect.height + wrapRect.top
  let best: { node: Text, offset: number, d: number } | null = null
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const tn = node as Text
    if (!tn.data.length)
      continue
    const whole = document.createRange()
    whole.selectNodeContents(tn)
    const wr = whole.getBoundingClientRect()
    if (wr.width <= 0 || wr.height <= 0)
      continue
    // 节点粗筛：与锚点纵向带相交（一个行高容差）
    if (wr.bottom < py - wr.height || wr.top > py + wr.height)
      continue
    for (let i = 0; i < tn.data.length; i++) {
      const r = document.createRange()
      r.setStart(tn, i)
      r.setEnd(tn, i + 1)
      const cr = r.getBoundingClientRect()
      if (cr.width <= 0 && cr.height <= 0)
        continue
      const cx = cr.left + cr.width / 2
      const cy = cr.top + cr.height / 2
      const d = (cx - px) * (cx - px) + (cy - py) * (cy - py)
      if (!best || d < best.d) {
        best = {
          node: tn,
          offset: after
            ? i + 1
            : i,
          d,
        }
      }
    }
  }
  return best
    ? { node: best.node, offset: best.offset }
    : null
}

/**
 * @description 从逐文本节点矩形生成归一化 quads：按视觉行分组（y 接近），行内做区间并集。
 *  （间隙 ≤1.2% 页宽视为连续；双栏栏沟必然超出该容差，跨栏选区拆成左右两个 quad
 *  不连成横贯带），每个连续段产出一条 quad。批注创建与边缘拖动使用此路径。
 */
export function buildSelectionQuads(
  range: Range,
  container: HTMLElement,
  wrapRect: DOMRect,
): { quads: Rect[], rects: DOMRect[] } {
  return selectionQuadsFromRects(collectSelectionRects(range, container), wrapRect)
}

/**
 * @description 下划线 quad 底边路径：返回 SVG path d 与线厚（随行高、随缩放同步）。
 *  straight=底边内侧实色横线；squiggly=同位置波浪（半周期/波幅按行高比例）。
 *  py 为线的基线 y（已含底边内收），selected 时加粗。
 */
export function underlinePath(
  q: Rect,
  sw: number,
  sh: number,
  style: string | null | undefined,
  selected: boolean,
): { d: string, th: number } {
  const rowH = q.h * sh
  let th = Math.max(1.2, Math.min(4, rowH * 0.09))
  if (selected)
    th *= 1.7
  const py = (q.y + q.h) * sh - th / 2
  const px = q.x * sw
  const w = q.w * sw
  if (style !== 'squiggly') {
    return { d: `M${px.toFixed(2)} ${py.toFixed(2)} L${(px + w).toFixed(2)} ${py.toFixed(2)}`, th }
  }
  // 波浪：quadratic 段交替上下；控制点 dy=±2amp → 实际波幅 amp
  const amp = Math.max(1.1, Math.min(th * 1.15, rowH * 0.1))
  const half = Math.max(2.2, Math.min(6, rowH * 0.22)) // 半周期
  let d = `M${px.toFixed(2)} ${py.toFixed(2)}`
  let rem = w
  let i = 0
  while (rem >= half * 0.5) {
    const seg = Math.min(half, rem)
    const dy = (i % 2 === 0
      ? -1
      : 1) * 2 * amp
    d += ` q${(seg / 2).toFixed(2)} ${dy.toFixed(2)} ${seg.toFixed(2)} 0`
    rem -= seg
    i++
  }
  return {
    d,
    th: Math.max(1, th * 0.85),
  }
}

/**
 * @description #RGB/#RRGGBB → rgba() 串；空/非法输入回落琥珀色 #f5c542。
 */
export function hexToRgba(hex: string, alpha: number): string {
  let h = (hex || '#f5c542').replace('#', '')
  if (h.length === 3) {
    h = h
      .split('')
      .map(c => c + c)
      .join('')
  }
  const n = Number.parseInt(h, 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r},${g},${b},${alpha})`
}

export interface SelBar { quads: Rect[], text: string, px: number, py: number, by: number }

/**
 * @description PDF 链接 hover 气泡状态：展示预览、处理中状态或可执行操作。
 */
export interface LinkBubble {
  rect: Rect
  kind: 'url' | 'dest' | 'status'
  url?: string
  page?: number
  ratioY?: number
  // 文本模式内容（外链 = [URL]）；位图模式为空数组。
  lines: string[]
  // 位图回退时说明 V3 原文记录缺失或查询失败。
  status?: string
  // 正文数字引用编号。
  num?: string
  // 位图模式（内链，Sioyek 式目标区域预览）：区域光栅 PNG 的 blob URL。
  imgUrl?: string
  // 指示线在位图内的纵向比例（0..1，标记引用条目所在行）。
  markerRatio?: number
}
