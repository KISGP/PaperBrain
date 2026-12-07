/**
 * @description RSS 订阅域编排：源增删改、拉取刷新、条目入库（复用 papers.addPaper 判重）。
 */

import type { FetchedFeed } from '@main/domains/rss/fetcher'
import type { Core, Emitter } from '@main/infra/core'
import type { DbHandle, Json } from '@main/infra/db/client'
import type { Feed } from '@shared/types'
import { addPaper } from '@main/domains/papers'
import { fetchFeed } from '@main/domains/rss/fetcher'
import { findFeedByUrl, getFeed, getFetchMeta, getItem, insertFeed, insertItems, listFeeds, markFetched, markImported, replaceFeedTarget, updateFeed as repoUpdateFeed } from '@main/domains/rss/repos'
import { arxivIdFromUrl } from '@shared/arxiv/domain'

/**
 * @description 添加校验预读条目数：读到首条即返回（只要 feed 有内容即可），随后后台补全整批条目。
 */
const ADD_CHECK_ENTRIES = 1

/**
 * @description 进度事件合并间隔：期间多条进度只发首条，done 事件不受限。
 */
const PROGRESS_EMIT_MS = 200

/**
 * @description 正在后台导入/刷新中的源 id，避免并发重复拉取；改址替换同样纳入互斥。
 */
const importing = new Set<string>()

/**
 * @description 添加自定义 feed：校验 http(s)、判重、先拉取首条校验并回填部分条目，再后台补全整批。
 * @param handle 数据库句柄。
 * @param rawUrl 用户输入的 feed 地址。
 * @param title 可选名称（缺省用 feed 自带标题，再退回 URL）。
 * @param emit 事件广播（可选，后台补全条目后通知渲染层）。
 * @returns 成功返回源（existed=该地址此前已在订阅列表）；失败返回 error。
 * @remarks 校验只取到首条即返回（有内容即可），随后异步刷新补齐其余条目。
 */
export async function addFeed(
  handle: DbHandle,
  rawUrl: string,
  title?: string,
  emit?: Emitter,
): Promise<{ feed?: Feed, existed?: boolean, error?: string }> {
  const url = rawUrl.trim()
  if (!/^https?:\/\//i.test(url))
    return { error: '请输入 http(s) 开头的 feed 地址' }
  const existing = findFeedByUrl(handle, url)
  if (existing)
    return { feed: existing, existed: true }
  let parsed: FetchedFeed
  try {
    parsed = await fetchFeed(url, { prefetchEntries: ADD_CHECK_ENTRIES })
  }
  catch (e) {
    return { error: `无法读取该 feed：${String((e as Error)?.message ?? e)}` }
  }
  if (parsed.notModified)
    return { error: '无法读取该 feed：服务器返回 304' }
  const feed = insertFeed(handle, { title: title?.trim() || parsed.feed.title || url, url, enabled: true })
  insertItems(handle, feed.id, parsed.feed.items)
  // 校验拉取是截断预读，其校验器不代表已落库的整批内容，不落校验器以放行后台整包拉取
  markFetched(handle, feed.id, null)
  // 校验只取了首条，后台补全整批条目（不阻塞添加返回）
  if (feed.enabled)
    void refreshFeed(handle, feed.id, emit)
  return { feed }
}

/**
 * @description 更新源：启停 / 改名 / 改址。改址时先试拉新地址（http(s) 校验 + 与其他源判重 + 刷新互斥），
 *   成功后在单事务里清空该源旧条目、写入新地址与新条目并按 guid 保留可对上的旧条目状态；失败不落库、原样保留。
 * @param handle 数据库句柄。
 * @param id 源 id。
 * @param patch 待更新字段（enabled / title / url）。
 * @returns 成功返回更新后的源，失败返回 error。
 * @remarks 改址整包拉取期间持有刷新互斥，杜绝拉取中与 refreshFeed 并发产生混源数据。
 */
export async function updateFeed(
  handle: DbHandle,
  id: string,
  patch: Json,
): Promise<{ feed?: Feed, error?: string }> {
  const p: { enabled?: boolean, title?: string, url?: string } = {}
  if (typeof patch.enabled === 'boolean')
    p.enabled = patch.enabled
  if (typeof patch.title === 'string' && patch.title.trim())
    p.title = patch.title.trim()

  const current = getFeed(handle, id)
  if (!current)
    return { error: '订阅源不存在' }

  const rawUrl = typeof patch.url === 'string'
    ? patch.url.trim()
    : ''
  if (rawUrl && rawUrl !== current.url) {
    if (!/^https?:\/\//i.test(rawUrl))
      return { error: '请输入 http(s) 开头的 feed 地址' }
    const dup = findFeedByUrl(handle, rawUrl)
    if (dup && dup.id !== id)
      return { error: '该地址已被其他订阅源使用' }
    if (importing.has(id))
      return { error: '订阅源正在刷新中，请稍后再改址' }
    importing.add(id)
    try {
      let fetched: FetchedFeed
      try {
        fetched = await fetchFeed(rawUrl)
      }
      catch (e) {
        return { error: `无法读取该 feed：${String((e as Error)?.message ?? e)}` }
      }
      if (fetched.notModified)
        return { error: '无法读取该 feed：服务器返回 304' }
      try {
        const feed = replaceFeedTarget(handle, id, rawUrl, fetched.feed.items, {
          etag: fetched.etag,
          lastModified: fetched.lastModified,
        })
        if (!feed)
          return { error: '订阅源不存在' }
        // 同一 patch 携带的非改址字段（enabled/title）在改址分支也要落上，不得静默丢弃
        const merged = p.enabled !== undefined || p.title !== undefined
          ? repoUpdateFeed(handle, id, p)
          : null
        return { feed: merged ?? feed }
      }
      catch (e) {
        return { error: `改址失败：${String((e as Error)?.message ?? e)}` }
      }
    }
    finally {
      importing.delete(id)
    }
  }

  const feed = repoUpdateFeed(handle, id, p)
  return feed
    ? { feed }
    : { error: '订阅源不存在' }
}

/**
 * @description 刷新单个源：整包拉取（带协商缓存）→ 去重入库 → 记录时间/错误，期间广播合并后的导入进度。
 * @param handle 数据库句柄。
 * @param id 源 id。
 * @param emit 事件广播（可选，用于上报进度并通知渲染层刷新）。
 * @returns 新增条目数与（失败时的）error。
 * @remarks 同一源已有导入/刷新/改址在跑时直接返回 { added: 0 }；304 视为无更新；拉取完成后源已被删除时静默收场，不写错误不广播。
 */
export async function refreshFeed(
  handle: DbHandle,
  id: string,
  emit?: Emitter,
): Promise<{ added: number, error?: string }> {
  const feed = getFeed(handle, id)
  if (!feed)
    return { added: 0, error: '订阅源不存在' }
  if (importing.has(id))
    return { added: 0 }
  importing.add(id)
  let lastEmit = 0
  const progress = (loaded: number, total: number | null) => {
    const now = Date.now()
    if (now - lastEmit < PROGRESS_EMIT_MS)
      return
    lastEmit = now
    emit?.('rss-import-progress', {
      feedId: id,
      loaded,
      total,
      done: false,
    })
  }
  try {
    const meta = getFetchMeta(handle, id)
    const fetched = await fetchFeed(feed.url, {
      onProgress: progress,
      etag: meta.etag,
      lastModified: meta.lastModified,
    })
    // 拉取期间源可能已被删除：后续写库与广播一律跳过
    if (!getFeed(handle, id))
      return { added: 0 }
    if (fetched.notModified) {
      markFetched(handle, id, null)
      if (emit) {
        emit('rss-import-progress', {
          feedId: id,
          loaded: 0,
          total: 0,
          done: true,
        })
        emit('rss-updated', { feedId: id, added: 0 })
      }
      return { added: 0 }
    }
    const added = insertItems(handle, id, fetched.feed.items)
    markFetched(handle, id, null, { etag: fetched.etag, lastModified: fetched.lastModified })
    if (emit) {
      emit('rss-import-progress', {
        feedId: id,
        loaded: 0,
        total: 0,
        done: true,
      })
      emit('rss-updated', { feedId: id, added })
    }
    return { added }
  }
  catch (e) {
    if (!getFeed(handle, id))
      return { added: 0 }
    const msg = String((e as Error)?.message ?? e)
    markFetched(handle, id, msg)
    emit?.('rss-import-progress', {
      feedId: id,
      loaded: 0,
      total: 0,
      done: true,
      error: msg,
    })
    return { added: 0, error: msg }
  }
  finally {
    importing.delete(id)
  }
}

/**
 * @description 刷新全部启用源（手动刷新入口），逐源串行拉取，已在导入中的源跳过。
 * @param handle 数据库句柄。
 * @param emit 事件广播（可选）。
 * @returns 新增总数、失败源数、参与源数。
 */
export async function refreshAll(
  handle: DbHandle,
  emit?: Emitter,
): Promise<{ added: number, errors: number, feeds: number }> {
  const list = listFeeds(handle).filter(f => f.enabled)
  let added = 0
  let errors = 0
  for (const f of list) {
    const r = await refreshFeed(handle, f.id, emit)
    added += r.added
    if (r.error)
      errors += 1
  }
  if (emit && list.length > 0)
    emit('rss-updated', { feedId: null, added, errors })
  return { added, errors, feeds: list.length }
}

/**
 * @description 条目入库为论文：复用 papers.addPaper 判重；命中重复把条目标记已入库。
 * @param core 存储根与连接。
 * @param itemId 条目 id。
 * @returns 与 addPaper 同形：成功 { paper }，重复 { duplicate: true, paperId }，其余 { error }。
 */
export function importItem(core: Core, itemId: string): Json {
  const item = getItem(core.handle, itemId)
  if (!item)
    return { error: '条目不存在' }
  if (item.status === 'imported' && item.paperId)
    return { duplicate: true, paperId: item.paperId }
  const feed = getFeed(core.handle, item.feedId)
  const arxivId = arxivIdFromUrl(item.url)
  // 发布时间回填出版日期，避免入库论文缺年份
  const publishedMs = item.publishedAt
    ? Number(item.publishedAt)
    : NaN
  const published = Number.isFinite(publishedMs)
    ? new Date(publishedMs)
    : null
  const payload: Json = {
    title: item.title,
    authors: item.authors,
    abstract: item.summary,
    url: item.url,
    arxiv_id: arxivId,
    venue: feed ? feed.title : null,
    year: published
      ? published.getFullYear()
      : null,
    month: published
      ? published.getMonth() + 1
      : null,
    day: published
      ? published.getDate()
      : null,
  }
  const r = addPaper(core, payload)
  if ((r as { duplicate?: boolean }).duplicate) {
    const pid = (r as { paperId?: string }).paperId ?? null
    markImported(core.handle, itemId, pid)
    return r
  }
  if ((r as { error?: string }).error)
    return r
  const paper = (r as { paper?: { id?: string } }).paper
  if (paper?.id)
    markImported(core.handle, itemId, paper.id)
  return r
}
