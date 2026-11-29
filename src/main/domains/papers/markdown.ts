import type { LayoutBox } from '@shared/lib/layoutModel'
import type { Core } from '../../infra/core'
import type { FigureDeps } from '../extract'
import { basename, extname, join } from 'node:path'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'
import log from 'electron-log/main'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs-extra'
import { isUnsafePathPart } from '../../infra/core'
import { attachmentPath, resolveFolder } from '../../infra/paths'
import * as attachmentsRepo from '../attachments'
import {
  ensureAttachmentFormulas,
  ensureAttachmentResults,

  installedLayoutFile,
  listFiguresForAttachment,
  listFormulasForAttachment,
  listReferencesForAttachment,
} from '../extract'
import * as papersRepo from './repos/papers'

const exportLog = log.scope('markdown-export')
const TEXT_REGION_CLASSES = new Set<number>([
  LAYOUT_CLS.abstract,
  LAYOUT_CLS.algorithm,
  LAYOUT_CLS.asideText,
  LAYOUT_CLS.docTitle,
  LAYOUT_CLS.footer,
  LAYOUT_CLS.header,
  LAYOUT_CLS.paragraphTitle,
  LAYOUT_CLS.referenceTitle,
  LAYOUT_CLS.referenceContent,
  LAYOUT_CLS.text,
])
const TEXT_REGION_SCORE_MIN = 0.4

type FormulaRow = ReturnType<typeof listFormulasForAttachment>[number]
interface FigureRow {
  page: number
  kind: string
  num: number
  caption: string | null
  file: string
}
interface ReferenceRow { page: number, num: string, raw: string }
interface PaperInfo { title?: string | null, authors?: string | string[] | null }
interface PdfText {
  text: string
  x: number
  yTop: number
  yBottom: number
  width: number
  fontSize: number
  equation?: 'inline'
}
interface PdfLine {
  text: string
  x0: number
  x1: number
  yTop: number
  yBottom: number
  fontSize: number
  equation?: 'inline' | 'display'
  layoutClass?: number
  regionStart?: boolean
}
/**
 * @description V3 文本区域或公式区域及其归属文本行。
 */
interface PdfRegion { box: LayoutBox, lines: PdfLine[], kind: 'text' | 'equation' }
interface MarkdownBlock { kind: 'heading' | 'paragraph' | 'equation', text: string, page: number }

/**
 * @description 把 PDF 文本层、公式、参考文献与既有裁剪图表整理为附件 Markdown。
 * @param core 存储上下文。
 * @param figDeps 图表提取业务依赖。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @returns 新建的 Markdown 附件文件名。
 * @remarks 缺少图表或公式产物时等待现有提取任务完成；图片继续引用 PDF 旁的裁剪目录。
 */
export async function exportPdfToMarkdown(
  core: Core,
  figDeps: FigureDeps,
  paperId: string,
  attachmentId: string,
): Promise<{ fileName: string }> {
  const attachment = attachmentsRepo.getAttachment(core.handle, attachmentId) as
    | { id: string, item_id: string, ext: string, file_name: string }
    | undefined
  if (!attachment || attachment.item_id !== paperId || attachment.ext !== 'pdf') {
    throw new Error('PDF 附件不存在')
  }
  const folder = resolveFolder(core, paperId)
  const pdfPath = attachmentPath(core, paperId, attachment.file_name)
  if (!existsSync(pdfPath))
    throw new Error(`PDF 文件不存在：${attachment.file_name}`)

  await Promise.all([
    ensureAttachmentResults(figDeps, paperId, attachmentId),
    ensureAttachmentFormulas(
      {
        core,
        extractor: figDeps.extractor,
        detectPool: figDeps.detectPool,
        taskWaiters: figDeps.taskWaiters,
        files: figDeps.files,
      },
      paperId,
      attachmentId,
    ),
  ])

  const figureRows = listFiguresForAttachment(core.handle, paperId, attachmentId) as unknown as FigureRow[]
  const formulaRows = listFormulasForAttachment(core.handle, attachmentId, core.localHandle)
  const referenceRows = listReferencesForAttachment(core.handle, attachmentId)
  const paper = papersRepo.getPaper(core.handle, paperId) as PaperInfo | null
  const modelPath = installedLayoutFile(core)
  const pages = await extractPdfPages(pdfPath, formulaRows, page =>
    figDeps.detectPool.request({
      pdfPath,
      attachmentId,
      page,
      modelPath,
    }, 50, `markdown:${attachmentId}`))
  const markdown = buildMarkdown(pages, paper, attachmentId, figureRows, referenceRows)
  const fileName = writeMarkdownAttachment(core, paperId, folder, attachment.file_name, markdown)
  exportLog.info(`导出完成 paper=${paperId} attachment=${attachmentId} file=${fileName}`)
  return { fileName }
}

/**
 * @description 从 PDF.js 文本层读取各页文本，并按 V3 文本框归属与排序。
 * @param pdfPath PDF 绝对路径。
 * @param formulasData 已识别公式与版面区域。
 * @param boxesForPage 获取版面框，优先读取本机缓存。
 * @returns 逐页文本行与页面尺寸，页面序号从 1 开始。
 */
async function extractPdfPages(
  pdfPath: string,
  formulasData: FormulaRow[],
  boxesForPage: (page: number) => Promise<LayoutBox[]>,
): Promise<Array<{ page: number, width: number, height: number, lines: PdfLine[] }>> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loadingTask = getDocument({
    data: new Uint8Array(readFileSync(pdfPath)),
    isEvalSupported: false,
    useSystemFonts: true,
  })
  const document = await loadingTask.promise
  try {
    const pages: Array<{ page: number, width: number, height: number, lines: PdfLine[] }> = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber)
      try {
        const viewport = page.getViewport({ scale: 1 })
        const content = await page.getTextContent()
        const items = content.items.flatMap((item) => {
          if (!('str' in item))
            return []
          const text = cleanText(item.str)
          if (!text.trim())
            return []
          const fontSize = Math.max(1, Math.hypot(Number(item.transform[2]), Number(item.transform[3])))
          const baseline = viewport.height - Number(item.transform[5])
          const height = Math.max(fontSize, item.height || fontSize)
          return [
            {
              text,
              x: Number(item.transform[4]),
              yTop: baseline - height,
              yBottom: baseline,
              width: Math.max(0, item.width),
              fontSize,
            },
          ]
        })
        const layoutBoxes = await boxesForPage(pageNumber)
        const formulaLines: PdfLine[] = []
        const used = new Set<number>()
        const inlineFormulaItems: PdfText[] = []
        const pageFormulas = uniqueFormulas(formulasData.filter(item => item.page === pageNumber))
        for (const item of pageFormulas) {
          const latex = cleanLatex(item.latex)
          if (!latex)
            continue
          const region = item.region
          if (!region)
            continue
          const covered: number[] = []
          for (let index = 0; index < items.length; index++) {
            const text = items[index]
            const overlapX = Math.min(text.x + text.width, region.x2) - Math.max(text.x, region.x1)
            const overlapY = Math.min(text.yBottom, region.y2) - Math.max(text.yTop, region.y1)
            if (overlapX <= 0 || overlapY <= 0)
              continue
            if (text.width <= 0 || overlapX / text.width >= 0.55)
              covered.push(index)
          }
          for (const index of covered) used.add(index)
          if (region.kind === 'display') {
            formulaLines.push({
              text: `$$\n${latex}\n$$`,
              x0: region.x1,
              x1: region.x2,
              yTop: region.y1,
              yBottom: region.y2,
              fontSize: Math.max(8, region.y2 - region.y1),
              equation: 'display',
            })
          }
          else {
            inlineFormulaItems.push({
              text: `$${latex}$`,
              x: region.x1,
              yTop: region.y1,
              yBottom: region.y2,
              width: Math.max(1, region.x2 - region.x1),
              fontSize: Math.max(8, region.y2 - region.y1),
              equation: 'inline',
            })
          }
        }
        const pageItems = items.filter((_item, index) => !used.has(index)).concat(inlineFormulaItems)
        const textBoxes = layoutBoxes
          .filter(isTextRegionBox)
          .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
        const assignedItems = assignTextItemsToRegions(pageItems, textBoxes)
        const textRegions: PdfRegion[] = textBoxes.flatMap((box, index) => {
          const lines = groupTextLines(assignedItems[index], box.cls)
          return lines.length
            ? [
                { box, lines, kind: 'text' },
              ]
            : []
        })
        const presentFormulaKeys = new Set(pageFormulas.filter(item => item.region).map(item => `${item.num}:${cleanLatex(item.latex)}`))
        for (const item of uniqueFormulas(pageFormulas.filter(formula => !formula.region))) {
          const latex = cleanLatex(item.latex)
          const key = `${item.num}:${latex}`
          if (!latex || presentFormulaKeys.has(key))
            continue
          formulaLines.push({
            text: item.num < 0
              ? `$${latex}$`
              : `$$\n${latex}\n$$`,
            x0: viewport.width / 2,
            x1: viewport.width / 2,
            yTop: viewport.height - 30,
            yBottom: viewport.height - 20,
            fontSize: 10,
            equation: item.num < 0
              ? 'inline'
              : 'display',
          })
        }
        const equationRegions: PdfRegion[] = formulaLines.map(line => ({
          box: {
            cls: LAYOUT_CLS.displayFormula,
            score: 1,
            x1: line.x0,
            y1: line.yTop,
            x2: line.x1,
            y2: line.yBottom,
          },
          lines: [
            { ...line, layoutClass: LAYOUT_CLS.displayFormula, regionStart: true },
          ],
          kind: 'equation',
        }))
        const lines = orderPageRegions([
          ...textRegions,
          ...equationRegions,
        ], viewport.width).flatMap(
          region => region.lines,
        )
        pages.push({
          page: pageNumber,
          width: viewport.width,
          height: viewport.height,
          lines,
        })
      }
      finally {
        page.cleanup()
      }
    }
    return pages
  }
  finally {
    await document.destroy()
  }
}

/**
 * @description 把单个 V3 文本框内的 PDF 文本对象按基线和横向间距合并为阅读行。
 * @param items 页面文字对象。
 * @param layoutClass 对应 V3 文本框类别。
 * @returns 合并并按页面坐标排序的文本行。
 */
function groupTextLines(items: PdfText[], layoutClass: number): PdfLine[] {
  const sorted = items.slice().sort((a, b) => a.yBottom - b.yBottom || a.x - b.x)
  const rows: PdfText[][] = []
  for (const item of sorted) {
    let row = rows.find(candidate => Math.abs(candidate[0].yBottom - item.yBottom) <= Math.max(2.5, item.fontSize * 0.28))
    if (!row) {
      row = []
      rows.push(row)
    }
    row.push(item)
  }
  const lines: PdfLine[] = []
  for (const row of rows) {
    const ordered = row.sort((a, b) => a.x - b.x)
    let segment: PdfText[] = []
    const flush = (): void => {
      if (!segment.length)
        return
      const first = segment[0]
      const last = segment[segment.length - 1]
      const text = joinTextItems(segment)
      if (text) {
        lines.push({
          text,
          x0: first.x,
          x1: last.x + last.width,
          yTop: Math.min(...segment.map(part => part.yTop)),
          yBottom: Math.max(...segment.map(part => part.yBottom)),
          fontSize: median(segment.map(part => part.fontSize)),
          equation: segment.some(part => part.equation === 'inline')
            ? 'inline'
            : undefined,
        })
      }
      segment = []
    }
    for (const item of ordered) {
      const previous = segment[segment.length - 1]
      const gap = previous
        ? item.x - (previous.x + previous.width)
        : 0
      if (previous && gap > 12)
        flush()
      segment.push(item)
    }
    flush()
  }
  return lines
    .sort((a, b) => a.yTop - b.yTop || a.x0 - b.x0)
    .map((line, index) => ({ ...line, layoutClass, regionStart: index === 0 }))
}

/**
 * @description 判断 V3 框是否属于 Markdown 正文可读文本区域。
 * @param box 单页 V3 检测框。
 * @returns 可读取的文本区域返回 true。
 */
function isTextRegionBox(box: LayoutBox): boolean {
  return box.score >= TEXT_REGION_SCORE_MIN && TEXT_REGION_CLASSES.has(box.cls)
}

/**
 * @description 将 PDF 文本项分配给覆盖中心点的最小 V3 文本框。
 * @param items PDF.js 文本项。
 * @param boxes V3 文本区域框。
 * @returns 与输入文本框一一对应的文本项数组。
 */
function assignTextItemsToRegions(items: PdfText[], boxes: LayoutBox[]): PdfText[][] {
  const assigned = boxes.map((): PdfText[] => [])
  for (const item of items) {
    const centerX = item.x + item.width / 2
    const centerY = (item.yTop + item.yBottom) / 2
    let selected = -1
    let selectedArea = Number.POSITIVE_INFINITY
    let bestOverlap = 0
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index]
      const overlapX = Math.max(0, Math.min(item.x + Math.max(item.width, 1), box.x2) - Math.max(item.x, box.x1))
      const overlapY = Math.max(0, Math.min(item.yBottom, box.y2) - Math.max(item.yTop, box.y1))
      const overlap = (overlapX * overlapY) / Math.max(1, item.width * (item.yBottom - item.yTop))
      const containsCenter = centerX >= box.x1 && centerX <= box.x2 && centerY >= box.y1 && centerY <= box.y2
      const area = (box.x2 - box.x1) * (box.y2 - box.y1)
      if (containsCenter && area < selectedArea) {
        selected = index
        selectedArea = area
      }
      else if (selectedArea === Number.POSITIVE_INFINITY && overlap > bestOverlap) {
        selected = index
        bestOverlap = overlap
      }
    }
    if (selected >= 0)
      assigned[selected].push(item)
  }
  return assigned
}

/**
 * @description 按文字对象的横向间距拼接一行，补回 PDF 文本层遗漏的词间空格。
 * @param items 同一行的文字对象。
 * @returns 可读文本行。
 */
function joinTextItems(items: PdfText[]): string {
  let out = ''
  let previous: PdfText | null = null
  for (const item of items) {
    const text = item.text.trim()
    if (!text)
      continue
    if (previous && out) {
      const gap = item.x - (previous.x + previous.width)
      const threshold = Math.max(0.7, Math.min(previous.fontSize, item.fontSize) * 0.1)
      if (gap > threshold && !/^[,.;:!?%)\]}]/.test(text) && !/[([{]$/.test(out))
        out += ' '
    }
    out += text
    previous = item
  }
  return out.trim()
}

/**
 * @description 仅凭 V3 文本框位置识别栏带，并按栏内区域顺序展平文本行。
 * @param regions V3 文本区域与公式区域。
 * @param pageWidth 页面宽度。
 * @returns 按页面阅读顺序排列的区域。
 */
function orderPageRegions(regions: PdfRegion[], pageWidth: number): PdfRegion[] {
  const mid = pageWidth / 2
  const columns = regions
    .filter(region => region.kind === 'text')
    .filter(({ box }) => {
      const width = box.x2 - box.x1
      return (
        width >= pageWidth * 0.3
        && width <= pageWidth * 0.6
        && ((box.x1 < mid && box.x2 <= mid + 2) || (box.x1 >= mid - 2 && box.x2 > mid))
      )
    })
  const leftCount = columns.filter(({ box }) => (box.x1 + box.x2) / 2 < mid).length
  const rightCount = columns.length - leftCount
  if (leftCount < 2 || rightCount < 2) {
    return regions.slice().sort((a, b) => a.box.y1 - b.box.y1 || a.box.x1 - b.box.x1)
  }

  const fullWidth = regions
    .filter(({ box }) => box.x1 < mid - 12 && box.x2 > mid + 12 && box.x2 - box.x1 > pageWidth * 0.72)
    .sort((a, b) => a.box.y1 - b.box.y1)
  let fromY = Number.NEGATIVE_INFINITY
  const orderedRegions: PdfRegion[] = []
  const orderChunk = (chunk: PdfRegion[]): void => {
    const left = chunk
      .filter(region => (region.box.x1 + region.box.x2) / 2 < mid)
      .sort((a, b) => a.box.y1 - b.box.y1 || a.box.x1 - b.box.x1)
    const right = chunk
      .filter(region => (region.box.x1 + region.box.x2) / 2 >= mid)
      .sort((a, b) => a.box.y1 - b.box.y1 || a.box.x1 - b.box.x1)
    orderedRegions.push(...left, ...right)
  }
  for (const marker of fullWidth) {
    orderChunk(
      regions.filter(
        region => region.box.y1 >= fromY && region.box.y1 < marker.box.y1 && region !== marker,
      ),
    )
    orderedRegions.push(marker)
    fromY = marker.box.y2
  }
  orderChunk(regions.filter(region => region.box.y1 >= fromY && !fullWidth.includes(region)))
  return orderedRegions
}

/**
 * @description 将页面行整理为标题、段落、公式块、脚注引用及图表图片。
 * @param pages PDF 各页文本行。
 * @param paper 论文元数据。
 * @param attachmentId PDF 附件 id。
 * @param figuresData 图表裁剪数据。
 * @param references 参考文献原文。
 * @returns Markdown 文本。
 */
function buildMarkdown(
  pages: Array<{ page: number, width: number, height: number, lines: PdfLine[] }>,
  paper: PaperInfo | null,
  attachmentId: string,
  figuresData: FigureRow[],
  references: ReferenceRow[],
): string {
  const title = cleanText(paper?.title ?? '').trim()
  const authors = authorsText(paper?.authors)
  const referenceMap = uniqueReferences(references)
  const repeatedHeaders = findRepeatedHeaders(pages)
  const blocks: MarkdownBlock[] = []
  let currentParagraph = ''
  let currentPage = 1
  let previousLine: PdfLine | null = null
  let medianPageFont = 10
  let referencesStarted = false
  const flushParagraph = (): void => {
    if (currentParagraph.trim()) {
      blocks.push({
        kind: 'paragraph',
        text: currentParagraph.trim(),
        page: currentPage,
      })
    }
    currentParagraph = ''
  }

  let referencesReached = false
  for (const page of pages) {
    if (referencesReached)
      break
    flushParagraph()
    previousLine = null
    const lines = page.lines
    const ordinaryFonts = lines.filter(line => !line.equation).map(line => line.fontSize)
    medianPageFont = median(ordinaryFonts) || medianPageFont
    const firstBodyIndex
      = page.page === 1 && (title || authors)
        ? findFirstBodyHeading(lines, medianPageFont, title, authors)
        : 0
    let sawSectionStart = false
    for (let index = 0; index < lines.length; index++) {
      if (index < firstBodyIndex)
        continue
      const line = lines[index]
      const text = cleanText(line.text).trim()
      if (!text || isPageNumber(text) || repeatedHeaders.has(normalizeForCompare(text)))
        continue
      if (!line.equation && (line.yTop < 5 || line.yBottom > page.height - 5))
        continue
      if (page.page === 1 && !sawSectionStart && isPreambleLine(text, title, authors))
        continue

      const heading = line.equation
        ? null
        : headingForLine(text, line.fontSize, medianPageFont, line.layoutClass)
      if (heading) {
        flushParagraph()
        if (/^(?:references|bibliography)$/i.test(heading.text) && referenceMap.length) {
          referencesStarted = true
          referencesReached = true
          break
        }
        blocks.push({ kind: 'heading', text: `${'#'.repeat(heading.level)} ${heading.text}`, page: page.page })
        sawSectionStart = true
        previousLine = null
        continue
      }
      if (line.equation === 'display') {
        flushParagraph()
        blocks.push({ kind: 'equation', text, page: page.page })
        previousLine = null
        sawSectionStart = true
        continue
      }
      const pageChanged = previousLine != null && line.yTop + 3 < previousLine.yTop
      const gap = previousLine
        ? line.yTop - previousLine.yBottom
        : 0
      const paragraphBreak
        = !currentParagraph || line.regionStart || pageChanged || gap > Math.max(6, line.fontSize * 0.75)
      if (paragraphBreak)
        flushParagraph()
      if (line.equation === 'inline') {
        currentParagraph = currentParagraph
          ? `${currentParagraph} ${text}`
          : text
      }
      else if (/[-\u2010\u2011]$/.test(currentParagraph) && /^[a-z]/.test(text)) {
        currentParagraph = currentParagraph.slice(0, -1) + text
      }
      else {
        currentParagraph = currentParagraph
          ? `${currentParagraph} ${text}`
          : text
      }
      currentPage = page.page
      previousLine = line
      sawSectionStart = sawSectionStart || !!headingForLine(text, line.fontSize, medianPageFont, line.layoutClass)
    }
  }
  flushParagraph()
  if (referencesStarted) {
    blocks.push({ kind: 'heading', text: '## References', page: pages.length })
  }

  const chartImages = uniqueFigures(figuresData)
  const inserted = new Set<number>()
  const outputBlocks: string[] = []
  for (const block of blocks) {
    const text = block.kind === 'paragraph'
      ? convertCitations(block.text, referenceMap)
      : block.text
    outputBlocks.push(text)
    if (block.kind !== 'paragraph')
      continue
    for (let index = 0; index < chartImages.length; index++) {
      if (inserted.has(index) || !matchesChartMention(block.text, chartImages[index]))
        continue
      inserted.add(index)
      outputBlocks.push(renderFigure(chartImages[index], attachmentId))
    }
  }

  const unplaced = chartImages.filter((_figure, index) => !inserted.has(index))
  if (unplaced.length) {
    outputBlocks.push('## Figures and Tables')
    outputBlocks.push(...unplaced.map(figure => renderFigure(figure, attachmentId)))
  }
  if (referenceMap.length) {
    if (!referencesStarted)
      outputBlocks.push('## References')
    for (const reference of referenceMap) {
      outputBlocks.push(`[^${footnoteLabel(reference.num)}]: ${stripReferenceNumber(reference.raw)}`)
    }
  }

  const header = [
    title
      ? `# ${title}`
      : '',
    authors
      ? `> Authors: ${authors}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  return `${[
    header,
    outputBlocks.join('\n\n'),
  ].filter(Boolean).join('\n\n').trim()}\n`
}

/**
 * @description 把图表记录渲染为 Markdown 图片与可见题注。
 * @param figure 图表裁剪记录。
 * @param attachmentId 来源 PDF 附件 id。
 * @returns Markdown 图片区块。
 */
function renderFigure(figure: FigureRow, attachmentId: string): string {
  const kind = figure.kind === 'table'
    ? 'table'
    : 'figure'
  const label = kind === 'table'
    ? `Table ${figure.num}`
    : `Figure ${figure.num}`
  const caption = cleanText(figure.caption ?? '').replace(/\s+/g, ' ').trim()
  if (isUnsafePathPart(figure.file))
    return ''
  const alt = escapeMarkdownLabel(caption || label)
  const src = `./.${kind}/${encodeURIComponent(attachmentId)}/${encodeURIComponent(figure.file)}`
  const visibleCaption = caption
    ? `\n\n*${escapeMarkdownEmphasis(`${label}: ${caption}`)}*`
    : `\n\n*${label}*`
  return `![${alt}](${src})${visibleCaption}`
}

/**
 * @description 将正文中的数字引用替换为 Markdown 脚注调用。
 * @param text 正文段落。
 * @param references 已提取参考文献。
 * @returns 含脚注调用的段落。
 */
function convertCitations(text: string, references: ReferenceRow[]): string {
  const labels = new Set(references.map(reference => footnoteLabel(reference.num)))
  return text.replace(/\[(\d+(?:\s*[,;–—-]\s*\d+)*)\]/g, (match, contents: string) => {
    const requested = expandCitationNumbers(contents)
    const calls = requested
      .map(footnoteLabel)
      .filter(label => labels.has(label))
      .map(label => `[^${label}]`)
    return calls.length
      ? calls.join('')
      : match
  })
}

/**
 * @description 展开正文引用中的逗号列表与短范围。
 * @param value 引用编号文本。
 * @returns 去重后的编号列表。
 */
function expandCitationNumbers(value: string): string[] {
  const result: string[] = []
  for (const part of value.split(/[,;]/)) {
    const range = /^(\d+)\s*[–—-]\s*(\d+)$/.exec(part.trim())
    if (range) {
      const first = Number(range[1])
      const last = Number(range[2])
      if (last >= first && last - first <= 30) {
        for (let number = first; number <= last; number++) result.push(String(number))
      }
      continue
    }
    const number = /\d+/.exec(part)?.[0]
    if (number)
      result.push(number)
  }
  return [
    ...new Set(result),
  ]
}

/**
 * @description 按编号去重排序参考文献，防止同页或跨页重叠检测重复输出。
 * @param rows 原始参考文献记录。
 * @returns 去重后的参考文献。
 */
function uniqueReferences(rows: ReferenceRow[]): ReferenceRow[] {
  const unique = new Map<string, ReferenceRow>()
  for (const row of rows) {
    const num = String(row.num).trim()
    const raw = cleanText(row.raw).replace(/\s+/g, ' ').trim()
    if (!num || !raw)
      continue
    const key = footnoteLabel(num)
    const existing = unique.get(key)
    if (!existing || raw.length > existing.raw.length)
      unique.set(key, { ...row, num, raw })
  }
  return [
    ...unique.values(),
  ].sort((a, b) => Number(a.num) - Number(b.num) || a.num.localeCompare(b.num))
}

/**
 * @description 去除参考文献原文前的编号标记。
 * @param raw 参考文献提取文本。
 * @returns 脚注定义正文。
 */
function stripReferenceNumber(raw: string): string {
  return cleanText(raw).replace(/^\s*(?:\[\s*)?[A-Z]?\d+[A-Z]?\s*\]?\s*[.)]?[ \t]*/i, '').trim()
}

/**
 * @description 去重图表记录并排除不支持的路径或类型。
 * @param rows 附件的图表裁剪记录。
 * @returns 按页码和编号排序的图表记录。
 */
function uniqueFigures(rows: FigureRow[]): FigureRow[] {
  const seen = new Set<string>()
  return rows
    .filter(row => row.kind === 'figure' || row.kind === 'table')
    .filter((row) => {
      const key = `${row.kind}:${row.num}:${row.file}`
      if (seen.has(key))
        return false
      seen.add(key)
      return !isUnsafePathPart(row.file)
    })
    .sort((a, b) => a.page - b.page || a.num - b.num || a.kind.localeCompare(b.kind))
}

/**
 * @description 判断段落是否首次提及指定 Figure 或 Table 编号。
 * @param text 正文段落文本。
 * @param figure 图表记录。
 * @returns 段落中存在编号引用时返回 true。
 */
function matchesChartMention(text: string, figure: FigureRow): boolean {
  const label = figure.kind === 'table'
    ? 'tables?'
    : 'fig(?:ure)?s?\\.?'
  return new RegExp(`\\b${label}\\s*${figure.num}(?!\\d)`, 'i').test(text)
}

/**
 * @description 将论文作者元数据整理成一行引用块文本。
 * @param value 论文作者字段。
 * @returns 作者名；无有效值时为空串。
 */
function authorsText(value: PaperInfo['authors']): string {
  const authors = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[;,]/)
      : []
  return authors.map(author => cleanText(author).trim()).filter(Boolean).join(', ')
}

/**
 * @description 检测 PDF 首屏的标题与作者元数据行，避免与 Markdown 头部重复。
 * @param text 当前 PDF 文本行。
 * @param title 论文元数据标题。
 * @param authors 作者元数据。
 * @returns 属于标题或作者行时返回 true。
 */
function isPreambleLine(text: string, title: string, authors: string): boolean {
  const normalized = normalizeForCompare(text)
  if (title && (normalized === normalizeForCompare(title) || normalizeForCompare(title).includes(normalized)))
    return true
  if (authors && normalizeForCompare(authors).includes(normalized))
    return true
  return false
}

/**
 * @description 找到首屏正文的第一个章节或 Abstract 标题，用于跳过作者单位等版面元信息。
 * @param lines 首屏阅读顺序文本行。
 * @param medianFont 首屏正文中位字号。
 * @param title 论文元数据标题。
 * @param authors 论文元数据作者。
 * @returns 正文标题行序号；未检出时返回 0 保留页面文本。
 */
function findFirstBodyHeading(
  lines: PdfLine[],
  medianFont: number,
  title: string,
  authors: string,
): number {
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const text = cleanText(line.text)
    if (!text || isPreambleLine(text, title, authors))
      continue
    if (headingForLine(text, line.fontSize, medianFont, line.layoutClass))
      return index
  }
  return 0
}

/**
 * @description 从标题行、编号和论文常见章节名识别 Markdown 标题。
 * @param text 页面行文本。
 * @param fontSize 当前行字号。
 * @param medianFont 页面正文中位字号。
 * @param layoutClass 对应 V3 文本框类别。
 * @returns 标题级别与文本；普通正文返回 null。
 */
function headingForLine(
  text: string,
  fontSize: number,
  medianFont: number,
  layoutClass?: number,
): { level: number, text: string } | null {
  const normalized = text.replace(/\s+/g, ' ').trim().replace(/\s+\d+\s*$/, '')
  if (!normalized || normalized.length > 120 || /[.!?]$/.test(normalized))
    return null
  if (/^(?:abstract|references|bibliography|acknowledge?ments|conclusion|conclusions|appendix)$/i.test(normalized)) {
    return { level: 2, text: normalized[0].toUpperCase() + normalized.slice(1) }
  }
  const numbered = /^(\d+(?:\.\d+){0,3})[.)]?\s+(\S.*)$/.exec(normalized)
  if (numbered && numbered[2].length < 100) {
    return {
      level: Math.min(5, 2 + (numbered[1].match(/\./g)?.length ?? 0)),
      text: normalized,
    }
  }
  if (layoutClass === LAYOUT_CLS.paragraphTitle) {
    return {
      level: /^(?:[A-Z]|\([a-z]\))[.)]\s+/.test(normalized)
        ? 3
        : 2,
      text: normalized,
    }
  }
  if (/^(?:related work|background|method(?:ology)?|approach|experiments?|results?|discussion|limitations|future work|supplementary material)$/i.test(normalized)) {
    return { level: 2, text: normalized }
  }
  const mostlyUpper = normalized === normalized.toUpperCase() && /[A-Z]/.test(normalized)
  if (fontSize >= medianFont * 1.45 && /\p{L}/u.test(normalized) && !mostlyUpper && normalized.length < 90) {
    return {
      level: fontSize >= medianFont * 1.9
        ? 2
        : 3,
      text: normalized,
    }
  }
  return null
}

/**
 * @description 收集跨多页重复出现的页眉与页脚文本。
 * @param pages PDF 各页文本行。
 * @returns 重复行的归一化文本集合。
 */
function findRepeatedHeaders(
  pages: Array<{ height: number, lines: PdfLine[] }>,
): Set<string> {
  const counts = new Map<string, number>()
  for (const page of pages) {
    const edge = page.lines.filter(line => line.yTop < 38 || line.yBottom > page.height - 38)
    const perPage = new Set(edge.map(line => normalizeForCompare(line.text)).filter(Boolean))
    for (const text of perPage) counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, count]) => count >= 2).map(([text]) => text))
}

/**
 * @description 判断是否为独立页码行。
 * @param text 页面文本行。
 * @returns 纯页码或 Page N 格式时返回 true。
 */
function isPageNumber(text: string): boolean {
  return /^(?:page\s*)?\d{1,4}$/i.test(text.trim())
}

/**
 * @description 对 PDF 文本移除控制码、替换符与不可打印私用字符。
 * @param text 原始 PDF 文本。
 * @returns 清洗后的文本。
 */
function cleanText(text: string): string {
  let result = ''
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const broken
      = code <= 0x08
        || (code >= 0x0E && code <= 0x1F)
        || (code >= 0x7F && code <= 0x9F)
        || code === 0xAD
        || code === 0xFFFD
        || (code >= 0xE000 && code <= 0xF8FF)
    if (!broken)
      result += char
  }
  return result.replace(/[ \t]+/g, ' ').trim()
}

/**
 * @description 清理公式 LaTeX 中的控制码、重复外围美元符与无意义空白。
 * @param latex 原始 LaTeX。
 * @returns 可放入 Markdown 数学定界符的 LaTeX。
 */
function cleanLatex(latex: string): string {
  return cleanText(latex).replace(/^\$+|\$+$/g, '').trim()
}

/**
 * @description 按公式类型、页码和区域去除重复公式识别记录。
 * @param formulasData 公式识别行。
 * @returns 去重后的公式行。
 */
function uniqueFormulas(formulasData: FormulaRow[]): FormulaRow[] {
  const seen = new Set<string>()
  return formulasData.filter((item) => {
    const region = item.region
    const key = region
      ? `${item.page}:${region.kind}:${Math.round(region.x1)}:${Math.round(region.y1)}:${cleanLatex(item.latex)}`
      : `${item.page}:${item.num}:${cleanLatex(item.latex)}`
    if (seen.has(key))
      return false
    seen.add(key)
    return true
  })
}

/**
 * @description 计算数值数组的中位数。
 * @param values 数值列表。
 * @returns 中位数；空列表返回 0。
 */
function median(values: number[]): number {
  if (!values.length)
    return 0
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * @description 生成可用于 Markdown 脚注调用的标签。
 * @param value 原参考文献编号。
 * @returns 安全脚注标签。
 */
function footnoteLabel(value: string): string {
  return value.replace(/[^\w-]/g, '-') || 'note'
}

/**
 * @description 对比 PDF 行与论文元数据时移除标点、空白与大小写差异。
 * @param text 原文本。
 * @returns 归一化文本。
 */
function normalizeForCompare(text: string): string {
  return cleanText(text).toLocaleLowerCase().replace(/[\p{P}\p{S}\s]/gu, '')
}

/**
 * @description 转义 Markdown 图片替代文本中的括号语法字符。
 * @param text 原始图片替代文本。
 * @returns 已转义文本。
 */
function escapeMarkdownLabel(text: string): string {
  return text.replace(/[\\[\]]/g, '\\$&')
}

/**
 * @description 转义可见题注中的星号，避免题注内容变成 Markdown 强调。
 * @param text 题注文本。
 * @returns 转义后的题注文本。
 */
function escapeMarkdownEmphasis(text: string): string {
  return text.replaceAll('*', '\\*')
}

/**
 * @description 创建并登记同目录 Markdown 附件，文件名冲突时递增编号。
 * @param core 存储上下文。
 * @param paperId 论文 id。
 * @param folder 论文附件目录。
 * @param pdfName 源 PDF 文件名。
 * @param markdown 完整 Markdown 内容。
 * @returns 新附件文件名。
 */
function writeMarkdownAttachment(
  core: Core,
  paperId: string,
  folder: string,
  pdfName: string,
  markdown: string,
): string {
  const rawStem = basename(pdfName, extname(pdfName))
  const stem = rawStem.replace(/[<>:"/\\|?*]/g, '_').replace(/\.\./g, '_').trim() || 'paper'
  const registered = new Set(
    (attachmentsRepo.listAttachmentRows(core.handle, paperId) as Array<{ fileName: string }>).map(row => row.fileName.toLowerCase()),
  )
  for (let index = 0; ; index++) {
    const fileName = `${stem}${index
      ? ` (${index})`
      : ''}.md`
    const path = join(folder, fileName)
    if (registered.has(fileName.toLowerCase()) || existsSync(path))
      continue
    try {
      writeFileSync(path, markdown, { encoding: 'utf8', flag: 'wx' })
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        continue
      throw error
    }
    try {
      attachmentsRepo.insertAttachment(core.handle, paperId, 'md', fileName)
      return fileName
    }
    catch (error) {
      try {
        rmSync(path, { force: true })
      }
      catch (cleanupError) {
        exportLog.warn(`Markdown 附件登记失败且文件清理失败: ${path}: ${String((cleanupError as Error)?.message ?? cleanupError)}`)
      }
      throw error
    }
  }
}
