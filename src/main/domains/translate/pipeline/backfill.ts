/**
 * @description 译文回填（pdf-lib + 即时子集等线）：逐视觉行字带遮盖 + 块内重排（BabelDOC typesetting
 * 参数移植：行距/缩放步长/扩框冲突重试/标点悬挂/开括号行尾禁则/中英混排空隙/首行缩进/
 * 词形字符不可断行）；溢出容忍 0——缩放到地板仍装不下整块保原文。
 */

import type { TranslateBlockData, TranslatePageData } from '@shared/types'
import type { PDFFont, PDFPage } from 'pdf-lib'
import { setImmediate } from 'node:timers/promises'
import fontkit from '@pdf-lib/fontkit'
import { readFileSync } from 'fs-extra'
import { PDFDocument, rgb } from 'pdf-lib'

const FONT_PATH = `${process.env.WINDIR ?? 'C:\\Windows'}\\Fonts\\Deng.ttf`
const SCALE_FLOOR = 0.1 // 排版缩放下限（BabelDOC optimal 同值）
const SIZE_FLOOR = 4 // 原字号换算下限（pt）
const LINE_SKIP = 1.5 // 目标语为中文 → CJK 行距（BabelDOC is_cjk 分支）

const HUNG_SET = new Set([
  ...'.,:;?！',
  '。',
  '．',
  '、',
  '：',
  '；',
  '！',
  '‼',
  '？',
  '⁇',
  '”',
  '’',
  '」',
  '』',
  ')',
  ']',
  '}',
  '）',
  '〕',
  '〉',
  '】',
  '〗',
  '］',
  '｝',
  '》',
  '～',
  '-',
  '–',
  '—',
  '·',
  '・',
  '‧',
  '/',
  '／',
  '⁄',
])
const CANNOT_END_SET = new Set([
  '“',
  '‘',
  '「',
  '『',
  '(',
  '[',
  '{',
  '（',
  '〔',
  '〈',
  '《',
  '〖',
  '〘',
  '〚',
])
const MIXED_BLACKLIST = new Set(['。', '，', '：', '？', '！'])
const LINE_ADVANCE_AFTER = new Set(['。', '！', '？', '；', '：', '，'])
// 词形字符不可断行（BabelDOC LINE_BREAK_PATTERN 拉丁核心段）
// eslint-disable-next-line no-misleading-character-class, regexp/no-obscure-range -- 语言的字母/组合符区间表,组合标记必须连续
const WORD_RE = /[\u00C0-\u024F\u0300-\u036F\u0370-\u03FF\u0400-\u04FF'-·]/

/**
 * @description 判定单字符是否 CJK（含全角标点、假名、汉字扩展与全角形式）。
 */
function isCJKChar(ch: string): boolean {
  if (!ch || ch.length !== 1)
    return false
  if ('（）【】《》〔〕〈〉〖〗「」『』、。：？！，'.includes(ch))
    return true
  const cp = ch.codePointAt(0) ?? 0
  return (
    (cp >= 0x3000 && cp <= 0x303F)
    || (cp >= 0x3040 && cp <= 0x309F)
    || (cp >= 0x30A0 && cp <= 0x30FF)
    || (cp >= 0x3400 && cp <= 0x4DBF)
    || (cp >= 0x4E00 && cp <= 0x9FFF)
    || (cp >= 0xFF01 && cp <= 0xFF60)
    || (cp >= 0xFFE0 && cp <= 0xFFE6)
    || (cp >= 0x2E80 && cp <= 0x2EFF)
  )
}

/**
 * @description 取数值众数（出现次数最多的值）；空输入返回 0。
 */
function mode(values: number[]): number {
  const counts = new Map<number, number>()
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  let best: { v: number, c: number } | null = null
  for (const [v, c] of counts) {
    if (!best || c > best.c)
      best = { v, c }
  }
  return best
    ? best.v
    : values[0] ?? 0
}

interface Box { x1: number, y1: number, x2: number, y2: number }
interface PlacedUnit { u: string, x: number, baseline: number, size: number }

/**
 * @description 逐字符贪心排版：标点悬挂（可越右界）、开括号行尾禁则（不足两字宽先换行）、
 *   词形字符不可断行（词完整性前瞻）、中英混排 0.5 空宽（。，：？！黑名单除外）、
 *   首行缩进 2 空宽；行进距 = max(主字号×skip, 行高众数×skip, 行高最大×1.05)。
 * @returns fit=false 表示有行越出框底（调用方缩放或扩框重试）。
 */
function layoutParagraph(
  font: PDFFont,
  text: string,
  box: Box,
  scale: number,
  size: number,
  indent: boolean,
  measureCache: Map<string, number>,
): { fit: boolean, placed: PlacedUnit[] } {
  const eff = size * scale
  const measure = (ch: string): number => {
    const key = `${ch}@${eff.toFixed(2)}`
    let w = measureCache.get(key)
    if (w === undefined) {
      w = font.widthOfTextAtSize(ch, eff)
      measureCache.set(key, w)
    }
    return w
  }
  const space = measure('你') * 0.5
  const units = Array.from(text)
  let x = box.x1 + (indent
    ? space * 4
    : 0)
  let top = box.y1
  let fit = true
  let lineHeights: number[] = []
  const placed: PlacedUnit[] = []
  let prev: string | null = null // 当行前一个已放置字符（换行即清空，混排空隙仅同行生效）
  for (let i = 0; i < units.length; i++) {
    const u = units[i]
    const isSpace = u === ' '
    if (x === box.x1 && isSpace)
      continue
    if (
      prev
      && isCJKChar(prev) !== isCJKChar(u)
      && !MIXED_BLACKLIST.has(prev)
      && !MIXED_BLACKLIST.has(u)
      && prev !== ' '
      && !isSpace
      && x > box.x1
      && !LINE_ADVANCE_AFTER.has(prev)
    ) {
      x += space * 0.5
    }
    const w = measure(u)
    let before = 0
    if (WORD_RE.test(u)) {
      for (let j = i; j < units.length && WORD_RE.test(units[j]); j++) before += measure(units[j])
    }
    if (
      !HUNG_SET.has(u)
      && (x + w > box.x2 || (before > 0 && x + w + before > box.x2) || (CANNOT_END_SET.has(u) && x + w * 2 > box.x2))
    ) {
      const modeH = lineHeights.length
        ? mode(lineHeights)
        : eff
      const maxH = lineHeights.length
        ? Math.max(...lineHeights)
        : eff
      top += Math.max(eff * LINE_SKIP, modeH * LINE_SKIP, maxH * 1.05)
      if (top + eff > box.y2)
        fit = false
      lineHeights = []
      if (isSpace)
        continue
      x = box.x1
    }
    placed.push({
      u,
      x,
      baseline: top + eff * 0.9,
      size: eff,
    })
    x += w
    prev = u
    if (!isSpace)
      lineHeights.push(eff)
  }
  return { fit, placed }
}

/**
 * @description 单块回填：optimal 缩放循环（步长 >0.6 时 -0.05 否则 -0.1）+ 装不下先扩框。
 *   （向下 +2pt 避邻块 / 向右 -5pt，各一次）重试；到地板仍装不下返回 skipped。
 *   遮盖 = 逐视觉行字带（行 x±2、y±2）——块内未被归属的显示公式带露出原像素。
 * @returns skipped = 保原文原因；null = 无几何可排。
 */
function fillBlock(
  page: PDFPage,
  pageH: number,
  pageW: number,
  block: TranslateBlockData,
  font: PDFFont,
  siblings: Box[],
  measureCache: Map<string, number>,
): { size: number, shrunk: boolean } | { skipped: string } | null {
  const blockH = block.y2 - block.y1
  const origSize = Math.min(Math.max(block.size ?? 9, SIZE_FLOOR), 40)
  if (block.x2 - block.x1 < 8 || blockH < 6)
    return null
  if (block.text.length <= 3 && blockH < origSize)
    return { skipped: '碎块' }
  const box: Box = {
    x1: block.x1,
    y1: block.y1,
    x2: block.x2,
    y2: block.y2,
  }
  const indent
    = block.lines.length > 1 && block.lines[0].x0 - Math.min(...block.lines.slice(1).map(l => l.x0)) > 1
  const expandDown = (): boolean => {
    let limit = pageH - 15
    for (const s of siblings) {
      if (s.x1 < box.x2 && s.x2 > box.x1 && s.y1 >= box.y2)
        limit = Math.min(limit, s.y1)
    }
    const y2 = limit - 2
    if (y2 > box.y2) {
      box.y2 = y2
      return true
    }
    return false
  }
  const expandRight = (): boolean => {
    let limit = pageW - 15
    for (const s of siblings) {
      if (s.y1 < box.y2 && s.y2 > box.y1 && s.x1 >= box.x2)
        limit = Math.min(limit, s.x1)
    }
    const x2 = limit - 5
    if (x2 > box.x2) {
      box.x2 = x2
      return true
    }
    return false
  }
  let scale = 1
  let expandedDown = false
  let expandedRight = false
  let placed: PlacedUnit[] | null = null
  while (scale >= SCALE_FLOOR) {
    const r = layoutParagraph(font, block.zh ?? '', box, scale, origSize, indent, measureCache)
    if (r.fit) {
      placed = r.placed
      break
    }
    scale -= scale > 0.6
      ? 0.05
      : 0.1
    if (scale < 0.7) {
      if (!expandedDown) {
        expandedDown = true
        if (expandDown())
          continue
      }
      else if (!expandedRight) {
        expandedRight = true
        if (expandRight())
          continue
      }
    }
  }
  if (!placed)
    return { skipped: '装不下' }
  // 遮盖 = 逐视觉行字带（±2pt）：块内未被归属的显示公式字符带不被遮盖、原像素保留
  for (const l of block.lines) {
    page.drawRectangle({
      x: l.x0 - 2,
      y: pageH - l.yBot - 2,
      width: l.x1 - l.x0 + 4,
      height: l.yBot - l.yTop + 4,
      color: rgb(1, 1, 1),
    })
  }
  for (const u of placed) {
    page.drawText(u.u, {
      x: u.x,
      y: pageH - u.baseline,
      size: u.size,
      font,
      color: rgb(0, 0, 0),
    })
  }
  return { size: origSize * scale, shrunk: scale < 1 - 0.01 }
}

/**
 * @description 整册译文 PDF 装配：原 PDF 载入 → 等线即时子集（仅本次实际用到的字符，
 *   subset-font/harfbuzzjs 纯 JS）→ 逐块遮盖回填 → 序列化字节。
 * @param srcBytes 原 PDF 字节。
 * @param pages 检测块数据（block.zh 已含还原后的译文）。
 * @param usedChars 回填实际绘制的全部字符（子集依据，缺字符会渲染为 .notdef）。
 * @param signal 中止译文回填的信号。
 * @returns 译文 PDF 字节。
 * @remarks 没有可回填字符时直接返回原 PDF 字节。
 */
export async function buildTranslatedPdf(
  srcBytes: Uint8Array,
  pages: TranslatePageData[],
  usedChars: Set<string>,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted()
  if (usedChars.size === 0)
    return srcBytes
  const { default: subsetFont } = await import('subset-font')
  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true })
  doc.registerFontkit(fontkit)
  const outPages = doc.getPages()
  signal.throwIfAborted()
  let font: PDFFont
  try {
    const fontBytes = readFileSync(FONT_PATH)
    const text = [...usedChars].join('')
    const subsetBuf = await subsetFont(fontBytes, text, { targetFormat: 'truetype' })
    font = await doc.embedFont(subsetBuf, { subset: false })
  }
  catch (err) {
    throw new Error(`字体子集化失败: ${String(err instanceof Error
      ? err.message
      : err)}`)
  }
  const measureCache = new Map<string, number>()
  for (let pi = 0; pi < pages.length; pi++) {
    // 页间让出主进程以接收取消请求。
    await setImmediate(undefined, { signal })
    const pg = pages[pi]
    const siblings: Box[] = pg.blocks.map(b => ({
      x1: b.x1,
      y1: b.y1,
      x2: b.x2,
      y2: b.y2,
    }))
    for (const b of pg.blocks) {
      if (b.skip || b.merged || !b.zh)
        continue
      fillBlock(outPages[pi], pg.pageH, pg.pageW, b, font, siblings, measureCache)
    }
  }
  return doc.save()
}
