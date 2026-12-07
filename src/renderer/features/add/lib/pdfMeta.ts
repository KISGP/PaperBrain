/**
 * @description 手动录入的本地 PDF 元数据提取：pdf.js 在主窗渲染层按需加载（动态 import，懒加载不增首包）。
 * 提取优先级：Info 字典（Title/Author）→ 首页文本启发式（最大字号行=标题、下一行=作者）；
 * DOI / arXiv ID 用正则扫首页文本（arXiv ID 要求 arXiv: 上下文，避免误报报告号）。
 * 各字段均可缺失，调用方以「只填空字段」方式预填表单。
 */

import { matchArxivIdInText } from '@shared/arxiv/domain'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/**
 * @description 提取结果（authors 为原始行文本，未拆分人名；表单 authors 输入直接可用）。
 */
export interface PdfMeta {
  title?: string
  authors?: string
  doi?: string
  arxivId?: string
}

/**
 * @description 首页文本行（自页面顶部向下排序；size 为行内最大字号 pt）。
 */
interface TextLine {
  text: string
  size: number
}

interface TextPart {
  str: string
  x: number
  y: number
  w: number
  size: number
}

let workerReady = false

/**
 * @description 按需加载 pdf.js 并确保 worker 已配置（worker 地址经 vite ?url 发射为同源资产）。
 */
async function loadPdfjs(): Promise<typeof import('pdfjs-dist')> {
  const pdfjs = await import('pdfjs-dist')
  if (!workerReady) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    workerReady = true
  }
  return pdfjs
}

/**
 * @description Info 字典字符串清洗：空值、arXiv 时间戳、生成器文件名类垃圾值视为不可用。
 */
function cleanInfo(v: unknown): string {
  const s = typeof v === 'string'
    ? v.trim()
    : ''
  if (!s || /^untitled$/i.test(s) || /arxiv:\s*\d/i.test(s) || /microsoft word/i.test(s))
    return ''
  return s
}

/**
 * @description textContent 片段聚行：同基线（容差 3pt）归入一行，行内按 x 排序、
 * 片段间隙超过字号 1/4 补空格（多数 PDF 逐词甚至逐字出片段，直接拼接会粘字）。
 */
function collectLines(
  items: Array<{ str?: string, transform: number[], width: number, height: number }>,
  pageH: number,
): TextLine[] {
  const parts: TextPart[] = items
    .filter(it => typeof it.str === 'string' && it.str.trim())
    .map(it => ({
      str: it.str as string,
      x: it.transform[4],
      y: pageH - it.transform[5],
      w: it.width,
      size: it.height || 8,
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x)
  const rows: TextPart[][] = []
  for (const p of parts) {
    const row = rows[rows.length - 1]
    if (row && Math.abs(p.y - row[0].y) <= 3)
      row.push(p)
    else rows.push([p])
  }
  return rows
    .map((row) => {
      const sorted = row.slice().sort((a, b) => a.x - b.x)
      let text = ''
      let endX = sorted[0].x
      for (const p of sorted) {
        if (text && p.x - endX > p.size * 0.25)
          text += ' '
        text += p.str
        endX = Math.max(endX, p.x + p.w)
      }
      return {
        text: text.trim(),
        size: Math.max(...row.map(p => p.size)),
      }
    })
    .filter(l => l.text)
}

/**
 * @description 首页启发式标题：≥4 字符的非 arXiv 戳行中取最大字号（并列取最上方）；无候选返回 -1。
 */
function pickTitleIndex(lines: TextLine[]): number {
  let best = -1
  let bestSize = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.text.length < 4 || /arxiv:\s*\d/i.test(l.text))
      continue
    if (l.size > bestSize) {
      best = i
      bestSize = l.size
    }
  }
  return best
}

/**
 * @description 启发式作者行：标题紧邻下一行，字号显著小于标题（排版惯例：作者字号介于标题与正文之间）。
 * 不合条件（ affiliations、Abstract 行、字号异常）返回空串。
 */
function pickAuthors(lines: TextLine[], titleIdx: number, titleSize: number): string {
  const l = lines[titleIdx + 1]
  if (!l)
    return ''
  if (l.size >= titleSize * 0.95 || l.size < titleSize * 0.4)
    return ''
  if (l.text.length > 300 || /^abstract\b/i.test(l.text))
    return ''
  return l.text
}

/**
 * @description 扫首页文本找 DOI：剥尾部标点。
 */
function matchDoi(text: string): string | undefined {
  const m = text.match(/\b10\.\d{4,9}\/[^\s"<>]+/)
  return m
    ? m[0].replace(/[.,;)]+$/, '')
    : undefined
}

/**
 * @description 提取本地 PDF 的元数据（Info 字典优先，首页文本启发式回退）。
 * @param file 用户选择/拖入的 PDF 文件。
 * @returns 各字段均可缺失。
 * @throws 非 PDF 或解析失败时抛错；调用方表单已有内容不受影响。
 */
export async function extractPdfMeta(file: File): Promise<PdfMeta> {
  const pdfjs = await loadPdfjs()
  const data = new Uint8Array(await file.arrayBuffer())
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise
  try {
    const { info } = await doc.getMetadata()
    const infoTitle = cleanInfo((info as { Title?: unknown } | undefined)?.Title)
    const infoAuthor = cleanInfo((info as { Author?: unknown } | undefined)?.Author)
    const page = await doc.getPage(1)
    const pageH = page.getViewport({ scale: 1 }).height
    const tc = await page.getTextContent()
    const lines = collectLines(
      tc.items as unknown as Array<{ str?: string, transform: number[], width: number, height: number }>,
      pageH,
    )
    const pageText = lines.map(l => l.text).join('\n')
    const titleIdx = pickTitleIndex(lines)
    return {
      title: infoTitle || (titleIdx >= 0
        ? lines[titleIdx].text
        : undefined),
      authors: infoAuthor || (titleIdx >= 0
        ? pickAuthors(lines, titleIdx, lines[titleIdx].size)
        : undefined),
      doi: matchDoi(pageText),
      arxivId: matchArxivIdInText(pageText),
    }
  }
  finally {
    await doc.destroy()
  }
}
