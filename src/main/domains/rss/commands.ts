// rss 域命令：订阅源管理、拉取刷新、条目状态与入库。
import type { Cmd } from '../../app/backend'
import type { Json } from '../../infra/db/client'
import log from 'electron-log/main'
import * as settingsRepo from '../settings/service'

import { translate } from '../translate'
import { resolveRssFilter } from './filter'
import * as repo from './repos'
import * as service from './service'

const rssLog = log.scope('rss')

export const commands: Record<string, Cmd> = {
  rss_list_feeds: d => ({
    feeds: repo.listFeeds(d.core.handle, resolveRssFilter(d.core)),
  }),
  rss_add_feed: (d, a) =>
    service.addFeed(
      d.core.handle,
      String(a.url ?? ''),
      a.title
        ? String(a.title)
        : undefined,
      d.emit,
    ),
  rss_update_feed: (d, a) => service.updateFeed(d.core.handle, String(a.id ?? ''), (a.patch ?? {}) as Json),
  rss_delete_feed: (d, a) => {
    const id = String(a.id ?? '')
    const deleted = repo.deleteFeed(d.core.handle, id)
    if (deleted)
      rssLog.info(`RSS 源删除完成: feed=${id} count=1`)
    return { ok: deleted }
  },
  rss_refresh_feed: (d, a) => service.refreshFeed(d.core.handle, String(a.id ?? ''), d.emit),
  rss_refresh_all: d => service.refreshAll(d.core.handle, d.emit),
  rss_list_items: (d, a) =>
    repo.listItems(d.core.handle, a.feedId
      ? String(a.feedId)
      : null, {
      offset: a.offset === undefined
        ? 0
        : Number(a.offset),
      limit: a.limit === undefined
        ? 50
        : Number(a.limit),
      unreadOnly: a.unreadOnly === true,
      filterRegexes: resolveRssFilter(d.core),
    }),
  rss_mark_read: (d, a) => ({
    ok: repo.markRead(d.core.handle, String(a.id ?? '')),
  }),
  rss_mark_all_read: (d, a) => ({
    ok: repo.markAllRead(d.core.handle, a.feedId
      ? String(a.feedId)
      : null),
  }),
  rss_import_item: (d, a) => {
    const r = service.importItem(d.core, String(a.id ?? ''))
    if ((r as { paper?: { id?: string } }).paper?.id)
      d.emit('server-changed', null)
    return r
  },
  rss_translate_item: async (d, a) => {
    const item = repo.getItem(d.core.handle, String(a.id ?? ''))
    if (!item)
      return { ok: false, error: '条目不存在' }
    if (!item.summary.trim())
      return { ok: false, error: '该条目没有摘要' }
    const s = settingsRepo.getSettings(d.core) as Record<string, unknown>
    return translate(d.core.localHandle, item.summary, s, AbortSignal.timeout(30_000))
  },
}
