import { type Annotation, type AnnotationSegment } from '@shared/types'

interface ReadingPosition {
  page: number
  minX?: number
  minY?: number
  maxX?: number
}

interface Positioned<T> {
  item: T
  index: number
  position: ReadingPosition
}

interface Column<T> {
  minX: number
  maxX: number
  items: Positioned<T>[]
}

// 归一化页宽中不超过 3% 的横向间隔归入同栏。
const COLUMN_GUTTER = 0.03

/**
 * @description 按页码、栏位与纵坐标排列项目。
 * @param items 待排序的项目。
 * @param positionOf 返回页码与几何边界；无有效几何时只返回页码。
 * @returns 按页面阅读顺序排列的新数组。
 */
function sortItemsByReadingOrder<T>(
  items: readonly T[],
  positionOf: (item: T) => ReadingPosition,
): T[] {
  const byPage = new Map<number, Positioned<T>[]>()
  items.forEach((item, index) => {
    const position = positionOf(item)
    const page = Number.isFinite(position.page)
      ? position.page
      : Number.MAX_SAFE_INTEGER
    const pageItems = byPage.get(page) ?? []
    pageItems.push({ item, index, position })
    byPage.set(page, pageItems)
  })

  const ordered: Positioned<T>[] = []
  const pages = [
    ...byPage.keys(),
  ].sort((a, b) => a - b)
  for (const page of pages) {
    const pageItems = byPage.get(page) ?? []
    const hasBounds = (position: ReadingPosition) =>
      Number.isFinite(position.minX)
      && Number.isFinite(position.minY)
      && Number.isFinite(position.maxX)
    const located = pageItems.filter(entry => hasBounds(entry.position))
    const unlocated = pageItems.filter(entry => !hasBounds(entry.position))
    const columns: Column<T>[] = []

    const byLeftEdge = [...located].sort((a, b) =>
      a.position.minX! - b.position.minX! || a.index - b.index)
    for (const entry of byLeftEdge) {
      const minX = entry.position.minX!
      const maxX = entry.position.maxX!
      const column = columns.find(item => minX <= item.maxX + COLUMN_GUTTER)
      if (column) {
        column.minX = Math.min(column.minX, minX)
        column.maxX = Math.max(column.maxX, maxX)
        column.items.push(entry)
      }
      else {
        columns.push({
          minX,
          maxX,
          items: [entry],
        })
      }
    }

    columns.sort((a, b) => a.minX - b.minX)
    for (const column of columns) {
      column.items.sort((a, b) =>
        a.position.minY! - b.position.minY!
        || a.position.minX! - b.position.minX!
        || a.index - b.index)
      ordered.push(...column.items)
    }
    unlocated.sort((a, b) => a.index - b.index)
    ordered.push(...unlocated)
  }

  return ordered.map(entry => entry.item)
}

/**
 * @description 根据有效矩形计算阅读位置，缺少几何信息时仅保留页码。
 */
function positionOfQuads(page: number, quads: unknown): ReadingPosition {
  const valid: Array<{ x: number, y: number, right: number }> = []
  if (Array.isArray(quads)) {
    for (const candidate of quads) {
      if (typeof candidate !== 'object' || candidate === null)
        continue
      const { x, y, w } = candidate as { x?: unknown, y?: unknown, w?: unknown }
      if (typeof x !== 'number' || !Number.isFinite(x)
        || typeof y !== 'number' || !Number.isFinite(y)
        || typeof w !== 'number' || !Number.isFinite(w)) {
        continue
      }
      const right = x + w
      if (Number.isFinite(right))
        valid.push({ x, y, right })
    }
  }
  if (!valid.length)
    return { page }

  return {
    page,
    minX: Math.min(...valid.map(quad => quad.x)),
    minY: Math.min(...valid.map(quad => quad.y)),
    maxX: Math.max(...valid.map(quad => quad.right)),
  }
}

/**
 * @description 按片段所在页及页面阅读位置排列项目。
 * @param items 每项包含一个单页标注片段。
 * @returns 按页面阅读顺序排列的新数组。
 */
export function sortSegmentsByReadingOrder<T extends { segment: AnnotationSegment }>(items: readonly T[]): T[] {
  return sortItemsByReadingOrder(items, ({ segment }) =>
    positionOfQuads(segment.page, segment.quads))
}

/**
 * @description 按首段所在页及页面阅读位置排列标注。
 * @param annotations 待排列的标注。
 * @returns 按页面阅读顺序排列的新数组。
 * @remarks 同位置及无有效几何的标注按创建时间与 id 排列；跨页标注按首段所在页定位。
 */
export function sortAnnotationsByReadingOrder(annotations: readonly Annotation[]): Annotation[] {
  const byCreation = [...annotations].sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
    || a.id.localeCompare(b.id))

  return sortItemsByReadingOrder(byCreation, (annotation) => {
    const segments = Array.isArray(annotation.segments)
      ? annotation.segments
      : []
    const firstPage = Number.isFinite(segments[0]?.page)
      ? segments[0].page
      : annotation.page
    const page = Number.isFinite(firstPage)
      ? firstPage
      : Number.MAX_SAFE_INTEGER
    const quads: unknown[] = []
    for (const segment of segments) {
      if (segment?.page === page && Array.isArray(segment.quads))
        quads.push(...segment.quads)
    }
    return positionOfQuads(page, quads)
  })
}
