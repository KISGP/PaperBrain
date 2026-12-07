/**
 * @description 全局聊天 MCP 工具实现面：chat::<chatId> 键空间的只读工具结算（论文库/批注/PDF 正文/RSS/词句/设置/搜索）。
 * 论文库经 papers 域 repo 取数（投影与字典映射不在此重写）；PDF 正文与检索经注入能力面（ChatDataSources）。
 */

import { listPaperAnnotations } from '@main/domains/agent/annotationList'
import { CHAT_SETTINGS_WHITELIST } from '@main/domains/agent/chatToolSchemas'
import { type ChatDataSources } from '@main/domains/agent/types'
import { allGroups, allTags, getPaper, listPapersBrief } from '@main/domains/papers'
import { listFeeds, listItems, resolveRssFilter } from '@main/domains/rss'
import { getSettings } from '@main/domains/settings'
import { list } from '@main/domains/wordbook'
import { type Core } from '@main/infra/core'
import { type DbHandle, type Json } from '@main/infra/db/client'
import { arxivIdFromUrl } from '@shared/arxiv/domain'

/**
 * @description 工具执行依赖：SQLite 句柄（主库）+ 存储上下文（设置双行读取）+ 注入的数据能力面。
 */
export interface ChatToolDeps {
  handle: DbHandle
  core: Core
  dataSources: ChatDataSources
}

/**
 * @description read_paper_text 的单次页数上限。
 */
const TEXT_MAX_PAGES = 10

/**
 * @description RSS 内容过滤正则（settings.rssFilter）源串清单。
 */
function rssFilterRegexes(core: Core): string[] {
  // 与 RSS 命令路径同一防线（resolveRssFilter）：回溯形态校验 + 可编译性过滤，
  // 否则 settings 原始正则直通 SQLite REGEXP，灾难性回溯可挂死主进程
  return resolveRssFilter(core)
}

/**
 * @description 整数参数钳制（缺省值兜底，NaN/越界归界）。
 */
function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n))
    return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * @description 游标偏移参数（cursor=offset 语义）。
 */
function cursorOf(args: Record<string, unknown>): number {
  return clampInt(args.cursor, 0, Number.MAX_SAFE_INTEGER, 0)
}

/**
 * @description 长文本截断（控制工具输出体积）。
 */
export function trunc(s: string, max: number): string {
  const t = s.trim()
  return t.length > max
    ? `${t.slice(0, max)}…`
    : t
}

/**
 * @description 分页清单页的一页取数：papers 域精简清单（主行 + 标签/分组展示名一次成型）。
 */
function paperPage(handle: DbHandle, offset: number, limit: number): { rows: Json[], hasMore: boolean } {
  return listPapersBrief(handle, offset, limit)
}

/**
 * @description get_paper 的输出组装（详情行 + 标签/分组名 + 附件清单；行投影走 papers 域）。
 */
function paperDetail(handle: DbHandle, paperId: string): Json {
  const p = getPaper(handle, paperId)
  if (!p)
    throw new Error('论文不存在')
  const nameOf = new Map(allTags(handle).map(t => [
    String(t.id),
    String(t.name),
  ]))
  const groupNameOf = new Map(allGroups(handle).map(g => [
    String(g.id),
    String(g.name),
  ]))
  const attachments = Array.isArray(p.attachments)
    ? (p.attachments as Array<Record<string, unknown>>).map(a => ({
        fileName: String(a.fileName ?? ''),
        ext: String(a.ext ?? ''),
        isMain: a.isMain === true,
      }))
    : []
  return {
    id: p.id,
    title: p.title ?? '',
    authors: Array.isArray(p.authors)
      ? p.authors
      : [],
    year: p.year ?? null,
    month: p.month ?? null,
    day: p.day ?? null,
    venue: p.venue ?? null,
    abstract: p.abstract ?? '',
    doi: p.doi ?? null,
    arxivId: arxivIdFromUrl(String(p.url ?? '')),
    volume: p.volume ?? null,
    issue: p.issue ?? null,
    pages: p.pages ?? null,
    url: p.url ?? null,
    comment: p.comment ?? '',
    progress: typeof p.progress === 'number'
      ? p.progress
      : null,
    tags: Array.isArray(p.tagIds)
      ? (p.tagIds as string[]).map(id => nameOf.get(id)).filter((n): n is string => !!n)
      : [],
    groups: Array.isArray(p.groupIds)
      ? (p.groupIds as string[]).map(id => groupNameOf.get(id)).filter((n): n is string => !!n)
      : [],
    attachments,
  }
}

/**
 * @description search_papers 输出条目（面向模型与聊天卡片渲染的稳定字段集；abstract 截断控制体积）。
 */
function toSearchCard(it: Record<string, unknown>): Record<string, unknown> {
  return {
    title: String(it.title ?? ''),
    authors: Array.isArray(it.authors)
      ? it.authors
      : [],
    year: it.year ?? null,
    venue: it.venue ?? null,
    abstract: trunc(String(it.abstract ?? ''), 600),
    doi: it.doi ?? null,
    arxivId: it.arxiv_id ?? null,
    pmid: it.pmid ?? null,
    citedBy: it.cited_by ?? null,
    url: it.url ?? null,
  }
}

/**
 * @description 全局聊天工具结算入口（桥按 docKey 前缀路由到这里）；失败统一转 {ok:false, reason}。
 */
export async function handleChatToolCall(
  deps: ChatToolDeps,
  tool: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { handle, core, dataSources } = deps
  try {
    switch (tool) {
      case 'list_papers': {
        const offset = cursorOf(args)
        const limit = clampInt(args.limit, 1, 50, 20)
        const { rows, hasMore } = paperPage(handle, offset, limit)
        return {
          ok: true,
          text: JSON.stringify({
            papers: rows,
            next: hasMore
              ? offset + limit
              : null,
          }),
        }
      }
      case 'get_paper': {
        const paperId = String(args.paperId ?? '')
        if (!paperId)
          throw new Error('paperId 必填')
        return {
          ok: true,
          text: JSON.stringify(paperDetail(handle, paperId)),
        }
      }
      case 'list_paper_annotations': {
        const paperId = String(args.paperId ?? '')
        if (!paperId)
          throw new Error('paperId 必填')
        const fileName = args.fileName
          ? String(args.fileName)
          : ''
        const r = listPaperAnnotations(handle, paperId, fileName, args.onlyEmpty === true)
        if (!r.attached)
          throw new Error('该论文没有可读附件')
        return {
          ok: true,
          text: JSON.stringify({ total: r.total, annotations: r.annotations }),
        }
      }
      case 'read_paper_text': {
        const paperId = String(args.paperId ?? '')
        if (!paperId)
          throw new Error('paperId 必填')
        const from = clampInt(args.fromPage, 1, Number.MAX_SAFE_INTEGER, 1)
        const requestedTo = clampInt(args.toPage, 1, Number.MAX_SAFE_INTEGER, from + TEXT_MAX_PAGES - 1)
        const to = Math.min(requestedTo, from + TEXT_MAX_PAGES - 1)
        const r = await dataSources.paperText.readPages(paperId, from, to)
        return {
          ok: true,
          text: JSON.stringify({
            totalPages: r.totalPages,
            pages: r.pages,
            truncated: to < requestedTo,
            note: to < requestedTo
              ? `单次最多 ${TEXT_MAX_PAGES} 页，已截断；继续读下一区间时 fromPage 传 ${to + 1}`
              : undefined,
          }),
        }
      }
      case 'list_rss_feeds': {
        const regexes = rssFilterRegexes(core)
        const feeds = listFeeds(handle, regexes)
        return {
          ok: true,
          text: JSON.stringify({
            feeds: feeds.map(f => ({
              id: f.id,
              title: f.title,
              url: f.url,
              enabled: f.enabled,
              unread: f.unreadCount,
              lastError: f.lastError,
            })),
          }),
        }
      }
      case 'list_rss_items': {
        const feedId = args.feedId
          ? String(args.feedId)
          : null
        const offset = cursorOf(args)
        const limit = clampInt(args.limit, 1, 50, 30)
        const { items, total } = listItems(handle, feedId, {
          offset,
          limit,
          filterRegexes: rssFilterRegexes(core),
        })
        return {
          ok: true,
          text: JSON.stringify({
            total,
            next: offset + items.length < total
              ? offset + items.length
              : null,
            items: items.map(it => ({
              id: it.id,
              title: it.title,
              authors: it.authors,
              summary: trunc(it.summary, 400),
              url: it.url,
              publishedAt: it.publishedAt,
              unread: it.unread,
              status: it.status,
            })),
          }),
        }
      }
      case 'list_wordbook': {
        const offset = cursorOf(args)
        const limit = clampInt(args.limit, 1, 100, 50)
        const all = list(handle)
        const page = all.slice(offset, offset + limit)
        return {
          ok: true,
          text: JSON.stringify({
            total: all.length,
            next: offset + page.length < all.length
              ? offset + page.length
              : null,
            items: page.map(w => ({ id: w.id, text: w.text, meaning: w.meaning })),
          }),
        }
      }
      case 'get_settings': {
        const requested = Array.isArray(args.keys)
          ? args.keys.map(k => String(k))
          : null
        const settings = getSettings(core)
        const keys = CHAT_SETTINGS_WHITELIST.filter(k => !requested || requested.includes(k))
        const unknownKeys = requested?.filter(k => !(CHAT_SETTINGS_WHITELIST as readonly string[]).includes(k)) ?? []
        return {
          ok: true,
          text: JSON.stringify({
            settings: Object.fromEntries(keys.map(k => [k, settings[k]])),
            note: unknownKeys.length
              ? `不可读键已忽略：${unknownKeys.join('、')}`
              : undefined,
          }),
        }
      }
      case 'search_papers': {
        const srcId = String(args.source ?? '')
        if (!srcId)
          throw new Error('source 必填')
        const res = (await dataSources.search.run({
          query: String(args.query ?? ''),
          source: srcId,
          cursor: args.cursor == null || args.cursor === ''
            ? null
            : String(args.cursor),
          limit: clampInt(args.limit, 1, 20, 10),
          filters: null,
        })) as { source?: string, items?: Array<Record<string, unknown>>, has_more?: boolean, next?: string | null }
        return {
          ok: true,
          text: JSON.stringify({
            source: res.source ?? srcId,
            hasMore: res.has_more === true,
            next: res.next ?? null,
            results: (res.items ?? []).map(toSearchCard),
          }),
        }
      }
      default:
        throw new Error(`未知工具 ${tool}`)
    }
  }
  catch (err) {
    return {
      ok: false,
      reason: err instanceof Error
        ? err.message
        : String(err),
    }
  }
}
