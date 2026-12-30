/**
 * @description 行 → JSON：camelCase 列映射由 drizzle 表定义承接，此处只留非平凡转换
 * （authors JSON 解析、segments JSON 解析、聚合挂载）。
 */

import { type Json } from '@main/infra/db/client'
import { type annotations, type papers } from '@main/infra/db/drizzle'

/**
 * @description JSON 文本列宽松解析：非字符串或解析失败回落给定默认值（损坏数据降级不抛错）。
 */
export function parseLoose(s: unknown, fb: unknown): unknown {
  if (typeof s !== 'string')
    return fb
  try {
    return JSON.parse(s)
  }
  catch {
    return fb
  }
}

export type PaperRow = typeof papers.$inferSelect
export type AnnotationRow = typeof annotations.$inferSelect

/**
 * @description papers 行 → 展示 JSON：聚合挂载由调用方注入（tagIds/groupIds 一次成型）。
 *  list 模式省略 abstract 与 attachments 两个重字段（整包载荷瘦身），detail 模式全量。
 * @param r 论文数据库行。
 * @param createdAt 论文创建时间（items 行联查所得，papers 表无此列）。
 * @param mode 输出 list 摘要或 detail 完整数据。
 * @param attachments 附件登记行（list 模式传空数组，不进产物）。
 * @param tagIds 论文关联的标签标识。
 * @param groupIds 论文关联的分组标识。
 * @param venueName 由 venueId 解析的展示用刊物名。
 * @param lastReadAt 最近阅读时间。
 */
export function rowToPaper(
  r: PaperRow,
  createdAt: string | null,
  mode: 'list' | 'detail',
  attachments: Json[],
  tagIds: string[],
  groupIds: string[],
  venueName: string | null,
  lastReadAt: string | null = null,
): Json {
  const base: Json = {
    id: r.id,
    title: r.title ?? null,
    titleTranslation: r.titleTranslation ?? '',
    authors: parseLoose(r.authors, []),
    year: r.year ?? null,
    month: r.month ?? null,
    day: r.day ?? null,
    /** 展示用解析名（字典 venueNameMap 注入）；存储引用在 venueId */
    venue: venueName,
    venueId: r.venueId ?? null,
    doi: r.doi ?? null,
    volume: r.volume ?? null,
    issue: r.issue ?? null,
    pages: r.pages ?? null,
    url: r.url ?? null,
    comment: r.comment ?? null,
    progress: r.progress ?? null,
    progressSource: r.progressSource ?? 'auto',
    lastReadAt,
    pinned: r.pinned === 1,
    createdAt: createdAt ?? null,
    tagIds,
    groupIds,
  }
  if (mode === 'detail') {
    base.abstract = r.abstract ?? null
    base.attachments = attachments
  }
  return base
}

/**
 * @description annotations 行 → 展示 JSON（segments JSON 文本列在此解析）。
 */
export function rowToAnnotation(r: AnnotationRow): Json {
  return {
    id: r.id,
    attachmentId: r.attachmentId,
    page: r.page,
    color: r.color ?? null,
    comment: r.comment ?? null,
    segments: parseLoose(r.segments, null),
    kind: r.kind ?? 'highlight',
    style: r.style ?? null,
    createdAt: r.createdAt ?? null,
    updatedAt: r.updatedAt ?? null,
  }
}
