/**
 * @description 检测后编排规则：跳过规则（水印/作者信息）与碎块并段。纯函数，编排层在翻译前调用。
 */

import type { TranslateBlockData } from '@shared/types'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'

const WATERMARK_RE = /open access version|computer vision foundation/i
export const SKIP_WATERMARK = '水印行'
export const SKIP_AUTHOR = '作者信息'

/**
 * @description 碎块：≤3 字符且块高小于一行字号（引注上标/页码类检测碎片，不翻不遮保原文）。
 */
function isSliver(b: TranslateBlockData): boolean {
  return b.text.length <= 3 && b.y2 - b.y1 < (b.size ?? 9)
}

/**
 * @description 标记跳过块：水印行按文本匹配（全文档生效）；作者信息取第 1 页。
 *   doc_title 底到 abstract 顶之间的正文类块（无 abstract 时取 doc_title 下方 90pt 窗口）。
 */
export function applySkipRules(blocks: TranslateBlockData[], pageIndex: number): void {
  for (const b of blocks) {
    if (WATERMARK_RE.test(b.text))
      b.skip = SKIP_WATERMARK
  }
  if (pageIndex !== 0)
    return
  const title = blocks.filter(b => b.cls === LAYOUT_CLS.docTitle && !b.skip).sort((a, b) => b.score - a.score)[0]
  if (!title)
    return
  const abs = blocks.filter(b => b.cls === LAYOUT_CLS.abstract && !b.skip).sort((a, b) => a.y1 - b.y1)[0]
  const hi = abs
    ? abs.y1
    : title.y2 + 90
  for (const b of blocks) {
    if (b.skip)
      continue
    if (b.y1 >= title.y2 - 2 && b.y2 <= hi + 2)
      b.skip = SKIP_AUTHOR
  }
}

/**
 * @description 碎块并段：竖向相邻（间隙 ≤ 2×字号）、同栏（x 重叠 ≥ 较窄方一半）、
 *   合并并集内不含第三块中心点的碎块并入最近正文块（先并段再排版，替代直接跳过）。
 * @returns 并段发生的次数。
 */
export function mergeSlivers(blocks: TranslateBlockData[]): number {
  const usable = () => blocks.filter(b => !b.skip && !b.merged)
  let mergedCount = 0
  for (const s of blocks.filter(isSliver)) {
    if (s.skip || s.merged)
      continue
    const cands = usable()
      .filter(h => h !== s && !isSliver(h))
      .map((h) => {
        const xOverlap = Math.min(s.x2, h.x2) - Math.max(s.x1, h.x1)
        if (xOverlap < Math.min(s.x2 - s.x1, h.x2 - h.x1) * 0.5)
          return null
        const gap = s.y2 <= h.y1
          ? h.y1 - s.y2
          : h.y2 <= s.y1
            ? s.y1 - h.y2
            : -1
        if (gap < 0 || gap > 2 * Math.max(s.size ?? 9, h.size ?? 9))
          return null
        return {
          h,
          gap,
          order: s.y2 <= h.y1
            ? [s, h]
            : [h, s],
        }
      })
      .filter((c): c is { h: TranslateBlockData, gap: number, order: [TranslateBlockData, TranslateBlockData] } => c !== null)
      .filter(({ h }) => {
        const ux1 = Math.min(s.x1, h.x1)
        const ux2 = Math.max(s.x2, h.x2)
        const uy1 = Math.min(s.y1, h.y1)
        const uy2 = Math.max(s.y2, h.y2)
        return !blocks.some((o) => {
          if (o === s || o === h)
            return false
          const cx = (o.x1 + o.x2) / 2
          const cy = (o.y1 + o.y2) / 2
          return cx > ux1 && cx < ux2 && cy > uy1 && cy < uy2
        })
      })
      .sort((a, b) => a.gap - b.gap)
    const best = cands[0]
    if (!best)
      continue
    const h = best.h
    const spanOffset = h.spans.length
    const sText = s.text.replace(/\{\s*v\s*(\d+)\s*\}/g, (m, n: string) => `{v${Number(n) + spanOffset}}`)
    for (const sp of s.spans) h.spans.push({ id: sp.id + spanOffset, chars: sp.chars })
    let text = ''
    for (const part of best.order) {
      text = joinBlockLines(text, part === s
        ? sText
        : h.text)
    }
    h.text = text
    h.x1 = Math.min(h.x1, s.x1)
    h.y1 = Math.min(h.y1, s.y1)
    h.x2 = Math.max(h.x2, s.x2)
    h.y2 = Math.max(h.y2, s.y2)
    h.lines = h.lines.concat(s.lines)
    h.size = Math.max(h.size ?? 9, s.size ?? 9)
    s.merged = true
    mergedCount++
  }
  return mergedCount
}

/**
 * @description 块文本拼接：连字符行尾断词去连字符直连，其余空格拼接。
 */
function joinBlockLines(a: string, b: string): string {
  if (!a)
    return b
  if (/[-\u2010\u2011]\s*$/.test(a))
    return a.replace(/[-\u2010\u2011]\s*$/, '') + b
  return `${a} ${b}`
}
