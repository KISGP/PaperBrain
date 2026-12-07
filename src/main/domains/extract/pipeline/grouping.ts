/**
 * @description 版面检测后处理：定稿常量 + 几何/聚类/栏带/分组纯函数（无 IO、无模型、无 DOM 依赖；
 * 提取工作进程消费统一类别检测框，含子标签聚块的主题注截取规则）。
 */

import type { LayoutBox } from '@shared/lib/layoutModel'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'
/* ---------- 消费阈值与分组常量（定稿参数） ---------- */
/**
 * @description 内容类消费置信度下限（缓存侧存全量，业务过滤在此）。
 */
const SCORE_MIN = 0.4
/**
 * @description 生产裁剪段光栅倍率：8× 页面高清重渲后按区域裁剪。
 */
export const RENDER_SCALE = 8
const REGION_IOU = 0.5 // 区域级去重阈值
const CAPTION_ATTACH = 40 // 题注/子标签与行的最大挂接间距
/**
 * @description 题注边缘容差（约半行题注文字高度）：与「添加到聊天」区域合并共用同一份。
 */
export const CAPTION_MARGIN = 4 // 约半行题注文字的高度，用作边缘误差和分配歧义的容差。
/**
 * @description 无题注阻隔的紧邻排合并间距（同一图的多行子块）：与「添加到聊天」区域合并共用同一份。
 */
export const ROW_MERGE_GAP = 40
const CROP_PAD_X = 4 // 裁剪区横向内容外扩
const CROP_PAD_Y = 2 // 裁剪区纵向内容外扩
const SUB_RE = /^\s*\([a-z0-9]{1,2}\)/i
const TABLE_CAPTION_RE = /^\s*(?:table\.?|tab\.?|表)\s*(?:[a-z]?\d|[ivxlcdm]+\b)/i
const FIGURE_CAPTION_RE = /^\s*(?:figure\.?|fig\.?|图)\s*(?:[a-z]?\d|[ivxlcdm]+\b)/i
const CAPTION_LABEL_RE = /^\s*(?:table\.?|tab\.?|figure\.?|fig\.?|表|图)\s*(?:[a-z]?\d+(?:[.\-]\d+)*[a-z]?|[ivxlcdm]+)\s*(?:[.:：]\s*)?$/i
/**
 * @description 摘要块类别（Add 页自动摘要检测的目标类）。
 */
export const ABSTRACT_CLS = LAYOUT_CLS.abstract
/**
 * @description 展示公式类别。
 */
export const FORMULA_CLS = LAYOUT_CLS.displayFormula
/**
 * @description 摘要类检测阈值：V3 摘要框置信度高且单页仅一两框（实测 0.98 档），0.6 挡住
 *  低分碎片噪声；M 时代的 0.25 低档是按 M 分数分布（单栏实测最高 34%）标定的旧值。
 */
export const ABSTRACT_SCORE_MIN = 0.6
/**
 * @description 展示公式类检测置信度下限。
 */
export const FORMULA_SCORE_MIN = SCORE_MIN
/**
 * @description 展示公式行合并的最大垂直间隙（pt）：与「添加到聊天」区域合并共用同一份。
 */
export const FORMULA_LINE_GAP = 18

/**
 * @description 展示公式候选区域（页面坐标，y 向下）。
 */
export interface FormulaRegion { x1: number, y1: number, x2: number, y2: number }

/**
 * @description 按阅读顺序合并相邻展示公式行并扩展裁剪边界。
 * @param boxes 单页版面检测框。
 * @returns 顺序稳定的展示公式候选区域。
 */
export function groupFormulaRegions(boxes: LayoutBox[]): FormulaRegion[] {
  const display = boxes
    .filter(box => box.cls === FORMULA_CLS && box.score >= FORMULA_SCORE_MIN)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
  const blocks: FormulaRegion[] = []
  for (const box of display) {
    const last = blocks[blocks.length - 1]
    const xOverlap = last && Math.min(last.x2, box.x2) - Math.max(last.x1, box.x1)
    if (last && box.y1 - last.y2 <= FORMULA_LINE_GAP && xOverlap > 0) {
      last.x1 = Math.min(last.x1, box.x1)
      last.y1 = Math.min(last.y1, box.y1)
      last.x2 = Math.max(last.x2, box.x2)
      last.y2 = Math.max(last.y2, box.y2)
    }
    else {
      blocks.push({
        x1: box.x1,
        y1: box.y1,
        x2: box.x2,
        y2: box.y2,
      })
    }
  }
  return blocks
    .map(region => ({
      x1: Math.max(0, region.x1 - 1.5),
      y1: Math.max(0, region.y1 - 1.5),
      x2: region.x2 + 1.5,
      y2: region.y2 + 1.5,
    }))
    .filter(region => region.x2 > region.x1 && region.y2 > region.y1)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
}

/**
 * @description 合并重叠的行内公式检测框，按页面阅读顺序返回裁剪区域。
 * @param boxes 单页版面检测框。
 * @returns 去重并扩边后的行内公式区域。
 */
export function groupInlineFormulaRegions(boxes: LayoutBox[]): FormulaRegion[] {
  const regions = boxes
    .filter(box => box.cls === LAYOUT_CLS.inlineFormula && box.score >= FORMULA_SCORE_MIN)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
    .map(box => ({
      x1: box.x1,
      y1: box.y1,
      x2: box.x2,
      y2: box.y2,
    }))
  const unique: FormulaRegion[] = []
  for (const region of regions) {
    const duplicate = unique.find(item => iou(item, region) >= 0.5)
    if (duplicate) {
      duplicate.x1 = Math.min(duplicate.x1, region.x1)
      duplicate.y1 = Math.min(duplicate.y1, region.y1)
      duplicate.x2 = Math.max(duplicate.x2, region.x2)
      duplicate.y2 = Math.max(duplicate.y2, region.y2)
    }
    else {
      unique.push(region)
    }
  }
  return unique
    .map(region => ({
      x1: Math.max(0, region.x1 - 1.5),
      y1: Math.max(0, region.y1 - 1.5),
      x2: region.x2 + 1.5,
      y2: region.y2 + 1.5,
    }))
    .filter(region => region.x2 > region.x1 && region.y2 > region.y1)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
}
const FIG_CLS = new Set<number>([LAYOUT_CLS.image, LAYOUT_CLS.chart])
const TAB_CLS = new Set<number>([LAYOUT_CLS.table])
// V3 题注统一为 figure_title（无独立 table_title/chart_title）；vision_footnote（图注）
// 同走标题路径参与题注判定
const TITLE_CLS = new Set<number>([LAYOUT_CLS.figureTitle, LAYOUT_CLS.visionFootnote])

/**
 * @description 版面检测框（分类/置信度/附着文本 + 栏带归属标记）。
 */
interface Box extends Rect {
  cls: number
  score: number
  text: string
  isContent: boolean
  isTitle: boolean
  isText: boolean
  isCaption: boolean
  /** 检测掩码外接框（页面坐标；模型未提供时缺省） */
  maskBBox?: LayoutBox['maskBBox']
}
/**
 * @description 文本层行（聚类后的几何与拼接文本）。
 */
interface Line {
  x0: number
  x1: number
  yBase: number
  yTop: number
  yBot: number
  text: string
  chars: number
}
/**
 * @description 栏带 x 范围（双栏检测的左右栏或单栏全宽）。
 */
interface Band {
  x0: number
  x1: number
}
/**
 * @description 两矩形 IoU（交并比）。
 */
function iou(a: Rect, b: Rect): number {
  const iw = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)
  const ih = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
  if (iw <= 0 || ih <= 0)
    return 0
  const inter = iw * ih
  return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter)
}

/**
 * @description 文本层行聚类（yBase 容差 6pt、x 间隙 12pt）。
 */
export function clusterLines(items: RawItem[], tol: number): Line[] {
  const its = items.slice().sort((a, b) => a.yBase - b.yBase || a.x0 - b.x0)
  const lines: Line[] = []
  for (const it of its) {
    let hit: Line | null = null
    for (let k = lines.length - 1; k >= 0; k--) {
      const ln = lines[k]
      if (Math.abs(ln.yBase - it.yBase) > tol)
        continue
      if (it.x0 > ln.x1 + 12 || ln.x0 > it.x1 + 12)
        continue
      hit = ln
      break
    }
    if (hit) {
      hit.x0 = Math.min(hit.x0, it.x0)
      hit.x1 = Math.max(hit.x1, it.x1)
      hit.yTop = Math.min(hit.yTop, it.yTop)
      hit.yBot = Math.max(hit.yBot, it.yBot)
      hit.text += it.text
      hit.chars += it.text.length
    }
    else {
      lines.push({
        x0: it.x0,
        x1: it.x1,
        yBase: it.yBase,
        yTop: it.yTop,
        yBot: it.yBot,
        text: it.text,
        chars: it.text.length,
      })
    }
  }
  return lines
}

/**
 * @description 栏带检测：双栏 = 两侧均有完全落在单侧半页内的栏宽文本行（0.3–0.6 页宽、
 *  各 ≥2 条、共 ≥4 条；跨中缝的居中行——作者行/通栏标题——不算栏文本，防止把栏带边缘
 *  拖到中缝另一侧）；栏带 = 左右文本块 x 范围 ±6pt（中线 ±6pt 钳制）；否则单栏全宽。
 */
export function detectBands(lines: Line[], pageW: number): Band[] {
  const body = lines.filter(l => l.chars >= 15)
  if (!body.length) {
    return [
      { x0: 0, x1: pageW },
    ]
  }
  const mid = pageW / 2
  const colText = body.filter((l) => {
    const w = l.x1 - l.x0
    const inOneHalf = (l.x0 < mid && l.x1 <= mid + 2) || (l.x0 >= mid - 2 && l.x1 > mid)
    return w >= 0.3 * pageW && w <= 0.6 * pageW && inOneHalf
  })
  const left = colText.filter(l => (l.x0 + l.x1) / 2 < pageW / 2)
  const right = colText.filter(l => (l.x0 + l.x1) / 2 >= pageW / 2)
  if (colText.length >= 4 && left.length >= 2 && right.length >= 2) {
    return [
      {
        x0: Math.max(0, Math.min(...left.map(l => l.x0)) - 6),
        x1: Math.min(pageW / 2 + 6, Math.max(...left.map(l => l.x1)) + 6),
      },
      {
        x0: Math.max(pageW / 2 - 6, Math.min(...right.map(l => l.x0)) - 6),
        x1: Math.min(pageW, Math.max(...right.map(l => l.x1)) + 6),
      },
    ]
  }
  const x0 = Math.min(...body.map(l => l.x0))
  const x1 = Math.max(...body.map(l => l.x1))
  return [
    {
      x0: Math.max(0, x0 - 6),
      x1: Math.min(pageW, x1 + 6),
    },
  ]
}

/**
 * @description 行中心点归属栏带（取中心距最近的栏带）。
 */
function lineBandId(bands: Band[], l: Line): number {
  const cx = (l.x0 + l.x1) / 2
  let best = 0
  let bd = 1e9
  bands.forEach((b, i) => {
    const d = Math.abs((b.x0 + b.x1) / 2 - cx)
    if (d < bd) {
      bd = d
      best = i
    }
  })
  return best
}

/**
 * @description 框去重：content×content IoU≥0.6 合并（保留高分分类）；软框重叠保留 title 类。
 */
function dedupeBoxes(boxes: Box[]): Box[] {
  const out: Box[] = []
  for (const b of boxes) {
    let handled = false
    for (let k = out.length - 1; k >= 0; k--) {
      const a = out[k]
      if (iou(a, b) < 0.6)
        continue
      if (a.isContent && b.isContent) {
        a.x1 = Math.min(a.x1, b.x1)
        a.y1 = Math.min(a.y1, b.y1)
        a.x2 = Math.max(a.x2, b.x2)
        a.y2 = Math.max(a.y2, b.y2)
        if (b.score > a.score) {
          a.score = b.score
          a.cls = b.cls
        }
        handled = true
      }
      else if (!a.isContent && !b.isContent) {
        const aBetter
          = a.isTitle && !b.isTitle
            ? true
            : b.isTitle && !a.isTitle
              ? false
              : a.score >= b.score
        if (!aBetter)
          out[k] = b
        handled = true
      }
      if (handled)
        break
    }
    if (!handled)
      out.push(b)
  }
  return out
}

/**
 * @description 最终裁剪区域去重：与先到者 IoU≥阈值 的区域丢弃。
 */
function dedupeRegions(regions: Region[]): Region[] {
  const out: Region[] = []
  for (const r of regions) {
    if (out.some(q => iou(q, r) >= REGION_IOU))
      continue
    out.push(r)
  }
  return out
}

/**
 * @description 文本层原始项（pdfium 行级输出）。
 */
export interface RawItem {
  x0: number
  x1: number
  yBase: number
  yTop: number
  yBot: number
  text: string
  chars: number
}
/**
 * @description 归一化矩形（x1/y1 左上、x2/y2 右下）。
 */
interface Rect {
  x1: number
  y1: number
  x2: number
  y2: number
}
/**
 * @description 最终裁剪区域（组几何 + 题注文本与兜底标题）。
 */
interface Region extends Rect {
  kind: 'figure' | 'table'
  captionText: string
  fallbackTitle: string
}

/**
 * @description 排序比较：先 y 后 x（阅读序）。
 */
const byY = (a: Box, b: Box): number => a.y1 - b.y1 || a.x1 - b.x1

/**
 * @description 扩展矩形以包含同一裁剪区域的其他部分。
 */
function includeBounds(rect: Rect, part: Rect): void {
  rect.x1 = Math.min(rect.x1, part.x1)
  rect.y1 = Math.min(rect.y1, part.y1)
  rect.x2 = Math.max(rect.x2, part.x2)
  rect.y2 = Math.max(rect.y2, part.y2)
}

/**
 * @description 图表组与主标题在候选矩阵中的位置。
 */
interface CaptionPair { group: number, title: number }

/**
 * @description 用匈牙利算法求整页一对一分配的最高得分，零分配对视为未关联。
 * @param scores 以图表组为行、题注为列的正分配对，空项表示不能配对。
 * @param titleCount 题注总数，包含没有有效配对的题注。
 * @param omitted 需要排除的配对，用于比较替代分配的得分。
 */
function bestCaptionAssignment(
  scores: number[][],
  titleCount: number,
  omitted?: CaptionPair,
): { pairs: CaptionPair[], score: number } {
  const columnCount = Math.max(scores.length, titleCount)
  const owners = Array.from({ length: columnCount + 1 }, () => 0)
  const rowPotential = Array.from({ length: scores.length + 1 }, () => 0)
  const colPotential = Array.from({ length: columnCount + 1 }, () => 0)
  const scoreAt = (group: number, title: number): number =>
    omitted?.group === group && omitted.title === title
      ? 0
      : (scores[group][title] ?? 0)

  // 第零列是增广路径的起点，补齐的列作为未匹配席位。
  for (let row = 1; row <= scores.length; row++) {
    const visited = Array.from({ length: columnCount + 1 }, () => false)
    const distance = Array.from({ length: columnCount + 1 }, () => Infinity)
    const previous = Array.from({ length: columnCount + 1 }, () => 0)
    owners[0] = row
    let col = 0
    do {
      visited[col] = true
      const owner = owners[col]
      let delta = Infinity
      let nextCol = 0
      for (let next = 1; next <= columnCount; next++) {
        if (visited[next])
          continue
        const cost = -scoreAt(owner - 1, next - 1) - rowPotential[owner] - colPotential[next]
        if (cost < distance[next]) {
          distance[next] = cost
          previous[next] = col
        }
        if (distance[next] < delta) {
          delta = distance[next]
          nextCol = next
        }
      }
      for (let next = 0; next <= columnCount; next++) {
        if (visited[next]) {
          rowPotential[owners[next]] += delta
          colPotential[next] -= delta
        }
        else {
          distance[next] -= delta
        }
      }
      col = nextCol
    } while (owners[col] !== 0)
    while (col !== 0) {
      const from = previous[col]
      owners[col] = owners[from]
      col = from
    }
  }

  const pairs: CaptionPair[] = []
  let score = 0
  for (let col = 1; col <= titleCount; col++) {
    if (owners[col] === 0)
      continue
    const pair = { group: owners[col] - 1, title: col - 1 }
    const value = scoreAt(pair.group, pair.title)
    if (value <= 0)
      continue
    pairs.push(pair)
    score += value
  }
  return { pairs, score }
}

/* ---------- 单页：检测框 → 阅读序分组 → 区域 ---------- */

/**
 * @description 聚合单页图表框，按文本层补齐题注，对上下两侧候选做一对一匹配后生成裁剪区域。
 * @remarks 相近的分配结果对题注归属存在分歧时，仅裁剪图表及其子图标签。
 */
export function groupPage(
  pageBoxes: LayoutBox[],
  raw: RawItem[],
  lines: Line[],
  bands: Band[],
  pageW: number,
  pageH: number,
): Region[] {
  const textIn = (b: Rect): RawItem[] =>
    raw.filter((it) => {
      const mx = (it.x0 + it.x1) / 2
      const my = (it.yTop + it.yBot) / 2
      return mx >= b.x1 && mx <= b.x2 && my >= b.y1 && my <= b.y2
    })

  const boxesAll: Box[] = []
  for (const det of pageBoxes) {
    const cls = det.cls
    const score = det.score
    if (score < SCORE_MIN)
      continue
    const isContent = FIG_CLS.has(cls) || TAB_CLS.has(cls)
    const isTitle = TITLE_CLS.has(cls)
    const isText = cls === LAYOUT_CLS.text
    if (!isContent && !isTitle && !isText)
      continue
    const b: Box = {
      cls,
      score,
      x1: det.x1,
      y1: det.y1,
      x2: det.x2,
      y2: det.y2,
      text: '',
      isContent,
      isTitle,
      isText,
      isCaption: isTitle,
      maskBBox: det.maskBBox,
    }
    if (isTitle)
      b.text = textIn(b).map(item => item.text).join(' ')
    boxesAll.push(b)
  }
  const boxes = dedupeBoxes(boxesAll)
  const center = pageW / 2
  // 字词框跨过窄中缝时，同页两侧的正文检测框仍能确定分栏。
  const body = boxes.filter(b => b.isText && b.x2 - b.x1 >= 0.3 * pageW)
  const twoColumns = body.some(b => b.x2 <= center) && body.some(b => b.x1 >= center)
  const mid = bands.length > 1
    ? (bands[0].x1 + bands[1].x0) / 2
    : twoColumns ? center : null
  const content = boxes.filter(b => b.isContent).sort(byY)

  const labelLines = lines.filter(line => CAPTION_LABEL_RE.test(line.text))
  const titlesByLabel = new Map<Line, Box>()
  const pageTitles: Box[] = []
  for (const title of boxes.filter(b => b.isTitle).sort(byY)) {
    // 独占一行的编号可落在检测框外，也可与说明文字被检测为两个框。
    const label = labelLines.find(line =>
      Math.abs(line.x0 - title.x1) <= CAPTION_MARGIN * 2
      && line.yTop >= title.y1 - CAPTION_MARGIN * 3 && line.yTop <= title.y1 + CAPTION_MARGIN
      && line.yBot >= title.y1 - CAPTION_MARGIN * 2 && !SUB_RE.test(title.text),
    )
    const other = label && titlesByLabel.get(label)
    if (other) {
      includeBounds(other, title)
      continue
    }
    if (label) {
      includeBounds(title, {
        x1: label.x0,
        y1: label.yTop,
        x2: label.x1,
        y2: label.yBot,
      })
      titlesByLabel.set(label, title)
    }
    pageTitles.push(title)
  }

  for (const title of pageTitles) {
    if (SUB_RE.test(title.text))
      continue
    const textArea: Rect = {
      x1: title.x1 - CAPTION_MARGIN,
      y1: title.y1 - CROP_PAD_Y,
      x2: title.x2 + CAPTION_MARGIN,
      y2: title.y2 + CROP_PAD_Y,
    }
    for (const box of content) {
      if (Math.min(box.x2, title.x2) <= Math.max(box.x1, title.x1))
        continue
      if (box.y2 <= title.y1 + CROP_PAD_Y)
        textArea.y1 = Math.max(textArea.y1, box.y2)
      if (box.y1 >= title.y2 - CROP_PAD_Y)
        textArea.y2 = Math.min(textArea.y2, box.y1)
    }
    const items = textIn(textArea)
    title.text = items.map(item => item.text).join(' ')
    for (const item of items) {
      includeBounds(title, {
        x1: item.x0,
        y1: item.yTop,
        x2: item.x1,
        y2: item.yBot,
      })
    }
  }

  // 同一排内的子图先组成一个候选内容区。
  interface Row { boxes: Box[], x1: number, y1: number, x2: number, y2: number }
  const rows: Row[] = []
  for (const b of content) {
    const h = b.y2 - b.y1
    let best: Row | null = null
    let bestOv = 0
    for (const r of rows) {
      if (TAB_CLS.has(b.cls) !== TAB_CLS.has(r.boxes[0].cls) && (b.x2 <= r.x1 || b.x1 >= r.x2))
        continue
      const ov = Math.min(b.y2, r.y2) - Math.max(b.y1, r.y1)
      if (ov >= 0.5 * h && ov > bestOv) {
        best = r
        bestOv = ov
      }
    }
    if (best) {
      best.boxes.push(b)
      includeBounds(best, b)
    }
    else {
      rows.push({
        boxes: [b],
        x1: b.x1,
        y1: b.y1,
        x2: b.x2,
        y2: b.y2,
      })
    }
  }
  rows.sort((a, b) => a.y1 - b.y1)

  // 多行同图合并：紧邻排（垂直间隙 ≤ ROW_MERGE_GAP、x 相交、同类型族、中间无题注框
  // 阻隔）视为同一图的多行子块（如柱图在上、折线图在下的复合图），并成一组——题注在
  // 前的两排（如 Fig4/Fig5 各有题注）不会跨题注合并
  const merged: Row[] = []
  for (const row of rows) {
    const prev = merged[merged.length - 1]
    if (prev) {
      const gap = row.y1 - prev.y2
      const xOverlap = Math.min(row.x2, prev.x2) - Math.max(row.x1, prev.x1)
      const prevTable = prev.boxes.some(b => TAB_CLS.has(b.cls))
      const rowTable = row.boxes.some(b => TAB_CLS.has(b.cls))
      const captionBetween = pageTitles.some(
        t =>
          !SUB_RE.test(t.text)
          && t.y1 >= prev.y2 - 4
          && t.y2 <= row.y1 + 4
          && Math.min(t.x2, Math.max(prev.x2, row.x2)) - Math.max(t.x1, Math.min(prev.x1, row.x1)) > 0,
      )
      if (gap <= ROW_MERGE_GAP && xOverlap > 0 && prevTable === rowTable && !captionBetween) {
        prev.boxes.push(...row.boxes)
        includeBounds(prev, row)
        continue
      }
    }
    merged.push({
      ...row,
      boxes: [...row.boxes],
    })
  }
  const mergedRows = merged

  // 双栏页的排拆分：排横跨中缝但没有任何成员本身跨缝 → 是并排的独立图/表（按中缝拆开，
  // 如左右双表）；有跨缝成员（横贯两栏的子图/图表）则整排保持合并
  const finalRows: Row[] = []
  for (const row of mergedRows) {
    if (mid !== null) {
      const spans = row.boxes.some(b => b.x1 < mid && b.x2 > mid)
      if (!spans && row.x1 < mid && row.x2 > mid) {
        const left = row.boxes.filter(b => b.x2 <= mid)
        const right = row.boxes.filter(b => b.x1 >= mid)
        for (const part of [left, right]) {
          if (!part.length)
            continue
          finalRows.push({
            boxes: part,
            x1: Math.min(...part.map(b => b.x1)),
            y1: Math.min(...part.map(b => b.y1)),
            x2: Math.max(...part.map(b => b.x2)),
            y2: Math.max(...part.map(b => b.y2)),
          })
        }
        continue
      }
    }
    finalRows.push(row)
  }

  const groups = finalRows.map(row => ({
    row,
    kind: row.boxes.some(b => TAB_CLS.has(b.cls))
      ? ('table' as const)
      : ('figure' as const),
    crop: {
      x1: row.x1,
      y1: Math.min(row.y1, ...row.boxes.map(b => b.maskBBox?.y1 ?? b.y1)),
      x2: row.x2,
      y2: row.y2,
    },
    caption: undefined as Box | undefined,
  }))
  const column = (box: Rect): 'left' | 'right' | 'both' => {
    if (mid === null)
      return 'both'
    if (box.x2 <= mid)
      return 'left'
    if (box.x1 >= mid)
      return 'right'
    return 'both'
  }
  const titles: Box[] = []
  const scores = groups.map((): number[] => [])
  for (const title of pageTitles) {
    const isSub = SUB_RE.test(title.text)
    const titleKind = TABLE_CAPTION_RE.test(title.text)
      ? 'table'
      : FIGURE_CAPTION_RE.test(title.text)
        ? 'figure'
        : undefined
    if (!isSub && !titleKind && title.cls === LAYOUT_CLS.visionFootnote)
      continue

    const titleColumn = column(title)
    const titleIndex = titles.length
    if (!isSub)
      titles.push(title)
    let subOwner: { group: (typeof groups)[number], gap: number, below: boolean } | undefined
    for (const [groupIndex, group] of groups.entries()) {
      const { row } = group
      const overlap = Math.min(row.x2, title.x2) - Math.max(row.x1, title.x1)
      if (overlap <= 0)
        continue
      const below = title.y1 - row.y2
      const above = row.y1 - title.y2
      const gap = Math.max(below, above, 0)
      if (gap > CAPTION_ATTACH)
        continue
      if (isSub) {
        const isBelow = below >= 0
        if (!subOwner || (isBelow && !subOwner.below) || (isBelow === subOwner.below && gap < subOwner.gap)) {
          subOwner = { group, gap, below: isBelow }
        }
        continue
      }
      if (titleKind && titleKind !== group.kind)
        continue
      if (Math.max(below, above) < -CAPTION_MARGIN)
        continue
      const groupColumn = column(row)
      if (titleColumn !== 'both' && groupColumn !== 'both' && titleColumn !== groupColumn)
        continue
      const narrowerWidth = Math.min(row.x2 - row.x1, title.x2 - title.x1)
      const alignment = overlap / narrowerWidth
      if (alignment < 0.5)
        continue

      // 将栏位和对齐偏差折成页面距离，保留两侧间距的可比性。
      const cost = gap + (1 - alignment) * CAPTION_MARGIN * 2
        + (titleColumn === groupColumn
          ? 0
          : CAPTION_MARGIN)
      if (cost < CAPTION_ATTACH)
        scores[groupIndex][titleIndex] = CAPTION_ATTACH - cost
    }
    if (subOwner)
      includeBounds(subOwner.group.crop, title)
  }

  if (scores.some(row => row.length > 0)) {
    const best = bestCaptionAssignment(scores, titles.length)
    for (const pair of best.pairs) {
      const alternative = bestCaptionAssignment(scores, titles.length, pair)
      if (best.score - alternative.score <= CAPTION_MARGIN)
        continue
      const group = groups[pair.group]
      const title = titles[pair.title]
      group.caption = title
      includeBounds(group.crop, title)
    }
  }

  const regions: Region[] = groups.map(({ crop, kind, caption }) => ({
    x1: Math.max(0, crop.x1 - CROP_PAD_X),
    y1: Math.max(0, crop.y1 - CROP_PAD_Y),
    x2: crop.x2 + CROP_PAD_X,
    y2: Math.min(pageH, crop.y2 + CROP_PAD_Y),
    kind,
    captionText: caption?.text ?? '',
    fallbackTitle: '',
  }))
  return dedupeRegions(regions)
}

/**
 * @description 从 reference_content 区域按文本行首编号拆分参考文献条目。
 * @param pageBoxes 单页版面检测框。
 * @param lines 单页文本层行。
 * @param bands 页面栏带。
 * @returns 按检测框阅读序排列的编号与原文。
 * @remarks 本页有显式方括号编号时忽略缺少编号的裁切片段；无显式编号时按区域序号生成编号。
 */
export function collectReferences(
  pageBoxes: LayoutBox[],
  lines: Line[],
  bands: Band[],
): Array<{ num: string, raw: string }> {
  const rects = pageBoxes.filter(
    det => det.cls === LAYOUT_CLS.referenceContent && det.score >= SCORE_MIN,
  )
  if (!rects.length)
    return []
  const startRe = /^\s*\[(\d{1,3}[a-z]?)\]/
  const pickedByRect = rects.map(rect =>
    lines
      .filter((l) => {
        const cx = (l.x0 + l.x1) / 2
        const cy = (l.yTop + l.yBot) / 2
        return (
          cx >= rect.x1 - 2 && cx <= rect.x2 + 2 && cy >= rect.y1 - 2 && cy <= rect.y2 + 2
        )
      })
      .sort((a, b) => lineBandId(bands, a) - lineBandId(bands, b) || a.yBase - b.yBase || a.x0 - b.x0)
      .map(line => line.text.trim())
      .filter(Boolean),
  )
  const hasExplicitNumbers = pickedByRect.some(picked => picked.some(text => startRe.test(text)))
  const joinLines = (parts: string[]) => {
    let raw = ''
    for (const part of parts) {
      raw += !raw
        ? part
        : raw.endsWith('-')
          ? part
          : ` ${part}`
    }
    return raw
  }
  const out: Array<{ num: string, raw: string }> = []
  for (const picked of pickedByRect) {
    if (hasExplicitNumbers) {
      let num: string | null = null
      let entryLines: string[] = []
      const pushEntry = () => {
        if (!num)
          return
        const raw = joinLines(entryLines)
        if (raw)
          out.push({ num, raw })
      }
      for (const text of picked) {
        const match = startRe.exec(text)
        if (match) {
          pushEntry()
          num = match[1].toLowerCase()
          entryLines = [text]
        }
        else if (num) {
          entryLines.push(text)
        }
      }
      pushEntry()
    }
    else {
      const raw = joinLines(picked)
      if (raw) {
        out.push({
          num: String(out.length + 1),
          raw,
        })
      }
    }
  }
  const unique = new Map<string, { num: string, raw: string }>()
  for (const reference of out) {
    const current = unique.get(reference.num)
    if (!current || reference.raw.length > current.raw.length)
      unique.set(reference.num, reference)
  }
  return [
    ...unique.values(),
  ]
}
