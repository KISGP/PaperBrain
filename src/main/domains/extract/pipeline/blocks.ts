/**
 * @description 检测段块组装纯函数：视觉行聚类、字符-行分配、块文本组装（公式占位）、同类去重。
 * 无 IO 无 electron 依赖——worker（translateDetect 任务）消费；几何契约见 @shared/types。
 */

import type { LayoutBox } from '@shared/lib/layoutModel'
import type { TranslateBlockData, TranslateCharData, TranslateLineData, TranslateRunRect, TranslateSpan } from '@shared/types'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'

// 目标类（= V3 原始类别 id，键用 LAYOUT_CLS 常量）
const TARGET_CLASSES: Record<number, string> = {
  [LAYOUT_CLS.paragraphTitle]: 'paragraph_title',
  [LAYOUT_CLS.text]: 'text',
  [LAYOUT_CLS.abstract]: 'abstract',
  [LAYOUT_CLS.content]: 'content',
  [LAYOUT_CLS.docTitle]: 'doc_title',
  [LAYOUT_CLS.verticalText]: 'vertical_text',
}

const DETECT_SCORE_MIN = 0.25 // 块采纳门槛（与标注预览一致）

/**
 * @description 公式段延续集：公式字符之外，括号/等号/数字/小数点/连字符/逗号在段中视为延续。
 */
const FORMULA_CONT_SET = new Set([
  ',',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '=',
  '.',
  '-',
  '\u2212',
])

/**
 * @description 行拼接：连字符行尾断词去连字符（并清尾部空格）直连，其余空格拼接。
 */
function joinLines(a: string, b: string): string {
  if (!a)
    return b
  if (/[-\u2010\u2011]\s*$/.test(a))
    return a.replace(/[-\u2010\u2011]\s*$/, '') + b
  return `${a} ${b}`
}

/**
 * @description 运行段 → 视觉行分组（逐栏贪心）：y 中心距 ≤ max(3, 0.55×行高中位) 且 x 重叠或。
 *   间隙 ≤8pt 才归同线——双栏文档同一高度的左右栏行不并线；线内 x 间隙 >12pt 再拆开
 *   （跨栏桥接运行段会把左右栏串成一条线）；上下标运行段经 x 重叠挂到基线行。
 * @param rects pdfium 运行段矩形（y 向下页面坐标）。
 * @returns 视觉行列表（按 y 升序）。
 */
export function clusterVisualLines(rects: TranslateRunRect[]): TranslateLineData[] {
  if (!rects.length)
    return []
  const hs = rects.map(r => r.yBot - r.yTop).sort((a, b) => a - b)
  const medH = hs[Math.floor(hs.length / 2)] || 8
  const tol = Math.max(3, medH * 0.55)
  const sorted = rects
    .slice()
    .sort((a, b) => (a.yTop + a.yBot) / 2 - (b.yTop + b.yBot) / 2 || a.x0 - b.x0)
  type Group = TranslateLineData & { cy: number, runs: TranslateRunRect[] }
  const groups: Group[] = []
  for (const r of sorted) {
    const cy = (r.yTop + r.yBot) / 2
    let best: Group | null = null
    for (const g of groups) {
      if (Math.abs(cy - g.cy) > tol)
        continue
      const gap = Math.max(g.x0 - r.x1, r.x0 - g.x1)
      if (gap > 8)
        continue
      if (!best || Math.abs(cy - g.cy) < Math.abs(cy - best.cy))
        best = g
    }
    if (best) {
      best.x0 = Math.min(best.x0, r.x0)
      best.x1 = Math.max(best.x1, r.x1)
      best.yTop = Math.min(best.yTop, r.yTop)
      best.yBot = Math.max(best.yBot, r.yBot)
      best.cy = (best.yTop + best.yBot) / 2
      best.runs.push(r)
    }
    else {
      groups.push({
        x0: r.x0,
        x1: r.x1,
        yTop: r.yTop,
        yBot: r.yBot,
        cy,
        runs: [r],
      })
    }
  }
  // 线内大间隙拆分：桥接运行段（跨栏表格线/宽公式）会把左右栏串进一条线
  const out: TranslateLineData[] = []
  for (const g of groups) {
    const runs = g.runs.slice().sort((a, b) => a.x0 - b.x0)
    // 首个 run 必须入组：空起会让单 run 组整体被吞、各组首 run 永久丢失
    let grp: TranslateRunRect[] = [runs[0]]
    const flush = () => {
      if (!grp.length)
        return
      const yTop = Math.min(...grp.map(r => r.yTop))
      const yBot = Math.max(...grp.map(r => r.yBot))
      out.push({
        x0: Math.min(...grp.map(r => r.x0)),
        x1: Math.max(...grp.map(r => r.x1)),
        yTop,
        yBot,
      })
      grp = []
    }
    for (let i = 1; i < runs.length; i++) {
      if (runs[i].x0 - runs[i - 1].x1 > 12)
        flush()
      grp.push(runs[i])
    }
    flush()
  }
  return out
}

/**
 * @description 全页字符 → 视觉行分配表：x 落在行横向范围内的行中取行中心最近者（无限半径——
 *   显示公式的高字符落到最近文本行，位置近似正确）；每字符仅归一行防跨界重复。
 * @param chars 全页字符数据。
 * @param lines 视觉行列表。
 * @returns 字符 idx → 行下标。
 */
function assignCharsToLines(chars: TranslateCharData[], lines: TranslateLineData[]): Map<number, number> {
  const assignment = new Map<number, number>()
  for (const c of chars) {
    let best: { li: number, d: number } | null = null
    for (let li = 0; li < lines.length; li++) {
      const l = lines[li]
      if (c.cx < l.x0 - 1.5 || c.cx > l.x1 + 1.5)
        continue
      const d = Math.abs(c.cy - (l.yTop + l.yBot) / 2)
      if (!best || d < best.d)
        best = { li, d }
    }
    if (best)
      assignment.set(c.idx, best.li)
  }
  return assignment
}

/**
 * @description 块文本组装：视觉行按分配表取字符（每字符仅一行），按 x 坐标序拼串。
 *  （内容流顺序≠视觉顺序，上标引注错位）；公式连续段替换为 {vN} 占位。
 */
function buildBlockText(
  lines: TranslateLineData[],
  lineIdx: number[],
  chars: TranslateCharData[],
  charLine: Map<number, number>,
): { text: string, spans: TranslateSpan[] } {
  const spans: TranslateSpan[] = []
  const parts: string[] = []
  for (let li = 0; li < lines.length; li++) {
    const pageLineIdx = lineIdx[li]
    const hit = chars
      .filter(c => charLine.get(c.idx) === pageLineIdx)
      .sort((a, b) => a.cx - b.cx || a.cy - b.cy)
    let line = ''
    let spanBuf: string | null = null
    const flushSpan = () => {
      if (spanBuf && spanBuf.trim()) {
        const id = spans.length + 1
        spans.push({ id, chars: spanBuf })
        line += `{v${id}}`
      }
      else if (spanBuf) {
        line += spanBuf
      }
      spanBuf = null
    }
    for (let k = 0; k < hit.length; k++) {
      const c = hit[k]
      if (c.formula) {
        spanBuf = (spanBuf ?? '') + (c.u || '')
        continue
      }
      if (spanBuf && (FORMULA_CONT_SET.has(c.u) || c.u === ' ')) {
        // 向后看：跳过空格后仍有公式字符或延续字符才续段，避免把普通标点吞进段
        let j = k + 1
        while (j < hit.length && hit[j].u === ' ') j++
        const nxt = hit[j]
        if (nxt && (nxt.formula || FORMULA_CONT_SET.has(nxt.u))) {
          spanBuf += c.u
          continue
        }
      }
      flushSpan()
      if (!c.u)
        continue
      line += c.u
    }
    flushSpan()
    line = line.replace(/\s+/g, ' ').trim()
    if (!line)
      continue
    parts.push(line)
  }
  let text = ''
  for (const p of parts) text = joinLines(text, p)
  return { text, spans }
}

/**
 * @description 块主字号：各行命中字符字号取中位数；无命中行回退行高 ×1.3；全空回退 null。
 */
function blockFontSize(
  chars: TranslateCharData[],
  charLine: Map<number, number>,
  lineIdxList: number[],
  lines: TranslateLineData[],
): number | null {
  const sizes: number[] = []
  for (let i = 0; i < lineIdxList.length; i++) {
    const hit = chars
      .filter(c => charLine.get(c.idx) === lineIdxList[i] && c.size > 0)
      .map(c => c.size)
    if (hit.length) {
      hit.sort((a, b) => a - b)
      sizes.push(hit[Math.floor(hit.length / 2)])
    }
    else {
      const l = lines[i]
      sizes.push((l.yBot - l.yTop) * 1.3)
    }
  }
  if (!sizes.length)
    return null
  sizes.sort((a, b) => a - b)
  return sizes[Math.floor(sizes.length / 2)]
}

/**
 * @description 两框 IoU（同类块去重用）。
 */
function boxIou(
  a: { x1: number, y1: number, x2: number, y2: number },
  b: { x1: number, y1: number, x2: number, y2: number },
): number {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const inter = ix * iy
  if (inter <= 0)
    return 0
  const ua = (a.x2 - a.x1) * (a.y2 - a.y1)
  const ub = (b.x2 - b.x1) * (b.y2 - b.y1)
  return inter / (ua + ub - inter)
}

/**
 * @description 单页块组装：目标类检测框 → 框内视觉行 → 块文本（公式占位）→ 同类去重。
 *   （IoU ≥ 0.6 保留高分；子块 ≥80% 落在父块内视为嵌套重复删子块留父块——嵌套重复会让
 *   同一行被两个块双重翻译/遮盖）。
 * @param rects 该页运行段矩形。
 * @param chars 该页字符数据。
 * @param pageBoxes 该页统一类别检测框（页面坐标）。
 * @param pageW / @param pageH 页面尺寸（pt）。
 * @returns 目标类块列表（未做跳过规则与并段，编排层处理）。
 */
export function assemblePageBlocks(
  rects: TranslateRunRect[],
  chars: TranslateCharData[],
  pageBoxes: LayoutBox[],
  pageW: number,
  pageH: number,
): TranslateBlockData[] {
  void pageW
  void pageH
  const lines = clusterVisualLines(rects)
  const charLine = assignCharsToLines(chars, lines)
  const blocks: TranslateBlockData[] = []
  for (const det of pageBoxes) {
    const cls = det.cls
    const score = det.score
    const x1 = det.x1
    const y1 = det.y1
    const x2 = det.x2
    const y2 = det.y2
    if (score < DETECT_SCORE_MIN || TARGET_CLASSES[cls] === undefined)
      continue
    const inb = lines
      .map((l, li) => ({ l, li }))
      .filter(({ l }) => {
        const cx = (l.x0 + l.x1) / 2
        const cy = (l.yTop + l.yBot) / 2
        return cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2
      })
    if (!inb.length)
      continue
    const blockLines = inb.map(({ l }) => l)
    const lineIdx = inb.map(({ li }) => li)
    const built = buildBlockText(blockLines, lineIdx, chars, charLine)
    if (!built.text)
      continue
    blocks.push({
      cls,
      clsName: TARGET_CLASSES[cls] ?? `cls${cls}`,
      score,
      x1,
      y1,
      x2,
      y2,
      text: built.text,
      spans: built.spans,
      size: blockFontSize(chars, charLine, lineIdx, blockLines),
      lines: blockLines,
    })
  }
  const deduped: TranslateBlockData[] = []
  for (const b of blocks.sort((x, y) => y.score - x.score)) {
    const dup = deduped.find((k) => {
      if (k.cls !== b.cls)
        return false
      if (boxIou(k, b) >= 0.6)
        return true
      const inter
        = Math.max(0, Math.min(k.x2, b.x2) - Math.max(k.x1, b.x1))
          * Math.max(0, Math.min(k.y2, b.y2) - Math.max(k.y1, b.y1))
      const areaB = (b.x2 - b.x1) * (b.y2 - b.y1)
      return areaB > 0 && inter / areaB >= 0.8
    })
    if (!dup)
      deduped.push(b)
  }
  return deduped
}
