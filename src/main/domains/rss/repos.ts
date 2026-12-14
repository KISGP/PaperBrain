import { type ParsedFeedItem } from '@main/domains/rss/feedParser'
import { changeStamp, type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { feedItems, feeds, papers } from '@main/infra/db/drizzle'
import { type Feed, type FeedItem } from '@shared/types'
import { and, desc, eq, inArray, ne, type SQL, sql } from 'drizzle-orm'

type FeedRow = typeof feeds.$inferSelect
type FeedItemRow = typeof feedItems.$inferSelect

const pageCounts = new WeakMap<DbHandle, { key: string, total: number }>()

/**
 * @description feeds 行 → Feed（enabled 由 0/1 还原布尔）。
 */
function rowToFeed(r: FeedRow, unreadCount: number): Feed {
  return {
    id: r.id,
    title: r.title,
    url: r.url,
    enabled: r.enabled === 1,
    createdAt: r.createdAt,
    lastFetchedAt: r.lastFetchedAt,
    lastError: r.lastError,
    unreadCount,
  }
}

/**
 * @description feed_items 行 → FeedItem（authors JSON 解析，unread 还原布尔）。
 */
function rowToItem(r: FeedItemRow): FeedItem {
  let authors: string[] = []
  if (r.authors) {
    try {
      const parsed = JSON.parse(r.authors) as unknown
      if (Array.isArray(parsed))
        authors = parsed.filter((x): x is string => typeof x === 'string')
    }
    catch {
      /* 损坏值按空作者处理 */
    }
  }
  const status = r.status === 'imported'
    ? 'imported'
    : 'inbox'
  return {
    id: r.id,
    feedId: r.feedId,
    title: r.title ?? '',
    authors,
    summary: r.summary ?? '',
    url: r.url ?? '',
    publishedAt: r.publishedAt,
    fetchedAt: r.fetchedAt,
    unread: r.unread === 1,
    status,
    paperId: r.paperId,
  }
}

/**
 * @description 论文是否仍存在（用于已入库条目在论文被删后回退）。
 */
function paperExists(handle: DbHandle, paperId: string): boolean {
  return (
    handle.db.select({ id: papers.id }).from(papers).where(eq(papers.id, paperId)).get() != null
  )
}

/**
 * @description 行 → FeedItem，并校正入库态：标注已入库但关联论文已被删除时退回收件箱（可重新入库）。
 * @param handle 数据库句柄。
 * @param r feed_items 行。
 * @param existingPaperIds 批量场景预先查好的「仍存在的论文 id」集合（缺省则单条查）。
 * @returns 校正后的 FeedItem。
 */
function toItem(handle: DbHandle, r: FeedItemRow, existingPaperIds?: Set<string>): FeedItem {
  const item = rowToItem(r)
  if (item.status !== 'imported')
    return item
  const stillThere = item.paperId
    ? existingPaperIds
      ? existingPaperIds.has(item.paperId)
      : paperExists(handle, item.paperId)
    : false
  return stillThere
    ? item
    : { ...item, status: 'inbox', paperId: null }
}

/**
 * @description 由过滤正则清单构造「可见」条件：标题或摘要命中任一正则即排除。
 * @param regexes 已校验的正则源串（空数组表示不过滤）。
 * @returns 过滤条件；无正则时返回 undefined（调用方 and 会忽略）。
 */
function visibleCond(regexes: string[]): SQL | undefined {
  if (regexes.length === 0)
    return undefined
  return and(
    ...regexes.map(
      r =>
        sql`NOT (coalesce(${feedItems.title}, '') REGEXP ${r} OR coalesce(${feedItems.summary}, '') REGEXP ${r})`,
    ),
  )
}

/**
 * @description 全部订阅源（按创建时间升序），附带各源未读数。
 * @param handle 数据库句柄。
 * @param filterRegexes 内容过滤正则（影响未读计数；空数组不过滤）。
 */
export function listFeeds(handle: DbHandle, filterRegexes: string[] = []): Feed[] {
  const rows = handle.db.select().from(feeds).orderBy(feeds.createdAt).all()
  const counts = handle.db
    .select({ feedId: feedItems.feedId, n: sql<number>`count(*)` })
    .from(feedItems)
    .where(and(eq(feedItems.unread, 1), visibleCond(filterRegexes)))
    .groupBy(feedItems.feedId)
    .all()
  const map = new Map(counts.map(c => [
    c.feedId,
    Number(c.n),
  ]))
  return rows.map(r => rowToFeed(r, map.get(r.id) ?? 0))
}

/**
 * @description 按 id 取单个源（无则 null）。
 */
export function getFeed(handle: DbHandle, id: string): Feed | null {
  const r = handle.db.select().from(feeds).where(eq(feeds.id, id)).get()
  return r
    ? rowToFeed(r, 0)
    : null
}

/**
 * @description 按 url 取源（判重用；无则 null）。
 */
export function findFeedByUrl(handle: DbHandle, url: string): Feed | null {
  const r = handle.db.select().from(feeds).where(eq(feeds.url, url)).get()
  return r
    ? rowToFeed(r, 0)
    : null
}

/**
 * @description 插入源（url 唯一冲突则忽略），返回落库行。
 */
export function insertFeed(
  handle: DbHandle,
  f: { title: string, url: string, enabled?: boolean },
): Feed {
  handle.db
    .insert(feeds)
    .values({
      id: newId(),
      title: f.title,
      url: f.url,
      enabled: f.enabled === false
        ? 0
        : 1,
      createdAt: nowTs(),
    })
    .onConflictDoNothing({ target: feeds.url })
    .run()
  const r = handle.db.select().from(feeds).where(eq(feeds.url, f.url)).get()!
  return rowToFeed(r, 0)
}

/**
 * @description 更新源（enabled / title / url），返回更新后的源。
 */
export function updateFeed(
  handle: DbHandle,
  id: string,
  patch: { enabled?: boolean, title?: string, url?: string },
): Feed | null {
  const set: Partial<typeof feeds.$inferInsert> = {}
  if (patch.enabled !== undefined)
    set.enabled = patch.enabled ? 1 : 0
  if (patch.title !== undefined)
    set.title = patch.title
  if (patch.url !== undefined)
    set.url = patch.url
  if (Object.keys(set).length > 0) {
    handle.db.update(feeds).set(set).where(eq(feeds.id, id)).run()
  }
  return getFeed(handle, id)
}

/**
 * @description 删除源（feed_items 经 ON DELETE CASCADE 连带清除）。
 */
export function deleteFeed(handle: DbHandle, id: string): boolean {
  return handle.db.delete(feeds).where(eq(feeds.id, id)).run().changes > 0
}

/**
 * @description 记录一次拉取结果（时间戳 + 错误；成功传 null 清错误）。
 * @param handle RSS 数据库句柄。
 * @param id RSS 源标识。
 * @param error 本次拉取错误；成功时传 null。
 * @param meta 响应校验器，提供时一并落库；缺省不动已有校验器（304 与失败路径保留旧值）。
 */
export function markFetched(
  handle: DbHandle,
  id: string,
  error: string | null,
  meta?: { etag: string | null, lastModified: string | null },
): void {
  const set: Partial<typeof feeds.$inferInsert> = {
    lastFetchedAt: nowTs(),
    lastError: error,
  }
  if (meta) {
    set.etag = meta.etag
    set.lastModified = meta.lastModified
  }
  handle.db.update(feeds).set(set).where(eq(feeds.id, id)).run()
}

/**
 * @description 取源的协商缓存校验器（刷新时回传 fetchFeed 用）。
 */
export function getFetchMeta(
  handle: DbHandle,
  id: string,
): { etag: string | null, lastModified: string | null } {
  const r = handle.db
    .select({ etag: feeds.etag, lastModified: feeds.lastModified })
    .from(feeds)
    .where(eq(feeds.id, id))
    .get()
  return { etag: r?.etag ?? null, lastModified: r?.lastModified ?? null }
}

/**
 * @description 条目分页列表（feedId 为空=全部启用源；排除已忽略；可按仅未读过滤；按发布时间倒序，空值垫底；已删论文的入库态回退；按内容过滤正则隐藏）。
 * @param handle 数据库句柄。
 * @param feedId 源 id；null 表示全部启用源。
 * @param opts.offset 起始偏移（缺省 0）。
 * @param opts.limit 每页条数（缺省 50）。
 * @param opts.unreadOnly 仅保留未读条目。
 * @param opts.filterRegexes 内容过滤正则（隐藏标题或摘要命中的条目；空数组不过滤）。
 * @returns 当前页条目与满足条件的总条数。
 */
export function listItems(
  handle: DbHandle,
  feedId: string | null,
  opts?: { offset?: number, limit?: number, unreadOnly?: boolean, filterRegexes?: string[] },
): { items: FeedItem[], total: number } {
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0))
  const limit = Math.max(1, Math.floor(opts?.limit ?? 50))
  // 全部视图只汇集启用源：停用的源视为已关闭，条目不再出现在阅读面
  let cond
  if (feedId == null) {
    // 按全局发布时间索引顺序取条目，避免多个源的结果再次排序。
    cond = and(ne(feedItems.status, 'ignored'), sql`EXISTS (
      SELECT 1 FROM ${feeds} WHERE ${feeds.id} = ${feedItems.feedId} AND ${feeds.enabled} = 1
    )`)
  }
  else {
    cond = and(eq(feedItems.feedId, feedId), ne(feedItems.status, 'ignored'))
  }
  cond = and(cond, visibleCond(opts?.filterRegexes ?? []))
  if (opts?.unreadOnly)
    cond = and(cond, eq(feedItems.unread, 1))
  const key = JSON.stringify([
    changeStamp(handle),
    feedId,
    !!opts?.unreadOnly,
    opts?.filterRegexes ?? [],
  ])
  const cached = pageCounts.get(handle)
  let total = cached?.key === key
    ? cached.total
    : undefined
  if (total === undefined) {
    total = handle.db.select({ n: sql<number>`count(*)` }).from(feedItems).where(cond).get()?.n ?? 0
    pageCounts.set(handle, { key, total })
  }
  if (total === 0)
    return { items: [], total: 0 }
  const rows = handle.db
    .select()
    .from(feedItems)
    .where(cond)
    .orderBy(desc(feedItems.publishedAt), desc(feedItems.fetchedAt))
    .limit(limit)
    .offset(offset)
    .all()
  const importedIds = rows
    .filter(r => r.status === 'imported' && r.paperId)
    .map(r => r.paperId as string)
  const existing = importedIds.length
    ? new Set(
        handle.db
          .select({ id: papers.id })
          .from(papers)
          .where(inArray(papers.id, importedIds))
          .all()
          .map(x => x.id),
      )
    : undefined
  return {
    items: rows.map(r => toItem(handle, r, existing)),
    total,
  }
}

/**
 * @description 按 id 取单条（无则 null；已删论文的入库态回退）。
 */
export function getItem(handle: DbHandle, id: string): FeedItem | null {
  const r = handle.db.select().from(feedItems).where(eq(feedItems.id, id)).get()
  return r
    ? toItem(handle, r)
    : null
}

/**
 * @description 批量插入条目（(feedId,guid) 唯一）；冲突时回填内容字段，返回新增条数。
 * @param handle 数据库句柄。
 * @param feedId 所属源 id。
 * @param items 解析后的条目。
 * @returns 真正新增的条数（已存在的不计）。
 * @remarks 冲突更新仅回填标题/作者/摘要/链接/发布时间，不覆盖已读、状态与论文关联，便于解析器修正后刷新补齐旧条目。
 */
export function insertItems(handle: DbHandle, feedId: string, items: ParsedFeedItem[]): number {
  const existing = new Set(
    handle.db
      .select({ guid: feedItems.guid })
      .from(feedItems)
      .where(eq(feedItems.feedId, feedId))
      .all()
      .map(r => r.guid),
  )
  let added = 0
  // 批内已出现的 guid：同批重复条目只计一次新增
  const seen = new Set<string>()
  const fetchedAt = nowTs()
  handle.db.transaction((tx) => {
    for (const it of items) {
      if (!existing.has(it.guid) && !seen.has(it.guid))
        added += 1
      seen.add(it.guid)
      const authors = JSON.stringify(it.authors)
      tx.insert(feedItems)
        .values({
          id: newId(),
          feedId,
          guid: it.guid,
          title: it.title,
          authors,
          summary: it.summary,
          url: it.url,
          publishedAt: it.publishedAt,
          fetchedAt,
          unread: 1,
          status: 'inbox',
          paperId: null,
        })
        .onConflictDoUpdate({
          target: [feedItems.feedId, feedItems.guid],
          set: {
            title: it.title,
            authors,
            summary: it.summary,
            url: it.url,
            publishedAt: it.publishedAt,
          },
        })
        .run()
    }
  })
  return added
}

/**
 * @description 改址换源的原子替换：快照旧条目状态 → 清空旧条目 → 更新源行 → 写入新条目 → 对新集中仍存在的 guid 回填旧状态，并记录本次拉取。
 * @param handle 数据库句柄。
 * @param id 源 id。
 * @param url 新 feed 地址。
 * @param items 新地址解析出的整批条目。
 * @param meta 本次响应校验器（整包拉取所得，代表已入库内容）。
 * @returns 更新后的源；源行已不存在时返回 null。
 * @remarks 全部语句同一事务，杜绝「旧条目已删、新地址未落库」的中间态；已读/已入库状态按 guid 保留，地址笔误修正不丢进度。
 */
export function replaceFeedTarget(
  handle: DbHandle,
  id: string,
  url: string,
  items: ParsedFeedItem[],
  meta: { etag: string | null, lastModified: string | null },
): Feed | null {
  const snapshot = handle.db
    .select({
      guid: feedItems.guid,
      unread: feedItems.unread,
      status: feedItems.status,
      paperId: feedItems.paperId,
    })
    .from(feedItems)
    .where(eq(feedItems.feedId, id))
    .all()
  const oldByGuid = new Map(snapshot.map(r => [r.guid, r]))
  const fetchedAt = nowTs()
  handle.db.transaction((tx) => {
    tx.delete(feedItems).where(eq(feedItems.feedId, id)).run()
    tx.update(feeds)
      .set({
        url,
        etag: meta.etag,
        lastModified: meta.lastModified,
        lastFetchedAt: fetchedAt,
        lastError: null,
      })
      .where(eq(feeds.id, id))
      .run()
    const guids = new Set<string>()
    for (const it of items) {
      guids.add(it.guid)
      const authors = JSON.stringify(it.authors)
      tx.insert(feedItems)
        .values({
          id: newId(),
          feedId: id,
          guid: it.guid,
          title: it.title,
          authors,
          summary: it.summary,
          url: it.url,
          publishedAt: it.publishedAt,
          fetchedAt,
          unread: 1,
          status: 'inbox',
          paperId: null,
        })
        .onConflictDoUpdate({
          target: [feedItems.feedId, feedItems.guid],
          set: {
            title: it.title,
            authors,
            summary: it.summary,
            url: it.url,
            publishedAt: it.publishedAt,
          },
        })
        .run()
    }
    for (const [guid, old] of oldByGuid) {
      if (!guids.has(guid))
        continue
      tx.update(feedItems)
        .set({ unread: old.unread, status: old.status, paperId: old.paperId })
        .where(and(eq(feedItems.feedId, id), eq(feedItems.guid, guid)))
        .run()
    }
  })
  return getFeed(handle, id)
}

/**
 * @description 标记单条已读。
 */
export function markRead(handle: DbHandle, id: string): boolean {
  return handle.db.update(feedItems).set({ unread: 0 }).where(eq(feedItems.id, id)).run().changes > 0
}

/**
 * @description 标记全部已读（feedId 为空=全部启用源；不动已忽略）。
 */
export function markAllRead(handle: DbHandle, feedId: string | null): boolean {
  let cond: SQL | undefined
  if (feedId == null) {
    // 与列表口径一致：全部视图只汇集启用源，停用源的条目不标记
    const enabledIds = handle.db
      .select({ id: feeds.id })
      .from(feeds)
      .where(eq(feeds.enabled, 1))
      .all()
      .map(r => r.id)
    if (enabledIds.length === 0)
      return false
    cond = and(ne(feedItems.status, 'ignored'), inArray(feedItems.feedId, enabledIds))
  }
  else {
    cond = and(eq(feedItems.feedId, feedId), ne(feedItems.status, 'ignored'))
  }
  return handle.db.update(feedItems).set({ unread: 0 }).where(cond).run().changes > 0
}

/**
 * @description 标记条目已入库并关联论文 id。
 */
export function markImported(handle: DbHandle, id: string, paperId: string | null): boolean {
  return handle.db
    .update(feedItems)
    .set({ status: 'imported', unread: 0, paperId })
    .where(eq(feedItems.id, id))
    .run()
    .changes > 0
}
