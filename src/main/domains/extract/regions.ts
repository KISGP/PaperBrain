import type { LayoutBox } from '@shared/lib/layoutModel'
import type { AttachRegion, FormulaRegionRect } from '@shared/types'
// 检测框 → 「添加到聊天」候选区域：同族框合并成完整区域（复合图/多行公式被 V3 逐块检出，
// 单框只是局部）。合并启发式对齐提取管线：图/表族垂直间隙 40pt、公式族 18pt，且 x 有重叠才并；表题注会切断表族合并。
import { LAYOUT_CLS } from '@shared/lib/layoutModel'

/**
 * @description 图表族合并的最大垂直间隙（pt，对齐提取管线 ROW_MERGE_GAP）。
 */
const FIGURE_GAP = 40
/**
 * @description 公式行合并的最大垂直间隙（pt，对齐提取管线 FORMULA_LINE_GAP）。
 */
const FORMULA_GAP = 18
/**
 * @description 表题注阻隔判定的纵向容差（pt）。
 */
const CAPTION_MARGIN = 4

/**
 * @description 候选框族：figure=image/chart、table=table、formula=displayFormula（行内公式太碎不做）。
 */
type Family = 'figure' | 'table' | 'formula'

/**
 * @description 版面类别归入候选框族。
 * @param cls 版面类别编号。
 * @returns 所属族；不参与合并的类别返回 null。
 */
function familyOf(cls: number): Family | null {
  if (cls === LAYOUT_CLS.image || cls === LAYOUT_CLS.chart)
    return 'figure'
  if (cls === LAYOUT_CLS.table)
    return 'table'
  if (cls === LAYOUT_CLS.displayFormula)
    return 'formula'
  return null
}

/**
 * @description x 区间是否重叠（相邻贴边也算）。
 */
function xOverlaps(a: FormulaRegionRect, b: FormulaRegionRect): boolean {
  return Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) >= -0.5
}

/**
 * @description 同族框链式合并：按 y 序，与已并区域间隙达标且 x 重叠即并入（并集扩展）；阻隔框可切断合并。
 * @param boxes 同族检测框。
 * @param gapMax 最大垂直间隙（pt）。
 * @param blockers 位于相邻检测框之间时阻止合并的题注框。
 * @returns 合并后的页面矩形。
 */
function mergeFamily(
  boxes: LayoutBox[],
  gapMax: number,
  blockers: LayoutBox[] = [],
): FormulaRegionRect[] {
  const sorted = [...boxes].sort((a, b) => a.y1 - b.y1)
  const out: FormulaRegionRect[] = []
  for (const b of sorted) {
    const last = out[out.length - 1]
    const blocked
      = last
        && blockers.some(
          box =>
            box.y1 >= last.y2 - CAPTION_MARGIN
            && box.y2 <= b.y1 + CAPTION_MARGIN
            && Math.min(box.x2, Math.max(last.x2, b.x2)) - Math.max(box.x1, Math.min(last.x1, b.x1)) > 0,
        )
    if (last && !blocked && b.y1 - last.y2 <= gapMax && xOverlaps(last, b)) {
      last.x1 = Math.min(last.x1, b.x1)
      last.y1 = Math.min(last.y1, b.y1)
      last.x2 = Math.max(last.x2, b.x2)
      last.y2 = Math.max(last.y2, b.y2)
    }
    else {
      out.push({
        x1: b.x1,
        y1: b.y1,
        x2: b.x2,
        y2: b.y2,
      })
    }
  }
  return out
}

const KIND_NAME = { figure: '图', table: '表', formula: '公式' } as const

/**
 * @description 单页检测框 → 候选区域：同族合并 + 页内按 kind 独立编号（y 序，1 起）。
 */
export function mergeAttachRegions(boxes: LayoutBox[], page: number): AttachRegion[] {
  const byFamily = new Map<Family, LayoutBox[]>()
  for (const box of boxes) {
    const f = familyOf(box.cls)
    if (!f)
      continue
    const arr = byFamily.get(f)
    if (arr)
      arr.push(box)
    else byFamily.set(f, [box])
  }
  const out: AttachRegion[] = []
  for (const family of ['figure', 'table', 'formula'] as const) {
    const boxesOf = byFamily.get(family)
    if (!boxesOf?.length)
      continue
    const blockers
      = family === 'table'
        ? boxes.filter(box => box.cls === LAYOUT_CLS.figureTitle || box.cls === LAYOUT_CLS.visionFootnote)
        : []
    const rects = mergeFamily(boxesOf, family === 'formula'
      ? FORMULA_GAP
      : FIGURE_GAP, blockers)
    rects.forEach((rect, i) => {
      out.push({ kind: family, rect, label: `${KIND_NAME[family]} ${i + 1} · 第 ${page} 页` })
    })
  }
  // 页面自上而下排序（同类编号已含次序，混合时按位置呈现）
  out.sort((a, b) => a.rect.y1 - b.rect.y1)
  return out
}
