/**
 * @description 标注域（annotations，segments 唯一几何）与阅读记录域（reading_trace，论文级证据与最后阅读时间）。
 */

import { type DbHandle, type Json, newId, nowTs } from '@main/infra/db/client'
import { annotationCardLayouts, annotations, attachments, readingTrace } from '@main/infra/db/drizzle'
import { parseLoose, rowToAnnotation } from '@main/infra/db/mappers'
import { bumpPapersVersion } from '@main/infra/papersVersion'
import { isRecord } from '@main/infra/records'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { sortSegmentsByReadingOrder } from '@shared/lib/readingOrder'
import { type AnnotationCardOrder, type AnnotationSegment } from '@shared/types'
import { and, eq } from 'drizzle-orm'
import log from 'electron-log/main'

/**
 * @description 该附件的全部标注（按页与创建时间升序）。
 */
export function listAnnotations(handle: DbHandle, attachmentId: string): Json[] {
  return handle.db
    .select()
    .from(annotations)
    .where(eq(annotations.attachmentId, attachmentId))
    .orderBy(annotations.page, annotations.createdAt)
    .all()
    .map(r => rowToAnnotation(r))
}

/**
 * @description 按标注 id 取行；不存在返回 null。
 */
export function getAnnotation(handle: DbHandle, id: string): Json | null {
  const r = handle.db.select().from(annotations).where(eq(annotations.id, id)).get()
  return r
    ? rowToAnnotation(r)
    : null
}

/**
 * @description 新建标注行：page 取首段所在页，kind/style 未知值回落缺省（highlight / 直线）。
 * @remarks segments 必填且非空（唯一几何来源；ink 段几何在 points）；id 可由调用方指定。
 */
export function insertAnnotation(handle: DbHandle, a: Json): Json {
  const attachmentId = String(a.attachmentId ?? '')
  if (!attachmentId)
    throw new Error('attachmentId 必填')
  const segs = Array.isArray(a.segments)
    ? a.segments
    : []
  if (!segs.length)
    throw new Error('segments 必填')
  const id = typeof a.id === 'string' && a.id
    ? a.id
    : newId()
  const page = Number((segs[0] as Json).page) || 0
  const color = String(a.color ?? '#f5c542')
  const comment = String(a.comment ?? '')
  // kind：highlight（默认）| underline | ink | text；style：NULL=直线 | squiggly（ink 无 style）
  const kind = a.kind === 'underline' || a.kind === 'ink' || a.kind === 'text'
    ? a.kind
    : 'highlight'
  const style = a.style === 'squiggly'
    ? 'squiggly'
    : a.style === 'straight'
      ? 'straight'
      : null
  const now = nowTs()
  handle.db
    .insert(annotations)
    .values({
      id,
      attachmentId,
      page,
      color,
      comment,
      segments: JSON.stringify(segs),
      kind,
      style,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return {
    id,
    attachmentId,
    page,
    color,
    comment,
    segments: segs,
    kind,
    style,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * @description 按 patch 指定键更新标注字段并返回最新行；不存在的 id 返回 null。
 * @remarks 每个 patch 键独立一条 update；segments 可置 null（删除几何）；kind/style 非法值回落缺省。
 */
export function updateAnnotation(handle: DbHandle, id: string, patch: Json): Json | null {
  const now = nowTs()
  if ('comment' in patch) {
    handle.db
      .update(annotations)
      .set({
        comment: String(patch.comment ?? ''),
        updatedAt: now,
      })
      .where(eq(annotations.id, id))
      .run()
  }
  if ('color' in patch) {
    handle.db
      .update(annotations)
      .set({
        color: String(patch.color ?? '#f5c542'),
        updatedAt: now,
      })
      .where(eq(annotations.id, id))
      .run()
  }
  if ('segments' in patch) {
    const s = patch.segments == null
      ? null
      : JSON.stringify(patch.segments)
    handle.db
      .update(annotations)
      .set({ segments: s, updatedAt: now })
      .where(eq(annotations.id, id))
      .run()
  }
  if ('kind' in patch) {
    const k = patch.kind === 'underline' || patch.kind === 'ink' || patch.kind === 'text'
      ? patch.kind
      : 'highlight'
    handle.db
      .update(annotations)
      .set({ kind: k, updatedAt: now })
      .where(eq(annotations.id, id))
      .run()
  }
  if ('style' in patch) {
    const s
      = patch.style === 'squiggly'
        ? 'squiggly'
        : patch.style === 'straight'
          ? 'straight'
          : null
    handle.db
      .update(annotations)
      .set({ style: s, updatedAt: now })
      .where(eq(annotations.id, id))
      .run()
  }
  return getAnnotation(handle, id)
}

/**
 * @description 删除标注行；目标不存在返回 false。
 */
export function deleteAnnotation(handle: DbHandle, id: string): boolean {
  return handle.db.delete(annotations).where(eq(annotations.id, id)).run().changes > 0
}

/**
 * @description 在同一事务中重读原批注、写入合并结果并删除原行。每条评论按首个片段的阅读位置收录一次。
 */
export function mergeAnnotations(handle: DbHandle, attachmentId: string, ids: string[]): Json {
  if (ids.length < 2 || new Set(ids).size !== ids.length)
    throw new Error('请选择至少两条不同的批注')
  return handle.db.transaction(() => {
    const rows = ids.map((id) => {
      const row = getAnnotation(handle, id)
      if (!row || row.attachmentId !== attachmentId || (row.kind !== 'highlight' && row.kind !== 'underline'))
        throw new Error('批注不存在或无法合并')
      if (!Array.isArray(row.segments) || !row.segments.length
        || row.segments.some((segment: unknown) => !isRecord(segment) || !Number.isInteger(segment.page))) {
        throw new Error('批注片段无效')
      }
      return { row, segments: row.segments as AnnotationSegment[] }
    })
    const ordered = sortSegmentsByReadingOrder(rows.flatMap(({ row, segments }) =>
      segments.map(segment => ({ row, segment }))))
    const comments = new Set(ordered.map(item => item.row))
    const first = rows[0].row
    const merged = insertAnnotation(handle, {
      attachmentId,
      color: first.color || DEFAULT_ANN_COLOR,
      kind: first.kind,
      style: first.style,
      segments: ordered.map(item => item.segment),
      comment: Array.from(comments, row => row.comment).filter(Boolean).join('\n\n'),
    })
    for (const id of ids) {
      if (!deleteAnnotation(handle, id))
        throw new Error('原批注已变化，无法合并')
    }
    return merged
  })
}

/**
 * @description 校验两栏顺序的形状及批注 ID 的唯一性。
 * @remarks 空布局用 null 表示恢复自动排布。
 */
export function parseAnnotationCardOrder(value: unknown): AnnotationCardOrder | null {
  if (value === null)
    return null
  if (!value || typeof value !== 'object' || !('left' in value) || !('right' in value)) {
    throw new Error('批注卡片排布格式无效')
  }
  const { left, right } = value
  if (!isAnnotationIdList(left) || !isAnnotationIdList(right)) {
    throw new Error('批注卡片排布包含无效的批注 ID')
  }
  const ids = [
    ...left,
    ...right,
  ]
  if (ids.length === 0 || new Set(ids).size !== ids.length) {
    throw new Error('批注卡片排布为空或包含重复批注')
  }
  return { left, right }
}

/**
 * @description 校验卡片顺序数组的 ID 项。
 */
function isAnnotationIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && id.length > 0)
}

/**
 * @description 读取持久化排布，无法解析时回退到自动排布。
 */
function readCardOrder(row: typeof annotationCardLayouts.$inferSelect): AnnotationCardOrder | null {
  try {
    const order = parseAnnotationCardOrder(JSON.parse(row.cardOrder))
    if (!order)
      throw new Error('持久化的卡片排布为空')
    return order
  }
  catch (error) {
    log.scope('annotations').warn('批注卡片排布无法读取', row.attachmentId, row.page, error)
    return null
  }
}

/**
 * @description 读取 PDF 附件各页的手动卡片顺序。
 */
export function listAnnotationCardLayouts(handle: DbHandle, attachmentId: string): Record<number, AnnotationCardOrder> {
  const layouts: Record<number, AnnotationCardOrder> = {}
  const rows = handle.db.select().from(annotationCardLayouts).where(eq(annotationCardLayouts.attachmentId, attachmentId)).all()
  for (const row of rows) {
    const order = readCardOrder(row)
    if (order)
      layouts[row.page] = order
  }
  return layouts
}

/**
 * @description 仅在页内排布仍与读取值一致时提交两栏顺序或删除排布。
 * @remarks 两栏在同一条记录内更新，批注内容独立保存。
 */
export function saveAnnotationCardLayout(
  handle: DbHandle,
  attachmentId: string,
  page: number,
  expected: AnnotationCardOrder | null,
  order: AnnotationCardOrder | null,
): void {
  handle.db.transaction((tx) => {
    const where = and(eq(annotationCardLayouts.attachmentId, attachmentId), eq(annotationCardLayouts.page, page))
    const row = tx.select().from(annotationCardLayouts).where(where).get()
    const current = row
      ? readCardOrder(row)
      : null
    if (JSON.stringify(current) !== JSON.stringify(expected)) {
      throw new Error('本页批注排布已更新，请重试')
    }
    if (order === null) {
      tx.delete(annotationCardLayouts).where(where).run()
      return
    }
    const pageIds = new Set(tx.select({ id: annotations.id }).from(annotations).where(and(eq(annotations.attachmentId, attachmentId), eq(annotations.page, page))).all().map(annotation => annotation.id))
    if ([
      ...order.left,
      ...order.right,
    ].some(id => !pageIds.has(id))) {
      throw new Error('本页批注已更新，请重试')
    }
    const cardOrder = JSON.stringify(order)
    tx.insert(annotationCardLayouts).values({ attachmentId, page, cardOrder }).onConflictDoUpdate({
      target: [annotationCardLayouts.attachmentId, annotationCardLayouts.page],
      set: { cardOrder },
    }).run()
  })
}

/* ---------- 阅读进度 ---------- */

/**
 * @description 读阅读进度 trace JSON；无行返回 null。
 */
export function getReadingTrace(handle: DbHandle, paperId: string): Json | null {
  const r = handle.db
    .select({ trace: readingTrace.trace })
    .from(readingTrace)
    .where(eq(readingTrace.itemId, paperId))
    .get()
  if (!r)
    return null
  return parseLoose(r.trace, {}) as Json
}

/**
 * @description 写阅读进度 trace JSON（itemId 冲突时覆盖）。
 */
export function saveReadingTrace(handle: DbHandle, paperId: string, trace: Json): void {
  const serialized = JSON.stringify(trace)
  handle.db
    .insert(readingTrace)
    .values({ itemId: paperId, trace: serialized })
    .onConflictDoUpdate({
      target: readingTrace.itemId,
      set: { trace: serialized },
    })
    .run()
}

/**
 * @description 记录论文最近一次阅读器激活时间，并使排序缓存失效。
 * @param handle 当前文库数据库句柄。
 * @param paperId 论文标识。
 * @returns 本次记录的毫秒时间戳字符串。
 */
export function markLastReadAt(handle: DbHandle, paperId: string): string {
  const lastReadAt = nowTs()
  handle.db
    .insert(readingTrace)
    .values({ itemId: paperId, lastReadAt })
    .onConflictDoUpdate({
      target: readingTrace.itemId,
      set: { lastReadAt },
    })
    .run()
  bumpPapersVersion()
  return lastReadAt
}

/**
 * @description 该条目全部附件的标注分布页（去重升序；标注证据从 annotations 表现算，不进 trace）。
 */
export function annotatedPagesOf(handle: DbHandle, paperId: string): number[] {
  return handle.db
    .selectDistinct({ page: annotations.page })
    .from(annotations)
    .innerJoin(attachments, eq(annotations.attachmentId, attachments.id))
    .where(eq(attachments.itemId, paperId))
    .orderBy(annotations.page)
    .all()
    .map(r => r.page)
}
