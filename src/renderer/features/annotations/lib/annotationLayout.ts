import { type Rect } from '@renderer/lib/pageGeometry'
import { type Annotation, type AnnotationCardOrder } from '@shared/types'

/**
 * @description 卡片之间的最小纵向距离，单位为 CSS 像素。
 */
export const ANNOTATION_CARD_GAP = 8

/**
 * @description 上一页 gutter 卡片溢入本页页底的深度，单位为 CSS 像素，按栏分列；无溢出为 0。
 */
export interface AnnotationSpill {
  left: number
  right: number
}

/**
 * @description 批注卡片所在的页边栏。
 */
export type AnnotationCardSide = keyof AnnotationCardOrder

/**
 * @description 以页顶为原点的卡片落位与两栏顺序。
 */
interface PageCardLayout {
  order: AnnotationCardOrder
  positions: Map<string, { side: AnnotationCardSide, top: number, height: number }>
}

/**
 * @description 卡片的原文锚点、自然归侧及排布所需的尺寸。
 */
interface Card {
  id: string
  side: AnnotationCardSide
  top: number
  height: number
  flexible: boolean
}

const SIDES = ['left', 'right'] as const

/**
 * @description 该页批注的全部归一化 quads（无段或不属于本页返回空数组）。
 * @remarks ink 段按笔画点集推导包围盒 quad（卡片锚点/引导线用，不做命中判定）。
 */
export function quadsForOf(a: Annotation, pageNumber: number): Rect[] {
  if (!a.segments || !a.segments.length)
    return []
  const rects: Rect[] = []
  for (const s of a.segments) {
    if (s.page !== pageNumber)
      continue
    if (s.points?.length) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const stroke of s.points) {
        for (const [x, y] of stroke) {
          if (x < minX)
            minX = x
          if (y < minY)
            minY = y
          if (x > maxX)
            maxX = x
          if (y > maxY)
            maxY = y
        }
      }
      if (minX <= maxX && minY <= maxY) {
        rects.push({
          x: minX,
          y: minY,
          w: maxX - minX,
          h: maxY - minY,
        })
      }
    }
    else if (s.quads) {
      rects.push(...s.quads)
    }
  }
  return rects
}

/**
 * @description 批注卡归属页：跨页批注只在「第一段所在页」显示卡片，其他页仅联动高亮。
 */
export function firstPageOf(a: Annotation): number | undefined {
  return a.segments && a.segments.length
    ? a.segments[0].page
    : undefined
}

function spansThreeLines(quads: Rect[]): boolean {
  const sorted = quads.map(q => q.y).sort((a, b) => a - b)
  let lineTop = -Infinity
  let lines = 0
  // PDF 选择矩形以相同容差把同一视觉行的多个片段归为一组。
  for (const y of sorted) {
    if (y - lineTop < 0.004)
      continue
    lineTop = y
    if (++lines === 3)
      return true
  }
  return false
}

function byAnchor(a: Card, b: Card): number {
  return a.top - b.top || (a.id < b.id
    ? -1
    : a.id > b.id
      ? 1
      : 0)
}

function placeNearAnchor(anchorTop: number, bottom: number): number {
  return Math.max(anchorTop, bottom + ANNOTATION_CARD_GAP)
}

/** 溢入深度作列底初始值；无溢出回退 -Infinity，保持锚点处放得下就不动的语义。 */
function initialBottomOf(spill: number): number {
  return spill > 0
    ? spill
    : -Infinity
}

function displacement(cards: Card[], spillIn: AnnotationSpill): number {
  const bottom = {
    left: initialBottomOf(spillIn.left),
    right: initialBottomOf(spillIn.right),
  }
  let total = 0
  for (const card of cards) {
    const top = placeNearAnchor(card.top, bottom[card.side])
    bottom[card.side] = top + card.height
    total += top - card.top
  }
  return total
}

/**
 * @description 按已保存顺序落位，或为跨多行的批注试排可减少纵向挤压的栏位。
 * @remarks spillIn 是上一页溢入本页页底的卡片深度，作为各栏初始占位参与落位与试排——
 *          锚点处放得下就不动，与溢入卡尾真碰撞才下推本页卡片。
 *          调用方只传本页有几何的卡片，手动顺序中找不到的 ID 会跳过。
 */
export function layoutAnnotationCards(
  annotations: Annotation[],
  page: number,
  pageHeight: number,
  heights: ReadonlyMap<string, number>,
  manual: AnnotationCardOrder | null,
  spillIn: AnnotationSpill = { left: 0, right: 0 },
): PageCardLayout {
  const cards = annotations.map((annotation): Card => {
    const quads = quadsForOf(annotation, page)
    const minX = Math.min(...quads.map(quad => quad.x))
    const maxX = Math.max(...quads.map(quad => quad.x + quad.w))
    return {
      id: annotation.id,
      side: (minX + maxX) / 2 < 0.5
        ? 'left'
        : 'right',
      top: Math.min(...quads.map(quad => quad.y)) * pageHeight,
      height: heights.get(annotation.id) ?? 44,
      flexible: spansThreeLines(quads),
    }
  }).sort(byAnchor)
  const byId = new Map(cards.map(card => [card.id, card]))
  const columns: Record<AnnotationCardSide, Card[]> = { left: [], right: [] }
  const placed = new Set<string>()
  if (manual) {
    for (const side of SIDES) {
      for (const id of manual[side]) {
        const card = byId.get(id)
        if (!card)
          continue
        columns[side].push(card)
        placed.add(id)
      }
    }
  }
  if (placed.size) {
    for (const side of SIDES) {
      const saved = columns[side]
      const slots = [...saved].sort(byAnchor)
      const column: Card[] = []
      let index = 0
      for (const card of cards) {
        if (card.side !== side || placed.has(card.id))
          continue
        while (index < saved.length && byAnchor(slots[index], card) < 0) {
          column.push(saved[index++])
        }
        column.push(card)
      }
      columns[side] = column.concat(saved.slice(index))
    }
  }
  else {
    let cost = displacement(cards, spillIn)
    if (cost > 0) {
      const candidates = cards.filter(card => card.flexible)
        .sort((a, b) => b.height - a.height || byAnchor(a, b))
      for (const card of candidates) {
        const originalSide = card.side
        card.side = originalSide === 'left'
          ? 'right'
          : 'left'
        const candidateCost = displacement(cards, spillIn)
        if (candidateCost < cost)
          cost = candidateCost
        else card.side = originalSide
        if (cost === 0)
          break
      }
    }
    for (const card of cards) columns[card.side].push(card)
  }

  const positions: PageCardLayout['positions'] = new Map()
  const order: AnnotationCardOrder = { left: [], right: [] }
  for (const side of SIDES) {
    // 手动换序共用列内锚点槽位，使拖到顶部的卡片能真正上移。
    const slotTops = columns[side].map(card => card.top).sort((a, b) => a - b)
    let bottom = initialBottomOf(spillIn[side])
    for (const [index, card] of columns[side].entries()) {
      const top = placeNearAnchor(slotTops[index], bottom)
      positions.set(card.id, { side, top, height: card.height })
      order[side].push(card.id)
      bottom = top + card.height
    }
  }
  return { order, positions }
}
