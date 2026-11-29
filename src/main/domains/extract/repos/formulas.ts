import type { FormulaItem, FormulaRegionRect } from '@shared/types'
import type { DbHandle, Json } from '../../../infra/db/client'
import type { FormulaRegion } from '../pipeline/grouping'
import { LAYOUT_MODEL } from '@shared/lib/layoutModel'
// 公式域（formulas，附件关联 attachment_id）。
import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm'
import { newId, nowTs } from '../../../infra/db/client'
import { attachments, formulaRegions, formulas } from '../../../infra/db/drizzle'
import { groupFormulaRegions, groupInlineFormulaRegions } from '../pipeline/grouping'
import * as layoutCache from './layoutCache'

/**
 * @description 清除论文与附件的全部公式结果。
 */
export function clearFormulasFor(handle: DbHandle, paperId: string, attachmentId: string): void {
  handle.db
    .delete(formulas)
    .where(and(eq(formulas.paperId, paperId), eq(formulas.attachmentId, attachmentId)))
    .run()
}

/**
 * @description 清除未保存精确位置的公式结果，保留按需识别结果。
 */
export function clearFormulasWithoutRegion(handle: DbHandle, paperId: string, attachmentId: string): void {
  const ids = handle.db
    .select({ id: formulas.id })
    .from(formulas)
    .leftJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(
      and(
        eq(formulas.paperId, paperId),
        eq(formulas.attachmentId, attachmentId),
        isNull(formulaRegions.formulaId),
      ),
    )
    .all()
    .map(row => row.id)
  if (ids.length)
    handle.db.delete(formulas).where(inArray(formulas.id, ids)).run()
}

/**
 * @description 插入公式识别结果及可选的精确页面位置。
 * @returns 新建或位置相同的公式行 id。
 */
export function insertFormula(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  page: number,
  num: number,
  latex: string,
  region?: FormulaRegionRect,
): string {
  if (region) {
    const existing = findFormulaByRegion(handle, attachmentId, page, region)
    if (existing)
      return existing.id
  }
  const id = newId()
  handle.db.transaction((tx) => {
    tx.insert(formulas)
      .values({
        id,
        paperId,
        attachmentId,
        page,
        num,
        latex,
        createdAt: nowTs(),
      })
      .run()
    if (region)
      tx.insert(formulaRegions).values({ formulaId: id, ...region }).run()
  })
  return id
}

/**
 * @description 查找点击位置命中的已保存展示公式。
 */
export function findFormulaAt(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  page: number,
  x: number,
  y: number,
): FormulaItem | null {
  const row = handle.db
    .select({
      id: formulas.id,
      paperId: formulas.paperId,
      attachmentId: formulas.attachmentId,
      pdfName: attachments.fileName,
      page: formulas.page,
      num: formulas.num,
      latex: formulas.latex,
      x1: formulaRegions.x1,
      y1: formulaRegions.y1,
      x2: formulaRegions.x2,
      y2: formulaRegions.y2,
    })
    .from(formulas)
    .innerJoin(attachments, eq(formulas.attachmentId, attachments.id))
    .innerJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(
      and(
        eq(formulas.paperId, paperId),
        eq(formulas.attachmentId, attachmentId),
        eq(formulas.page, page),
        gte(formulas.num, 0),
        lte(formulaRegions.x1, x),
        gte(formulaRegions.x2, x),
        lte(formulaRegions.y1, y),
        gte(formulaRegions.y2, y),
      ),
    )
    .get()
  return row
    ? {
        id: row.id,
        paperId: row.paperId,
        attachmentId: row.attachmentId,
        pdfName: row.pdfName,
        page: row.page,
        num: row.num,
        latex: row.latex,
        region: {
          x1: row.x1,
          y1: row.y1,
          x2: row.x2,
          y2: row.y2,
        },
      }
    : null
}

/**
 * @description 按主键读取公式及其精确位置。
 */
export function getFormulaById(
  handle: DbHandle,
  paperId: string,
  attachmentId: string,
  id: string,
): FormulaItem | null {
  const row = handle.db
    .select({
      id: formulas.id,
      paperId: formulas.paperId,
      attachmentId: formulas.attachmentId,
      pdfName: attachments.fileName,
      page: formulas.page,
      num: formulas.num,
      latex: formulas.latex,
      x1: formulaRegions.x1,
      y1: formulaRegions.y1,
      x2: formulaRegions.x2,
      y2: formulaRegions.y2,
    })
    .from(formulas)
    .innerJoin(attachments, eq(formulas.attachmentId, attachments.id))
    .leftJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(
      and(
        eq(formulas.id, id),
        eq(formulas.paperId, paperId),
        eq(formulas.attachmentId, attachmentId),
      ),
    )
    .get()
  if (!row)
    return null
  return {
    id: row.id,
    paperId: row.paperId,
    attachmentId: row.attachmentId,
    pdfName: row.pdfName,
    page: row.page,
    num: row.num,
    latex: row.latex,
    region: row.x1 == null
      ? null
      : {
          x1: row.x1,
          y1: row.y1!,
          x2: row.x2!,
          y2: row.y2!,
        },
  }
}

/**
 * @description 列出带精确版面位置的公式，用于全文识别时复用已保存结果。
 */
export function listStoredFormulaRegions(
  handle: DbHandle,
  attachmentId: string,
): Array<{ page: number, num: number, latex: string, kind: 'inline' | 'display', region: FormulaRegionRect }> {
  return handle.db
    .select({
      page: formulas.page,
      num: formulas.num,
      latex: formulas.latex,
      x1: formulaRegions.x1,
      y1: formulaRegions.y1,
      x2: formulaRegions.x2,
      y2: formulaRegions.y2,
    })
    .from(formulas)
    .innerJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(eq(formulas.attachmentId, attachmentId))
    .all()
    .map(row => ({
      page: row.page,
      num: row.num,
      latex: row.latex,
      kind: row.num < 0
        ? 'inline'
        : 'display',
      region: {
        x1: row.x1,
        y1: row.y1,
        x2: row.x2,
        y2: row.y2,
      },
    }))
}

/**
 * @description 列出论文主 PDF 公式；新记录使用落库位置，旧记录从版面缓存还原候选区域。
 * @param handle 主库句柄（公式表）。
 * @param paperId 论文 id。
 * @param local 本机库句柄（版面缓存）。
 */
export function listFormulas(handle: DbHandle, paperId: string, local: DbHandle): Json[] {
  const rows = handle.db
    .select({
      id: formulas.id,
      paperId: formulas.paperId,
      attachmentId: formulas.attachmentId,
      pdfName: attachments.fileName,
      page: formulas.page,
      num: formulas.num,
      latex: formulas.latex,
      x1: formulaRegions.x1,
      y1: formulaRegions.y1,
      x2: formulaRegions.x2,
      y2: formulaRegions.y2,
    })
    .from(formulas)
    .innerJoin(attachments, eq(formulas.attachmentId, attachments.id))
    .leftJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(and(eq(formulas.paperId, paperId), eq(attachments.isMain, 1), gte(formulas.num, 0)))
    .orderBy(formulas.page, formulas.num)
    .all()
  const items = rows.map(row => ({
    id: row.id,
    paperId: row.paperId,
    attachmentId: row.attachmentId,
    pdfName: row.pdfName,
    page: row.page,
    num: row.num,
    latex: row.latex,
    region: row.x1 == null
      ? null
      : ({
          x1: row.x1,
          y1: row.y1!,
          x2: row.x2!,
          y2: row.y2!,
        } satisfies FormulaRegionRect),
  }))
  const itemById = new Map(items.map(item => [item.id, item]))
  const unresolvedByAttachment = new Map<string, typeof rows>()
  for (const row of rows) {
    if (itemById.get(row.id)?.region)
      continue
    const group = unresolvedByAttachment.get(row.attachmentId) ?? []
    group.push(row)
    unresolvedByAttachment.set(row.attachmentId, group)
  }

  for (const [attachmentId, attachmentRows] of unresolvedByAttachment) {
    const lastFormulaPage = Math.max(...attachmentRows.map(row => row.page))
    const candidates: Array<{ page: number, region: FormulaRegionRect }> = []
    let complete = true
    for (let page = 1; page <= lastFormulaPage; page++) {
      const boxes = layoutCache.get(local, attachmentId, LAYOUT_MODEL.id, page)
      if (!boxes) {
        complete = false
        break
      }
      candidates.push(...groupFormulaRegions(boxes).map(region => ({ page, region })))
    }
    if (!complete)
      continue

    const nums = attachmentRows.map(row => row.num).sort((a, b) => a - b)
    const maxNum = nums[nums.length - 1] ?? 0
    const uniqueNums = new Set(nums).size === nums.length
    const hasOrdinalGaps = nums.some((num, index) => num !== index + 1)
    const numsInRange = nums.every(num => Number.isInteger(num) && num >= 1 && num <= candidates.length)
    const numberingIsCertain
      = uniqueNums
        && numsInRange
        && (hasOrdinalGaps || maxNum === candidates.length || attachmentRows.length === candidates.length)
    if (!numberingIsCertain)
      continue

    for (const row of attachmentRows) {
      const candidate = candidates[row.num - 1]
      if (candidate?.page === row.page) {
        const item = itemById.get(row.id)
        if (item)
          item.region = candidate.region
      }
    }
  }
  return items
}

/**
 * @description 列出指定 PDF 的公式和版面位置；旧记录从版面缓存还原区域。
 * @param handle 主库句柄（公式表）。
 * @param attachmentId PDF 附件 id。
 * @param local 本机库句柄（版面缓存）。
 * @returns 按页面与版面位置排序的公式结果。
 */
export function listFormulasForAttachment(
  handle: DbHandle,
  attachmentId: string,
  local: DbHandle,
): Array<{
  id: string
  page: number
  num: number
  latex: string
  region: (FormulaRegion & { kind: 'inline' | 'display' }) | null
}> {
  const rows = handle.db
    .select({
      id: formulas.id,
      page: formulas.page,
      num: formulas.num,
      latex: formulas.latex,
      x1: formulaRegions.x1,
      y1: formulaRegions.y1,
      x2: formulaRegions.x2,
      y2: formulaRegions.y2,
    })
    .from(formulas)
    .leftJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
    .where(eq(formulas.attachmentId, attachmentId))
    .orderBy(formulas.page, formulas.num)
    .all()
  const items = rows.map((row) => {
    const kind: 'inline' | 'display' = row.num < 0
      ? 'inline'
      : 'display'
    return {
      ...row,
      region:
        row.x1 == null
          ? null
          : ({
              x1: row.x1,
              y1: row.y1!,
              x2: row.x2!,
              y2: row.y2!,
              kind,
            } satisfies FormulaRegion & {
              kind: 'inline' | 'display'
            }),
    }
  })
  const unresolved = items.filter(item => !item.region)

  const lastPage = Math.max(0, ...unresolved.map(row => row.page))
  const displayRegions: Array<FormulaRegion & { page: number }> = []
  const inlineRegions: Array<FormulaRegion & { page: number }> = []
  for (let page = 1; page <= lastPage; page++) {
    const boxes = layoutCache.get(local, attachmentId, LAYOUT_MODEL.id, page)
    if (!boxes)
      continue
    displayRegions.push(...groupFormulaRegions(boxes).map(region => ({ ...region, page })))
    inlineRegions.push(...groupInlineFormulaRegions(boxes).map(region => ({ ...region, page })))
  }
  for (const item of unresolved) {
    const candidates = item.num < 0
      ? inlineRegions
      : displayRegions
    const region = candidates[Math.abs(item.num) - 1]
    if (region?.page === item.page) {
      item.region = {
        ...region,
        kind: item.num < 0
          ? 'inline'
          : 'display',
      }
    }
  }
  return items.sort(
    (a, b) =>
      a.page - b.page
      || (a.region?.y1 ?? Number.MAX_SAFE_INTEGER) - (b.region?.y1 ?? Number.MAX_SAFE_INTEGER)
      || a.num - b.num,
  )
}

/**
 * @description 查找指定附件中位置完全相同的公式行。
 */
function findFormulaByRegion(
  handle: DbHandle,
  attachmentId: string,
  page: number,
  region: FormulaRegionRect,
): { id: string } | null {
  return (
    handle.db
      .select({ id: formulas.id })
      .from(formulas)
      .innerJoin(formulaRegions, eq(formulaRegions.formulaId, formulas.id))
      .where(
        and(
          eq(formulas.attachmentId, attachmentId),
          eq(formulas.page, page),
          eq(formulaRegions.x1, region.x1),
          eq(formulaRegions.y1, region.y1),
          eq(formulaRegions.x2, region.x2),
          eq(formulaRegions.y2, region.y2),
        ),
      )
      .get() ?? null
  )
}
