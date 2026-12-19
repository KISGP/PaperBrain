/**
 * @description 条目域（items + papers 同事务双行）与标签字典域；论文详情行内联 attachments 域的附件行。
 */

import { attachmentsOf } from '@main/domains/attachments'
import { groupIdsOf } from '@main/domains/papers/repos/groups'
import { pruneZeroRefTags } from '@main/domains/papers/repos/tagPrune'
import { ensureVenue, venueNameMap } from '@main/domains/papers/repos/venues'
import { type DbHandle, type Json, newId, nowTs, type Tx } from '@main/infra/db/client'
import {
  groups,
  itemGroups,
  items,
  itemTags,
  papers,
  paperTagMemberships,
  readingTrace,
  tags,
  venueEasyScholar,
  venueEasyScholarMetrics,
  venues,
  venueTags,
} from '@main/infra/db/drizzle'
import { parseLoose, rowToPaper } from '@main/infra/db/mappers'
import { bumpPapersVersion, papersVersion } from '@main/infra/papersVersion'
import { isRecord } from '@main/infra/records'
import { normalizeDoi } from '@shared/arxiv/domain'
import { type VenueTagChange } from '@shared/easyScholar'
import { parseTimestampMs } from '@shared/lib/paperOrder'
import { isHexColor } from '@shared/lib/tagColor'
import { type Paper, type PaperPatch, type PaperSortKey } from '@shared/types'
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import log from 'electron-log/main'

// 标签子树计数向上展开的层数上限。
const MAX_TAG_DEPTH = 64

/**
 * @description 分页论文精简清单（agent 工具面）：主行精简字段 + 标签/分组展示名一次成型。
 * @param handle 数据库句柄。
 * @param offset 偏移（按条目创建时间升序）。
 * @param limit 页大小。
 * @returns rows 与 hasMore（多取一行判定，翻页由调用方 offset 推进）。
 */
export function listPapersBrief(handle: DbHandle, offset: number, limit: number): { rows: Json[], hasMore: boolean } {
  const rows = handle.db
    .select({
      id: papers.id,
      title: papers.title,
      authors: papers.authors,
      year: papers.year,
      createdAt: items.createdAt,
    })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .where(eq(items.type, 'paper'))
    .orderBy(items.createdAt)
    .offset(offset)
    .limit(limit + 1)
    .all()
  const hasMore = rows.length > limit
  const page = hasMore
    ? rows.slice(0, limit)
    : rows
  const ids = page.map(r => r.id)
  const tagNames = new Map<string, string[]>()
  if (ids.length) {
    for (const t of handle.db
      .select({ itemId: paperTagMemberships.itemId, name: tags.name })
      .from(paperTagMemberships)
      .innerJoin(tags, eq(paperTagMemberships.tagId, tags.id))
      .where(inArray(paperTagMemberships.itemId, ids))
      .all()) {
      const arr = tagNames.get(t.itemId)
      if (arr)
        arr.push(t.name)
      else tagNames.set(t.itemId, [t.name])
    }
  }
  const groupNames = new Map<string, string[]>()
  if (ids.length) {
    for (const g of handle.db
      .select({ itemId: itemGroups.itemId, name: groups.name })
      .from(itemGroups)
      .innerJoin(groups, eq(itemGroups.groupId, groups.id))
      .where(inArray(itemGroups.itemId, ids))
      .all()) {
      const arr = groupNames.get(g.itemId)
      if (arr)
        arr.push(g.name)
      else groupNames.set(g.itemId, [g.name])
    }
  }
  return {
    hasMore,
    rows: page.map(r => ({
      id: r.id,
      title: r.title ?? '',
      authors: parseLoose(r.authors, []),
      year: r.year,
      createdAt: r.createdAt,
      tags: tagNames.get(r.id) ?? [],
      groups: groupNames.get(r.id) ?? [],
    })),
  }
}

/**
 * @description 单篇论文完整行（含摘要/附件/标签/分组/venue 展示名）；不存在返回 null。
 */
export function getPaper(handle: DbHandle, id: string): Json | null {
  const r = handle.db
    .select({ paper: papers, createdAt: items.createdAt, lastReadAt: readingTrace.lastReadAt })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .leftJoin(readingTrace, eq(papers.id, readingTrace.itemId))
    .where(eq(papers.id, id))
    .get()
  if (!r)
    return null
  const names = venueNameMap(handle)
  const view = rowToPaper(
    r.paper,
    r.createdAt ?? null,
    'detail',
    attachmentsOf(handle, r.paper.id),
    tagIdsOf(handle, r.paper.id),
    groupIdsOf(handle, r.paper.id),
    r.paper.venueId
      ? names.get(r.paper.venueId) ?? null
      : null,
    r.lastReadAt ?? null,
  )
  return {
    ...view,
    editableTagIds: userTagIdsOf(handle, id),
  }
}

/**
 * @description 读取论文 BibTeX 文本。
 * @param handle 数据库句柄。
 * @param id 论文 id。
 * @returns 已缓存的引用和补抓所需的 DOI、URL；论文不存在时为 undefined。
 */
export function getPaperBibtex(handle: DbHandle, id: string) {
  return handle.db.select({ bibtex: papers.bibtex, doi: papers.doi, url: papers.url })
    .from(papers)
    .where(eq(papers.id, id))
    .get()
}

/**
 * @description 写入论文 BibTeX 文本（联网获取成功后落库）。
 * @param handle 数据库句柄。
 * @param id 论文 id。
 * @param bibtex BibTeX 文本。
 */
export function setPaperBibtex(handle: DbHandle, id: string, bibtex: string): void {
  handle.db.update(papers).set({ bibtex }).where(eq(papers.id, id)).run()
}

/**
 * @description 读取条目可见的标签标识。
 */
function tagIdsOf(handle: DbHandle, itemId: string): string[] {
  return handle.db
    .select({ tagId: paperTagMemberships.tagId })
    .from(paperTagMemberships)
    .where(eq(paperTagMemberships.itemId, itemId))
    .orderBy(sql`${paperTagMemberships.manualOrder} ASC NULLS LAST`, paperTagMemberships.tagId)
    .all()
    .map(r => r.tagId)
}

/**
 * @description 读取用户可编辑的条目标签标识。
 */
export function userTagIdsOf(handle: DbHandle, itemId: string): string[] {
  return handle.db
    .select({ tagId: itemTags.tagId })
    .from(itemTags)
    .where(eq(itemTags.itemId, itemId))
    .orderBy(sql`rowid`)
    .all()
    .map(r => r.tagId)
}

/**
 * @description 读取全部条目的可见标签关联。
 */
function itemTagsOfAll(handle: DbHandle): Array<{ itemId: string, tagId: string }> {
  return handle.db
    .select({ itemId: paperTagMemberships.itemId, tagId: paperTagMemberships.tagId })
    .from(paperTagMemberships)
    .orderBy(sql`${paperTagMemberships.manualOrder} ASC NULLS LAST`, paperTagMemberships.tagId)
    .all()
}

/**
 * @description 把同一标签批量挂到给定条目（已挂的跳过）。
 * @param handle 数据库句柄。
 * @param tagId 标签 id。
 * @param itemIds 目标条目 id。
 * @returns 新增挂载行数。
 * @remarks 标签 id 不存在时外键抛错；写后递增数据版本（计数与标签列排序受影响）。
 */
export function attachTagToItems(handle: DbHandle, tagId: string, itemIds: string[]): number {
  if (!itemIds.length)
    return 0
  let added = 0
  handle.db.transaction((tx) => {
    for (let i = 0; i < itemIds.length; i += 400) {
      const chunk = itemIds.slice(i, i + 400)
      added += tx
        .insert(itemTags)
        .values(chunk.map(itemId => ({ itemId, tagId })))
        .onConflictDoNothing()
        .run()
        .changes
    }
  })
  bumpPapersVersion()
  return added
}

/**
 * @description 附件监听只需条目标识，无需排序或读取论文内容。
 */
export function paperIds(handle: DbHandle): string[] {
  return handle.db.select({ id: papers.id })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .where(eq(items.type, 'paper'))
    .all()
    .map(row => row.id)
}

/**
 * @description 只读取指定排序列和主键，保留创建时间升序作为稳定排序的并列次序。
 */
export function paperSortRows(handle: DbHandle, key: PaperSortKey, text: string | null): Paper[] {
  const needle = text?.trim().toLowerCase()
  const query = handle.db.select({
    id: papers.id,
    createdAt: items.createdAt,
    ...key === 'title' && { title: papers.title },
    ...key === 'authors' && { authors: papers.authors },
    ...key === 'year' && { year: papers.year, month: papers.month, day: papers.day },
    ...key === 'venue' && { venue: venues.name },
    ...key === 'lastReadAt' && { lastReadAt: readingTrace.lastReadAt },
  }).from(papers).innerJoin(items, eq(papers.id, items.id))
  if (key === 'venue')
    query.leftJoin(venues, eq(venues.id, papers.venueId))
  if (key === 'lastReadAt')
    query.leftJoin(readingTrace, eq(readingTrace.itemId, papers.id))
  const rows = query.where(and(
    eq(items.type, 'paper'),
    needle
      ? sql`(instr(lower(${papers.title}), ${needle}) > 0 OR instr(lower(${papers.authors}), ${needle}) > 0)`
      : undefined,
  )).orderBy(items.createdAt).all() as Paper[]
  if (key === 'authors') {
    for (const row of rows)
      row.authors = parseLoose(row.authors, []) as string[]
  }
  if (key === 'tags') {
    const byId = new Map(rows.map(row => [row.id, row]))
    for (const { itemId, tagId } of itemTagsOfAll(handle)) {
      const row = byId.get(itemId)
      if (row)
        (row.tagIds ??= []).push(tagId)
    }
  }
  return rows
}

const activityOrder = new WeakMap<DbHandle, { version: number, ids: string[] }>()

/**
 * @description 全库论文 id 按最近活动时间降序；活动时间并列时按条目创建时间降序。
 * @param handle 数据库句柄。
 * @param text 子串（大小写不敏感，% 与 _ 按字面匹配）。
 * @param referenceSearch 论文引用候选匹配标题时忽略空白。
 * @returns 按添加或最后阅读活动排列的论文 id 数组。
 */
export function paperIdsByActivity(handle: DbHandle, text?: string | null, referenceSearch = false): string[] {
  const version = papersVersion()
  let order = activityOrder.get(handle)
  if (order?.version !== version) {
    order = {
      version,
      ids: sortedActivityIds(handle),
    }
    activityOrder.set(handle, order)
  }
  const needle = text?.trim().toLowerCase()
  if (!needle)
    return order.ids
  const titleMatch = referenceSearch
    ? sql`instr(replace(paper_title_key(${papers.title}), ' ', ''), paper_title_key(${text})) > 0`
    : sql`instr(lower(${papers.title}), ${needle}) > 0`
  const matches = handle.db.select({ id: papers.id }).from(papers).where(sql`${titleMatch} OR instr(lower(${papers.authors}), ${needle}) > 0`).all()
  const ids = new Set(matches.map(row => row.id))
  return order.ids.filter(id => ids.has(id))
}

/**
 * @description 同一文库版本的不同搜索词复用活动顺序，避免每次输入都排序。
 */
function sortedActivityIds(handle: DbHandle): string[] {
  const rows = handle.db
    .select({ id: papers.id, createdAt: items.createdAt, lastReadAt: readingTrace.lastReadAt })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .leftJoin(readingTrace, eq(papers.id, readingTrace.itemId))
    .where(eq(items.type, 'paper'))
    .orderBy(desc(items.createdAt))
    .all()
  rows.sort((a, b) => {
    const aCreatedAt = parseTimestampMs(a.createdAt)
    const bCreatedAt = parseTimestampMs(b.createdAt)
    const aReadAt = parseTimestampMs(a.lastReadAt)
    const bReadAt = parseTimestampMs(b.lastReadAt)
    const aActivityAt = aCreatedAt == null
      ? aReadAt
      : aReadAt == null
        ? aCreatedAt
        : Math.max(aCreatedAt, aReadAt)
    const bActivityAt = bCreatedAt == null
      ? bReadAt
      : bReadAt == null
        ? bCreatedAt
        : Math.max(bCreatedAt, bReadAt)
    if (aActivityAt !== bActivityAt) {
      if (aActivityAt == null)
        return 1
      if (bActivityAt == null)
        return -1
      return bActivityAt - aActivityAt
    }
    if (aCreatedAt === bCreatedAt)
      return 0
    if (aCreatedAt == null)
      return 1
    if (bCreatedAt == null)
      return -1
    return bCreatedAt - aCreatedAt
  })
  return rows.map(row => row.id)
}

/**
 * @description 返回全部置顶论文 id。
 * @param handle 数据库句柄。
 * @returns 置顶论文 id 数组。
 */
export function pinnedPaperIds(handle: DbHandle): string[] {
  return handle.db
    .select({ id: papers.id })
    .from(papers)
    .where(eq(papers.pinned, 1))
    .all()
    .map(row => row.id)
}

/**
 * @description 按给定 id 顺序取列表行（标签/分组/来源展示名一次成型）；缺失 id 跳过。
 * @param handle 数据库句柄。
 * @param ids 目标 id，返回顺序与之一致（窗口区段）。
 * @returns 列表行数组（不含摘要与附件）。
 */
export function papersByIds(handle: DbHandle, ids: string[]): Json[] {
  if (!ids.length)
    return []
  const names = venueNameMap(handle)
  const rows = handle.db
    .select({ paper: papers, createdAt: items.createdAt, lastReadAt: readingTrace.lastReadAt })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .leftJoin(readingTrace, eq(papers.id, readingTrace.itemId))
    .where(inArray(papers.id, ids))
    .all()
  const byId = new Map(rows.map(r => [r.paper.id, r] as const))
  const tagsByItem = new Map<string, string[]>()
  for (const t of handle.db
    .select({ itemId: paperTagMemberships.itemId, tagId: paperTagMemberships.tagId })
    .from(paperTagMemberships)
    .where(inArray(paperTagMemberships.itemId, ids))
    .orderBy(sql`${paperTagMemberships.manualOrder} ASC NULLS LAST`, paperTagMemberships.tagId)
    .all()) {
    const arr = tagsByItem.get(t.itemId)
    if (arr)
      arr.push(t.tagId)
    else tagsByItem.set(t.itemId, [t.tagId])
  }
  const groupsByItem = new Map<string, string[]>()
  for (const g of handle.db
    .select({ itemId: itemGroups.itemId, groupId: itemGroups.groupId })
    .from(itemGroups)
    .where(inArray(itemGroups.itemId, ids))
    .orderBy(sql`rowid`)
    .all()) {
    const arr = groupsByItem.get(g.itemId)
    if (arr)
      arr.push(g.groupId)
    else groupsByItem.set(g.itemId, [g.groupId])
  }
  const out: Json[] = []
  for (const id of ids) {
    const r = byId.get(id)
    if (!r)
      continue
    out.push(
      rowToPaper(
        r.paper,
        r.createdAt ?? null,
        'list',
        [],
        tagsByItem.get(id) ?? [],
        groupsByItem.get(id) ?? [],
        r.paper.venueId
          ? names.get(r.paper.venueId) ?? null
          : null,
        r.lastReadAt ?? null,
      ),
    )
  }
  return out
}

/**
 * @description 按最后阅读时间倒序读取最近访问的论文，并保留列表行所需的标签、分组与出处字段。
 * @param handle 数据库句柄。
 * @param limit 返回条数上限。
 * @returns 最近阅读的论文列表。
 */
export function recentReadPapers(handle: DbHandle, limit: number): Paper[] {
  const ids = handle.db
    .select({ id: papers.id })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .innerJoin(readingTrace, eq(readingTrace.itemId, papers.id))
    .where(and(
      eq(items.type, 'paper'),
      isNotNull(readingTrace.lastReadAt),
    ))
    .orderBy(desc(readingTrace.lastReadAt), desc(items.createdAt), desc(papers.id))
    .limit(limit)
    .all()
    .map(row => row.id)
  return papersByIds(handle, ids) as unknown as Paper[]
}

const countsByLibrary = new WeakMap<DbHandle, { version: number, counts: ReturnType<typeof membershipCounts> }>()

/**
 * @description 分组与标签的成员计数：分组为直接成员数，标签为整棵子树内的去重论文数。
 * @param handle 数据库句柄。
 * @returns 分组 id → 成员数、标签 id → 子树去重论文数。
 */
export function membershipCounts(handle: DbHandle): {
  groupCounts: Record<string, number>
  tagCounts: Record<string, number>
  tagDirectCounts: Record<string, number>
} {
  const version = papersVersion()
  const cached = countsByLibrary.get(handle)
  if (cached?.version === version)
    return cached.counts
  const groupCounts: Record<string, number> = {}
  for (const r of handle.db.all<{ id: string, n: number }>(sql`
    SELECT g.group_id AS id, count(*) AS n
    FROM item_groups g JOIN items i ON i.id = g.item_id AND i.type = 'paper'
    GROUP BY g.group_id
  `))
    groupCounts[r.id] = Number(r.n)
  const tagCounts: Record<string, number> = {}
  const tagDirectCounts: Record<string, number> = {}
  // UNION ALL 不去重，深度上限保证标签树出现环时递归仍然终止；标签树的实际深度远低于该上限。
  for (const r of handle.db.all<{ id: string, direct: number, n: number }>(sql`
    WITH RECURSIVE up(tag_id, item_id, depth) AS (
      SELECT it.tag_id, it.item_id, 0
      FROM effective_paper_tag_memberships it JOIN items i ON i.id = it.item_id AND i.type = 'paper'
      UNION ALL
      SELECT t.parent_id, up.item_id, up.depth + 1 FROM tags t JOIN up ON t.id = up.tag_id
      WHERE t.parent_id IS NOT NULL AND up.depth < ${MAX_TAG_DEPTH}
    )
    SELECT tag_id AS id,
      count(DISTINCT CASE WHEN depth = 0 THEN item_id END) AS direct,
      count(DISTINCT item_id) AS n
    FROM up GROUP BY tag_id
  `)) {
    tagCounts[r.id] = Number(r.n)
    tagDirectCounts[r.id] = Number(r.direct)
  }
  const counts = { groupCounts, tagCounts, tagDirectCounts }
  countsByLibrary.set(handle, { version, counts })
  return counts
}

/**
 * @description 某分组的成员论文 id（加入顺序）。
 * @param handle 数据库句柄。
 * @param groupId 分组 id。
 * @returns 成员 id 数组。
 */
export function groupMemberIds(handle: DbHandle, groupId: string): string[] {
  return handle.db
    .select({ itemId: itemGroups.itemId })
    .from(itemGroups)
    .innerJoin(items, eq(itemGroups.itemId, items.id))
    .where(and(eq(itemGroups.groupId, groupId), eq(items.type, 'paper')))
    .orderBy(sql`item_groups.rowid`)
    .all()
    .map(r => r.itemId)
}

/**
 * @description 命中任一给定标签（含子树）的论文 id 集合。
 * @param handle 数据库句柄。
 * @param tagIds 标签 id 集合（调用方已展开子树）。
 * @returns 去重后的论文 id 数组（挂载顺序）。
 */
export function tagMemberIds(handle: DbHandle, tagIds: string[]): string[] {
  if (!tagIds.length)
    return []
  return handle.db
    .selectDistinct({ itemId: paperTagMemberships.itemId })
    .from(paperTagMemberships)
    .innerJoin(items, eq(paperTagMemberships.itemId, items.id))
    .where(and(inArray(paperTagMemberships.tagId, tagIds), eq(items.type, 'paper')))
    .all()
    .map(r => r.itemId)
}

/**
 * @description 在调用方事务内登记出处、条目和论文，版本由调用方在提交后更新。
 */
export function insertPaper(handle: DbHandle, tx: Tx, p: Json): void {
  const id = String(p.id ?? '')
  if (!id)
    throw new Error('paper id 为空')
  const created = String(p.createdAt ?? Date.now())
  const venueId = typeof p.venue === 'string'
    ? ensureVenue(handle, p.venue)
    : null
  tx.insert(items)
    .values({ id, type: 'paper', createdAt: created })
    .run()
  tx.insert(papers)
    .values({
      id,
      title: (p.title as string) ?? null,
      authors: JSON.stringify(p.authors ?? []),
      year: (p.year as number) ?? null,
      month: (p.month as number) ?? null,
      day: (p.day as number) ?? null,
      venueId,
      abstract: (p.abstract as string) ?? null,
      doi: (p.doi as string) ?? null,
      volume: (p.volume as string) ?? null,
      issue: (p.issue as string) ?? null,
      pages: (p.pages as string) ?? null,
      url: (p.url as string) ?? null,
      comment: (p.comment as string) ?? null,
      bibtex: (p.bibtex as string) ?? null,
      progress: Number(p.progress) || 0,
    })
    .run()
}

/**
 * @description 会改变窗口排序、成员筛选或字典计数的 patch 字段。
 */
const SORT_AFFECTING_KEYS = [
  'title',
  'authors',
  'year',
  'month',
  'day',
  'venue',
  'pinned',
  'tags',
  'tagChange',
  'groupIds',
] as const

/**
 * @description 校验单条用户标签挂载操作。
 * @param value patch 中该字段的原始值。
 * @returns 合法的增删操作，字段缺省时为 undefined。
 * @remarks 其余形态一律抛错。
 */
function parseTagChange(value: unknown): PaperPatch['tagChange'] {
  if (value === undefined)
    return undefined
  if (isRecord(value) && typeof value.tagId === 'string'
    && (value.action === 'add' || value.action === 'remove')) {
    return { tagId: value.tagId, action: value.action }
  }
  throw new Error('标签操作无效。')
}

/**
 * @description 论文字段 patch 合并更新并返回最新行（不存在返回 null）。
 * @remarks venue 传名字先 upsert 字典（事务外同一连接）再引用 id，空串置 NULL 清除出处；tags/groupIds 数组整体替换，tags 字典外 id 丢弃并告警、groupIds 字典外 id 抛错；tagChange 增删单条用户挂载，优先于 tags 生效，字典外 id 同样丢弃并告警；月/日有日必有月约束；挂载写路径顺带清零引用标签。
 */
export function updatePaperRow(handle: DbHandle, id: string, patch: Json): Json | null {
  if ('pinned' in patch && typeof patch.pinned !== 'boolean')
    throw new Error('pinned 必须是布尔值')
  const change = parseTagChange(patch.tagChange)
  const venueId
    = 'venue' in patch && typeof patch.venue === 'string'
      ? ensureVenue(handle, patch.venue)
      : null
  handle.db.transaction((tx) => {
    const set: Partial<typeof papers.$inferInsert> = {}
    // 文本字段：null/undefined → 置 NULL；字符串 → 更新；其余类型跳过
    for (const jk of [
      'title',
      'abstract',
      'comment',
      'url',
      'doi',
      'volume',
      'issue',
      'pages',
    ] as const) {
      if (!(jk in patch))
        continue
      const v = patch[jk]
      if (v === null || v === undefined) {
        set[jk] = null
      }
      else if (typeof v === 'string') {
        // DOI 与新增路径同口径规范化；非法形态置 NULL，避免判重口径分裂
        set[jk] = jk === 'doi'
          ? normalizeDoi(v) || null
          : v
      }
    }
    if ('venue' in patch) {
      set.venueId = venueId
    }
    if ('year' in patch) {
      set.year = typeof patch.year === 'number'
        ? patch.year
        : null
    }
    // 月/日：数字（含有效区间）落库，其余置 NULL；有日必有月（清月连带清日；
    // patch 只带 day 时以库内现 month 为准）
    const curMonth
      = 'day' in patch && !('month' in patch)
        ? tx.select({ month: papers.month }).from(papers).where(eq(papers.id, id)).get()?.month
        ?? null
        : null
    if ('month' in patch) {
      const m = patch.month
      set.month = typeof m === 'number' && m >= 1 && m <= 12
        ? Math.round(m)
        : null
      if (set.month == null && !('day' in patch))
        set.day = null
    }
    if ('day' in patch) {
      const d = patch.day
      const m = 'month' in patch
        ? set.month
        : curMonth
      set.day = typeof d === 'number' && d >= 1 && d <= 31 && m != null
        ? Math.round(d)
        : null
    }
    if ('progress' in patch) {
      set.progress = Math.max(0, Math.min(1, Number(patch.progress) || 0))
    }
    if ('progressSource' in patch) {
      set.progressSource = patch.progressSource === 'manual'
        ? 'manual'
        : 'auto'
    }
    if ('pinned' in patch) {
      set.pinned = patch.pinned ? 1 : 0
    }
    if ('authors' in patch) {
      set.authors = JSON.stringify(patch.authors ?? [])
    }
    if (Object.keys(set).length > 0) {
      tx.update(papers).set(set).where(eq(papers.id, id)).run()
    }
    // 标签：tag id 数组整体替换；字典外 id 丢弃并告警（返回的 paper 反映过滤后的真实挂载，
    // 前端缓存随之自动纠正）
    if (change) {
      if (change.action === 'add') {
        if (tx.select({ id: tags.id }).from(tags).where(eq(tags.id, change.tagId)).get())
          tx.insert(itemTags).values({ itemId: id, tagId: change.tagId }).onConflictDoNothing().run()
        else
          log.warn(`updatePaperRow 丢弃不存在的标签 id: ${change.tagId}（paper=${id}）`)
      }
      else {
        const removed = tx.delete(itemTags).where(and(eq(itemTags.itemId, id), eq(itemTags.tagId, change.tagId))).run()
        if (removed.changes)
          pruneZeroRefTags(tx)
      }
    }
    else if ('tags' in patch && Array.isArray(patch.tags)) {
      for (const t of patch.tags) {
        if (typeof t !== 'string')
          throw new TypeError('tags 必须是 tag id 数组')
      }
      const requested = patch.tags as string[]
      let wanted = requested
      if (requested.length > 0) {
        const known = new Set(
          tx
            .select({ id: tags.id })
            .from(tags)
            .where(inArray(tags.id, requested))
            .all()
            .map(r => r.id),
        )
        wanted = requested.filter((t) => {
          if (known.has(t))
            return true
          log.warn(`updatePaperRow 丢弃不存在的标签 id: ${t}（paper=${id}）`)
          return false
        })
      }
      tx.delete(itemTags).where(eq(itemTags.itemId, id)).run()
      for (const t of wanted) {
        tx.insert(itemTags)
          .values({ itemId: id, tagId: t })
          .onConflictDoNothing()
          .run()
      }
      // 挂载写路径顺带清零引用标签（如摘掉某标签的最后一个引用）
      pruneZeroRefTags(tx)
    }
    // 分组：group id 数组整体替换；字典外 id 报错（外键兜底）
    if ('groupIds' in patch && Array.isArray(patch.groupIds)) {
      for (const g of patch.groupIds) {
        if (typeof g !== 'string')
          throw new TypeError('groupIds 必须是分组 id 数组')
      }
      const wanted = patch.groupIds as string[]
      if (wanted.length > 0) {
        const known = tx
          .select({ id: groups.id })
          .from(groups)
          .where(inArray(groups.id, wanted))
          .all()
          .map(r => r.id)
        for (const g of wanted) {
          if (!known.includes(g))
            throw new Error(`分组不存在: ${g}`)
        }
      }
      tx.delete(itemGroups).where(eq(itemGroups.itemId, id)).run()
      for (const g of wanted) {
        tx.insert(itemGroups)
          .values({ itemId: id, groupId: g })
          .onConflictDoNothing()
          .run()
      }
    }
  })

  // 只在这些字段变化时递增版本：它们参与排序、计数或标签/分组筛选；进度、DOI 等不触发全库重排
  if (SORT_AFFECTING_KEYS.some(k => k in patch))
    bumpPapersVersion()
  return getPaper(handle, id)
}

/**
 * @description 级联删除条目：items 行删除经 ON DELETE CASCADE 连带 papers/attachments/annotations/figures/paper_refs/reading_trace/item_tags/item_groups 各表行。
 * @remarks 删除顺带清零引用标签（仅被该条目引用的标签随删）；extract_tasks/layout_page_cache/paper_glossary 在本机库，跨库无 FK，由删论文命令编排层清理。
 */
export function deletePapers(handle: DbHandle, ids: string[]): string[] {
  const gone = handle.db.transaction((tx) => {
    const deleted: string[] = []
    // 分段限制单条 SQL 的绑定参数数量，整批仍共用一次提交。
    for (let i = 0; i < ids.length; i += 500) {
      const rows = tx.delete(papers).where(inArray(papers.id, ids.slice(i, i + 500))).returning({ id: papers.id }).all()
      if (!rows.length)
        continue
      const removed = rows.map(row => row.id)
      tx.delete(items).where(inArray(items.id, removed)).run()
      deleted.push(...removed)
    }
    if (deleted.length)
      pruneZeroRefTags(tx)
    return deleted
  })
  if (gone.length)
    bumpPapersVersion()
  return gone
}

/* ---------- 标签字典 ---------- */

/**
 * @description 图谱全库载荷：论文 id/标题/挂接标签 id（无标签论文也返回，孤儿过滤由 renderer 决定）。
 * @param handle 数据库句柄。
 * @returns 论文节点数组（按条目创建时间升序）。
 */
export function graphPapers(
  handle: DbHandle,
): Array<{ id: string, title: string | null, tagIds: string[] }> {
  const tagsByItem = new Map<string, string[]>()
  for (const r of handle.db
    .select({ itemId: paperTagMemberships.itemId, tagId: paperTagMemberships.tagId })
    .from(paperTagMemberships)
    .innerJoin(items, eq(paperTagMemberships.itemId, items.id))
    .where(eq(items.type, 'paper'))
    .all()) {
    const arr = tagsByItem.get(r.itemId)
    if (arr)
      arr.push(r.tagId)
    else tagsByItem.set(r.itemId, [r.tagId])
  }
  return handle.db
    .select({ id: papers.id, title: papers.title })
    .from(papers)
    .innerJoin(items, eq(papers.id, items.id))
    .where(eq(items.type, 'paper'))
    .orderBy(items.createdAt)
    .all()
    .map(r => ({ id: r.id, title: r.title, tagIds: tagsByItem.get(r.id) ?? [] }))
}

/**
 * @description 标签字典全量（按名称排序）。
 */
export function allTags(handle: DbHandle): Json[] {
  return handle.db
    .select({
      id: tags.id,
      parentId: tags.parentId,
      name: tags.name,
      sortOrder: tags.sortOrder,
      color: tags.color,
    })
    .from(tags)
    .orderBy(tags.name)
    .all()
}

/**
 * @description 设标签显式色（HEX）。派生色不落库：仅此处写入 tags.color，无清除入口（改了即显式）。
 */
export function setTagColor(handle: DbHandle, id: string, color: string): void {
  if (!isHexColor(color))
    throw new Error('颜色格式无效')
  const r = handle.db
    .update(tags)
    .set({ color })
    .where(eq(tags.id, id))
    .run()
  if (r.changes === 0)
    throw new Error('标签不存在')
}

/**
 * @description 建标签，同父下同名幂等返回现有行：parentId=null 建顶级，非 null 必须是已存在标签 id。
 * （自引用外键守门，父不存在时外键抛错）；新行排到同父末尾（max sortOrder + 1）。
 */
export function addTag(handle: DbHandle, name: string, parentId?: string | null): Json {
  const tag = ensureTag(handle.db, name, parentId)
  bumpPapersVersion()
  return tag
}

/**
 * @description 在调用方的写入上下文中按同父同名复用或创建标签。
 * @param db 调用方的数据库或事务。
 * @param name 标签名，同名判定折大小写。
 * @param parentId 父标签标识，缺省为顶级。
 * @returns 复用或新建标签的标识、父标识、名称与排序位。
 */
export function ensureTag(db: Pick<Tx, 'select' | 'insert'>, name: string, parentId?: string | null) {
  const parent = parentId ?? null
  const dup = db
    .select({
      id: tags.id,
      parentId: tags.parentId,
      name: tags.name,
      sortOrder: tags.sortOrder,
    })
    .from(tags)
    // 同名判定折大小写：防止「Few shot」与「Few-shot」式仅大小写差异的近重复条目
    .where(and(sql`lower(${tags.name}) = ${name.toLowerCase()}`, parent === null
      ? isNull(tags.parentId)
      : eq(tags.parentId, parent)))
    .get()
  if (dup)
    return dup
  const id = newId()
  const maxRow = db
    .select({ m: sql<number>`coalesce(max(${tags.sortOrder}), -1)` })
    .from(tags)
    .where(parent === null
      ? isNull(tags.parentId)
      : eq(tags.parentId, parent))
    .get()
  const sortOrder = (maxRow?.m ?? -1) + 1
  db
    .insert(tags)
    .values({
      id,
      parentId: parent,
      name,
      createdAt: nowTs(),
      sortOrder,
    })
    .run()
  return {
    id,
    parentId: parent,
    name,
    sortOrder,
  }
}

/**
 * @description 原子创建标签路径并绑定出处，或仅解除出处的用户绑定。
 * @param handle 文库数据库句柄。
 * @param venueId 出处标识，不存在时抛错。
 * @param change 新增传标签路径，解除传标签标识。
 * @returns 标签变化涉及的论文标识，重复操作返回 null。
 * @remarks 解除绑定后顺带清理因此零引用的标签。
 */
export function changeVenueTag(handle: DbHandle, venueId: string, change: VenueTagChange): string[] | null {
  const affected = handle.db.transaction((tx) => {
    const venue = tx.select({ id: venues.id }).from(venues).where(and(eq(venues.id, venueId), eq(venues.deleted, 0))).get()
    if (!venue)
      throw new Error('出处不存在。')

    if (change.action === 'add') {
      const [root, ...descendants] = change.path.split('/').map(part => part.trim()).filter(Boolean)
      if (!root)
        throw new Error('请输入标签名称。')
      let tagId = ensureTag(tx, root).id
      for (const segment of descendants)
        tagId = ensureTag(tx, segment, tagId).id
      const result = tx.insert(venueTags).values({ venueId, tagId }).onConflictDoNothing().run()
      if (!result.changes)
        return null
    }
    else {
      const result = tx.delete(venueTags)
        .where(and(eq(venueTags.venueId, venueId), eq(venueTags.tagId, change.tagId)))
        .run()
      if (!result.changes)
        return null
      pruneZeroRefTags(tx)
    }

    return tx.select({ id: papers.id }).from(papers).where(and(eq(papers.venueId, venueId), eq(papers.deleted, 0))).all().map(({ id }) => id)
  })
  if (affected !== null)
    bumpPapersVersion()
  return affected
}

/**
 * @description 按传入 id 顺序重写同一父下兄弟标签的 sortOrder（0..n-1）。
 * @param handle 数据库句柄。
 * @param parentId 兄弟组所属父标签 id（null=顶级）。
 * @param ids 该父下按目标顺序排列的标签 id 全集。
 * @remarks 只改排序位，不改变 parent_id；跨父 id 不在此函数过滤，由调用方保证传入全集。
 */
export function reorderTags(handle: DbHandle, parentId: string | null, ids: string[]): void {
  handle.db.transaction((tx) => {
    ids.forEach((id, i) => {
      tx.update(tags)
        .set({ sortOrder: i })
        .where(
          and(
            eq(tags.id, id),
            parentId === null
              ? isNull(tags.parentId)
              : eq(tags.parentId, parentId),
          ),
        )
        .run()
    })
  })
  bumpPapersVersion()
}

/**
 * @description 将受编辑标签的期刊继承关系转为当前论文的用户挂载。
 * @param tx 调用方的写入事务。
 * @param sourceId 受编辑的标签标识。
 * @param targetId 编辑后承接挂载的标签标识。
 * @returns 改为手动挂载的论文标识。
 */
function takeOverVenueTag(tx: Tx, sourceId: string, targetId: string): string[] {
  const rows = tx.selectDistinct({ id: papers.id })
    .from(venueEasyScholarMetrics)
    .innerJoin(venueEasyScholar, eq(venueEasyScholar.venueId, venueEasyScholarMetrics.venueId))
    .innerJoin(venues, and(eq(venues.id, venueEasyScholar.venueId), eq(venues.name, venueEasyScholar.publicationName)))
    .innerJoin(papers, eq(papers.venueId, venues.id))
    .where(and(
      eq(venueEasyScholarMetrics.tagId, sourceId),
      eq(papers.deleted, 0),
      sql`${venueEasyScholarMetrics.takenOverValue} IS NOT ${venueEasyScholarMetrics.value}`,
    ))
    .all()
  for (let i = 0; i < rows.length; i += 400) {
    tx.insert(itemTags)
      .values(rows.slice(i, i + 400).map(({ id }) => ({ itemId: id, tagId: targetId })))
      .onConflictDoUpdate({
        target: [itemTags.itemId, itemTags.tagId],
        set: { deleted: 0 },
        setWhere: eq(itemTags.deleted, 1),
      })
      .run()
  }
  tx.update(venueEasyScholarMetrics)
    .set({ tagId: targetId, takenOverValue: sql`value` })
    .where(eq(venueEasyScholarMetrics.tagId, sourceId))
    .run()
  return rows.map(({ id }) => id)
}

/**
 * @description 标签改名/并入/移动（路径寻址）：目标名不含斜杠时在原父下改名或并入同名兄弟；含斜杠时按路径
 * 逐段解析既有前缀（段匹配同父下同名，与 addTag 幂等规则一致）——末段叶标签已存在则跨级并入
 * （子树递归随迁、引用重指后删源行），不存在则移动到该父下并改为此名；中间段缺失自动创建（排同父末尾）。
 * @param handle 库句柄。
 * @param id 标签 id。
 * @param targetName 目标名或 a/b 路径（trim 后须非空）。
 * @returns merged=是否并入，itemIds=挂源标签的论文 id（改名与并入都返回，供全文索引置脏）。
 * @remarks 全程单事务执行（含缺失段创建），拒绝或失败时不残留半建的链段；
 * 环守卫在缺失段创建前对已解析前缀判定（新建链都挂在前缀之下，守住前缀即守住整链），
 * 目标父链不得穿过源标签自身或其子树；并入目标折大小写匹配且排除源自身（仅大小写差异的目标按纯改名走）；
 * 解析出的目标位置与原位置完全一致时不产生任何写入；路径改变的子标签也会接管期刊继承关联。
 */
export function renameTag(handle: DbHandle, id: string, targetName: string): { merged: boolean, itemIds: string[] } {
  const raw = targetName.trim()
  if (!raw)
    throw new Error('标签名不能为空')
  const source = handle.db
    .select({ id: tags.id, parentId: tags.parentId, name: tags.name })
    .from(tags)
    .where(eq(tags.id, id))
    .get()
  if (!source)
    throw new Error('标签不存在')
  const sourceParent = source.parentId == null
    ? null
    : String(source.parentId)
  const sourceName = String(source.name)

  // 解析目标位置：裸名 = 原父 + 该名；路径 = 逐段查既有前缀，自首个缺失段起整段待建
  let targetParent = sourceParent
  let targetLeaf = raw
  let missing: string[] = []
  if (raw.includes('/')) {
    const segs = raw.split('/').map(s => s.trim()).filter(Boolean)
    if (segs.length === 0)
      throw new Error('标签名不能为空')
    targetParent = null
    const chain = segs.slice(0, -1)
    let i = 0
    for (const seg of chain) {
      const node = handle.db
        .select({ id: tags.id })
        .from(tags)
        .where(and(sql`lower(${tags.name}) = ${seg.toLowerCase()}`, targetParent === null
          ? isNull(tags.parentId)
          : eq(tags.parentId, targetParent)))
        .get()
      if (!node)
        break
      targetParent = String(node.id)
      i++
    }
    missing = chain.slice(i)
    const leaf = segs.at(-1)
    if (!leaf)
      throw new Error('标签名不能为空')
    targetLeaf = leaf
  }

  // 环守卫：已解析的目标父不得是源自身或其后代（缺失段将建在该父之下）
  if (targetParent !== null) {
    let cursor: string | null = targetParent
    while (cursor !== null) {
      if (cursor === id)
        throw new Error('不能移动或并入自身及其子级')
      const row = handle.db
        .select({ parentId: tags.parentId })
        .from(tags)
        .where(eq(tags.id, cursor))
        .get()
      cursor = row?.parentId == null
        ? null
        : String(row.parentId)
    }
  }

  if (missing.length === 0 && targetParent === sourceParent && targetLeaf === sourceName)
    return { merged: false, itemIds: [] }
  const itemIds = new Set(tagMemberIds(handle, [id]))
  let merged = false
  handle.db.transaction((tx) => {
    const takeOverMovedBranch = (rootId: string): void => {
      const members = tx.all<{ id: string }>(sql`
        WITH RECURSIVE branch(id) AS (
          SELECT ${rootId}
          UNION
          SELECT t.id FROM tags t JOIN branch b ON t.parent_id = b.id
        )
        SELECT DISTINCT m.tag_id AS id FROM venue_easyscholar_metrics m
        JOIN branch b ON m.tag_id = b.id
        WHERE m.taken_over_value IS NOT m.value
      `)
      for (const { id: tagId } of members) {
        for (const affectedId of takeOverVenueTag(tx, tagId, tagId))
          itemIds.add(affectedId)
      }
    }
    // 缺失段排到同父末尾补建；链自首个缺失段起全新，段名不会撞同父唯一索引
    for (const seg of missing) {
      const nid = newId()
      const maxRow = tx
        .select({ m: sql<number>`coalesce(max(${tags.sortOrder}), -1)` })
        .from(tags)
        .where(targetParent === null
          ? isNull(tags.parentId)
          : eq(tags.parentId, targetParent))
        .get()
      tx
        .insert(tags)
        .values({
          id: nid,
          parentId: targetParent,
          name: seg,
          createdAt: nowTs(),
          sortOrder: (maxRow?.m ?? -1) + 1,
        })
        .run()
      targetParent = nid
    }
    const twin = tx
      .select({ id: tags.id })
      .from(tags)
      // 同名判定折大小写并排除源自身：仅大小写差异的目标按纯改名走，不得并入自己
      .where(and(sql`lower(${tags.name}) = ${targetLeaf.toLowerCase()}`, targetParent === null
        ? isNull(tags.parentId)
        : eq(tags.parentId, targetParent), ne(tags.id, id)))
      .get()
    if (!twin) {
      takeOverMovedBranch(id)
      tx.update(tags).set({ name: targetLeaf, parentId: targetParent }).where(eq(tags.id, id)).run()
      return
    }
    merged = true
    /** 把 sourceId 并入同父下的 targetId：子标签逐一并入目标同名子级，引用重指去重后删源行 */
    const mergeInto = (sourceId: string, targetId: string): void => {
      const kids = tx
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(eq(tags.parentId, sourceId))
        .all()
      for (const kid of kids) {
        const kidTwin = tx
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.parentId, targetId), sql`lower(${tags.name}) = ${String(kid.name).toLowerCase()}`))
          .get()
        if (kidTwin) {
          mergeInto(String(kid.id), String(kidTwin.id))
        }
        else {
          takeOverMovedBranch(kid.id)
          tx.update(tags).set({ parentId: targetId }).where(eq(tags.id, String(kid.id))).run()
        }
      }
      for (const affectedId of takeOverVenueTag(tx, sourceId, targetId))
        itemIds.add(affectedId)
      const venuePaperRefs = tx.select({ id: papers.id }).from(venueTags).innerJoin(papers, eq(papers.venueId, venueTags.venueId)).where(and(eq(venueTags.tagId, sourceId), eq(papers.deleted, 0))).all()
      for (const { id } of venuePaperRefs)
        itemIds.add(id)
      tx.insert(venueTags).select(tx.select({
        venueId: venueTags.venueId,
        tagId: sql<string>`${targetId}`.as('tag_id'),
      }).from(venueTags).where(eq(venueTags.tagId, sourceId))).onConflictDoNothing().run()
      const refs = tx
        .select({ itemId: itemTags.itemId })
        .from(itemTags)
        .where(eq(itemTags.tagId, sourceId))
        .all()
      for (const r of refs) {
        itemIds.add(r.itemId)
        tx.insert(itemTags).values({
          itemId: String(r.itemId),
          tagId: targetId,
        }).onConflictDoNothing().run()
      }
      tx.delete(itemTags).where(eq(itemTags.tagId, sourceId)).run()
      tx.delete(tags).where(eq(tags.id, sourceId)).run()
    }
    mergeInto(id, String(twin.id))
  })
  bumpPapersVersion()
  return {
    merged,
    itemIds: [...itemIds],
  }
}

/**
 * @description 批量删除标签（摘除式）：连同各自子树整枝删除，并从所有引用论文上摘除这些标签（论文本身不动）。
 * @param handle 库句柄。
 * @param ids 待删标签 id 集合（重复与父子重叠自动归并）。
 * @returns removed=实际删除的标签行数（含子树展开），itemIds=被摘除引用的论文 id（去重，供全文索引置脏）。
 * @remarks 引用摘除与删行单事务执行；删行按先子后父顺序满足自引用外键约束。
 */
export function deleteTags(handle: DbHandle, ids: string[]): { removed: number, itemIds: string[] } {
  const roots = [
    ...new Set(ids.map(s => String(s))),
  ]
  if (roots.length === 0)
    return { removed: 0, itemIds: [] }
  // 子树展开为后序序列（先子后父），跨根自动去重
  const ordered: string[] = []
  const seen = new Set<string>()
  const collect = (tid: string): void => {
    if (seen.has(tid))
      return
    seen.add(tid)
    for (const kid of handle.db.select({ id: tags.id }).from(tags).where(eq(tags.parentId, tid)).all())
      collect(String(kid.id))
    ordered.push(tid)
  }
  for (const tid of roots)
    collect(tid)
  const itemIds = tagMemberIds(handle, ordered)
  handle.db.transaction((tx) => {
    tx.delete(itemTags).where(inArray(itemTags.tagId, ordered)).run()
    for (const tid of ordered)
      tx.delete(tags).where(eq(tags.id, tid)).run()
  })
  bumpPapersVersion()
  return { removed: ordered.length, itemIds }
}
