import { randomUUID } from 'node:crypto'
import { ensureTag } from '@main/domains/papers/repos/papers'
import { removeUnusedTag } from '@main/domains/papers/repos/tagPrune'
import { type DbHandle, nowTs } from '@main/infra/db/client'
import { papers, venueEasyScholar, venueEasyScholarFailures, venueEasyScholarMetrics, venues, venueTags } from '@main/infra/db/drizzle'
import { EASY_SCHOLAR_METRICS, type EasyScholarMetric, PLACEHOLDER_VENUE_NAMES } from '@shared/easyScholar'
import { and, eq, notInArray, sql } from 'drizzle-orm'

// 可查询的出处：未删除、不是占位名、仍被未删除论文引用；占位名清单与 isPlaceholderVenue 同源。
const queryableVenue = and(
  eq(venues.deleted, 0),
  sql`lower(trim(${venues.name})) NOT IN (${sql.join(PLACEHOLDER_VENUE_NAMES.map(name => sql`${name}`), sql`, `)})`,
  sql`EXISTS (SELECT 1 FROM papers p WHERE p.venue_id = ${venues.id} AND p.deleted = 0)`,
)

// 仍在继承的指标行：当前值不等于接管值。
const inheritable = sql`${venueEasyScholarMetrics.takenOverValue} IS NOT ${venueEasyScholarMetrics.value}`
const MAX_MISSING_METRIC_FAILURES = 3
const belowMissingMetricFailureLimit = sql`NOT EXISTS (
  SELECT 1 FROM venue_easyscholar_failures f
  WHERE f.venue_id = ${venues.id} AND f.publication_name = ${venues.name}
  GROUP BY f.venue_id, f.publication_name
  HAVING COUNT(*) >= ${MAX_MISSING_METRIC_FAILURES}
)`

/**
 * @description 读取待查询出处的名称和同名成功快照的时间。
 */
export function easyScholarCandidates(handle: DbHandle) {
  return handle.db.select({ id: venues.id, name: venues.name, checkedAt: venueEasyScholar.updatedAt })
    .from(venues)
    .leftJoin(venueEasyScholar, and(eq(venueEasyScholar.venueId, venues.id), eq(venueEasyScholar.publicationName, venues.name)))
    .where(queryableVenue)
    .all()
}

/**
 * @description 读取尚未达到无指标失败门槛的自动查询出处。
 */
export function easyScholarAutomaticCandidates(handle: DbHandle) {
  return handle.db.select({ id: venues.id, name: venues.name, checkedAt: venueEasyScholar.updatedAt })
    .from(venues)
    .leftJoin(venueEasyScholar, and(eq(venueEasyScholar.venueId, venues.id), eq(venueEasyScholar.publicationName, venues.name)))
    .where(and(queryableVenue, belowMissingMetricFailureLimit))
    .all()
}

/**
 * @description 读取尚未存有任一给定指标值的可查询出处。
 * @param handle 文库数据库句柄。
 * @param metrics 需要具备值的指标。
 * @returns 缺少任一给定指标值的出处标识；metrics 为空时返回空数组。
 */
export function easyScholarCandidatesMissing(handle: DbHandle, metrics: readonly EasyScholarMetric[]): string[] {
  if (!metrics.length)
    return []
  return handle.db.select({ id: venues.id })
    .from(venues)
    .where(and(
      queryableVenue,
      belowMissingMetricFailureLimit,
      sql`NOT EXISTS (SELECT 1 FROM venue_easyscholar_metrics m
        WHERE m.venue_id = ${venues.id} AND m.metric IN (${sql.join(metrics.map(metric => sql`${metric}`), sql`, `)}))`,
    ))
    .all()
    .map(({ id }) => id)
}

/**
 * @description 记录当前出处名称的一次无有效指标查询；已有三次记录时不再新增。
 * @param handle 文库数据库句柄。
 * @param venueId 出处标识。
 * @param publicationName 发起查询时的出处名称。
 */
export function recordEasyScholarFailure(handle: DbHandle, venueId: string, publicationName: string): void {
  handle.db.transaction((tx) => {
    const current = tx.select({ name: venues.name })
      .from(venues)
      .where(and(eq(venues.id, venueId), eq(venues.deleted, 0)))
      .get()
    if (current?.name !== publicationName)
      return
    const count = tx.select({ count: sql<number>`COUNT(*)` })
      .from(venueEasyScholarFailures)
      .where(and(
        eq(venueEasyScholarFailures.venueId, venueId),
        eq(venueEasyScholarFailures.publicationName, publicationName),
      ))
      .get()
      ?.count ?? 0
    if (count >= MAX_MISSING_METRIC_FAILURES)
      return
    tx.insert(venueEasyScholarFailures).values({
      id: randomUUID(),
      venueId,
      publicationName,
    }).run()
  })
}

/**
 * @description 读取指定出处的绑定标签及其当前名称对应的查询快照。
 */
export function easyScholarVenue(handle: DbHandle, id: string) {
  const venue = handle.db.select({ name: venues.name, checkedAt: venueEasyScholar.updatedAt })
    .from(venues)
    .leftJoin(venueEasyScholar, and(eq(venueEasyScholar.venueId, venues.id), eq(venueEasyScholar.publicationName, venues.name)))
    .where(and(eq(venues.id, id), eq(venues.deleted, 0)))
    .get()
  if (!venue)
    return undefined
  const values = venue.checkedAt
    ? handle.db.select().from(venueEasyScholarMetrics).where(eq(venueEasyScholarMetrics.venueId, id)).all()
    : []
  const manualTagIds = handle.db.select({ tagId: venueTags.tagId }).from(venueTags).where(eq(venueTags.venueId, id)).all().map(({ tagId }) => tagId)
  const tagIds = new Set(manualTagIds)
  const metrics = Object.entries(EASY_SCHOLAR_METRICS).flatMap(([key, metadata]) => {
    const row = values.find(({ metric }) => metric === key)
    if (row && row.takenOverValue !== row.value)
      tagIds.add(row.tagId)
    return row
      ? [
          { label: metadata.label, value: row.value },
        ]
      : []
  })
  return {
    ...venue,
    metrics,
    tagIds: [...tagIds],
    manualTagIds,
  }
}

/**
 * @description 将同一中科院区号的常见写法规整为相同指标值。
 */
function normalizeValue(metric: EasyScholarMetric, value: string): string {
  if (metric === 'sciUp') {
    const zone = /^([1-4一二三四])\s*区?$/u.exec(value)?.[1]
    if (zone) {
      return `${'1234'.includes(zone)
        ? zone
        : '一二三四'.indexOf(zone) + 1} 区`
    }
  }
  return value
}

/**
 * @description 将出处指标关联到标签树的值节点，并保留同值的用户接管记录。
 * @param handle 文库数据库句柄。
 * @param venueId 出处标识。
 * @param publicationName 查询时的出处名称。
 * @param values EasyScholar 返回的指标值。
 * @param selectedMetrics 当前启用的指标；未选中的快照保持不变。
 * @returns 标签变化涉及的论文标识，没有标签变更时返回 null。
 */
export function saveEasyScholarResult(
  handle: DbHandle,
  venueId: string,
  publicationName: string,
  values: Partial<Record<EasyScholarMetric, string>>,
  selectedMetrics: readonly EasyScholarMetric[],
): string[] | null {
  return handle.db.transaction((tx) => {
    const current = tx.select({ name: venues.name }).from(venues).where(and(eq(venues.id, venueId), eq(venues.deleted, 0))).get()
    if (current?.name !== publicationName)
      return null
    tx.delete(venueEasyScholarFailures).where(and(
      eq(venueEasyScholarFailures.venueId, venueId),
      eq(venueEasyScholarFailures.publicationName, publicationName),
    )).run()
    const saved = tx.select({ name: venueEasyScholar.publicationName }).from(venueEasyScholar).where(eq(venueEasyScholar.venueId, venueId)).get()
    const before = tx.select().from(venueEasyScholarMetrics).where(eq(venueEasyScholarMetrics.venueId, venueId)).all()
    const samePublication = saved?.name === publicationName
    const selected = new Set<string>(selectedMetrics)
    const previous = new Map((samePublication
      ? before
      : []).map(row => [row.metric, row]))
    const updatedAt = nowTs()
    tx.insert(venueEasyScholar).values({ venueId, publicationName, updatedAt }).onConflictDoUpdate({
      target: venueEasyScholar.venueId,
      set: { publicationName, updatedAt },
    }).run()
    const oldIds = new Set(before.filter(row => row.takenOverValue !== row.value).map(row => row.tagId))
    const newIds = new Set<string>()
    const newReferences = new Set<string>()
    for (const metric of Object.keys(EASY_SCHOLAR_METRICS) as EasyScholarMetric[]) {
      if (!selected.has(metric))
        continue
      const rawValue = values[metric]
      if (rawValue === undefined)
        continue
      const value = normalizeValue(metric, rawValue)
      const old = previous.get(metric)
      const sameValue = old?.value === value
      const takenOverValue = sameValue ? old.takenOverValue : null
      let tagId: string
      if (old && takenOverValue === value) {
        tagId = old.tagId
      }
      else {
        const parent = ensureTag(tx, EASY_SCHOLAR_METRICS[metric].label)
        tagId = ensureTag(tx, value.replaceAll('/', '／'), parent.id).id
      }
      newReferences.add(tagId)
      if (takenOverValue !== value)
        newIds.add(tagId)
      tx.insert(venueEasyScholarMetrics).values({
        venueId,
        metric,
        value,
        tagId,
        takenOverValue,
      }).onConflictDoUpdate({
        target: [venueEasyScholarMetrics.venueId, venueEasyScholarMetrics.metric],
        set: { value, tagId, takenOverValue },
        setWhere: sql`venue_easyscholar_metrics.value <> excluded.value
            OR venue_easyscholar_metrics.tag_id <> excluded.tag_id
            OR venue_easyscholar_metrics.taken_over_value IS NOT excluded.taken_over_value`,
      }).run()
    }
    for (const row of before) {
      if (!samePublication || (selected.has(row.metric) && !Object.hasOwn(values, row.metric))) {
        tx.delete(venueEasyScholarMetrics)
          .where(and(eq(venueEasyScholarMetrics.venueId, venueId), eq(venueEasyScholarMetrics.metric, row.metric)))
          .run()
      }
      else if (!selected.has(row.metric)) {
        newReferences.add(row.tagId)
        if (row.takenOverValue !== row.value)
          newIds.add(row.tagId)
      }
    }
    for (const id of oldIds) {
      if (newReferences.has(id))
        continue
      const removed = removeUnusedTag(tx, id)
      if (removed?.parentId)
        removeUnusedTag(tx, removed.parentId)
    }
    if (oldIds.size === newIds.size && [...oldIds].every(id => newIds.has(id)) && saved?.name === publicationName)
      return null
    return tx.select({ id: papers.id }).from(papers).where(and(eq(papers.venueId, venueId), eq(papers.deleted, 0))).all().map(({ id }) => id)
  })
}

/**
 * @description 撤下未选中指标的继承行，并清理因此失去引用的标签。
 * @param handle 文库数据库句柄。
 * @param selectedMetrics 当前启用的指标。
 * @returns 受影响出处的未删除论文标识；没有可撤下的行时返回 null。
 * @remarks 已被用户接管的指标行保留，重新启用该指标时才能继续指向用户的标签而不另建同名标签。
 */
export function removeUnselectedVenueMetrics(
  handle: DbHandle,
  selectedMetrics: readonly EasyScholarMetric[],
): string[] | null {
  return handle.db.transaction((tx) => {
    const removable = and(
      sql`NOT (${inheritable})`,
      selectedMetrics.length
        ? notInArray(venueEasyScholarMetrics.metric, [...selectedMetrics])
        : undefined,
    )
    const paperIds = tx.selectDistinct({ id: papers.id }).from(papers).innerJoin(venueEasyScholarMetrics, eq(venueEasyScholarMetrics.venueId, papers.venueId)).where(and(eq(papers.deleted, 0), removable)).all()
    const tagIds = tx.selectDistinct({ tagId: venueEasyScholarMetrics.tagId }).from(venueEasyScholarMetrics).where(removable).all()
    tx.delete(venueEasyScholarMetrics).where(removable).run()
    for (const { tagId } of tagIds) {
      const removed = removeUnusedTag(tx, tagId)
      if (removed?.parentId)
        removeUnusedTag(tx, removed.parentId)
    }
    return paperIds.length
      ? paperIds.map(({ id }) => id)
      : null
  })
}

/**
 * @description 读取仍由出处指标自动关联的标签标识。
 * @param handle 文库数据库句柄。
 * @returns 未被接管的指标行引用的标签标识，含快照已过期的行。
 */
export function inheritedTagIds(handle: DbHandle): string[] {
  return handle.db.selectDistinct({ tagId: venueEasyScholarMetrics.tagId }).from(venueEasyScholarMetrics).where(inheritable).all().map(({ tagId }) => tagId)
}
