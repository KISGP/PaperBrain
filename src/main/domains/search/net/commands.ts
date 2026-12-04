import type { Cmd } from '../../../app/backend'
import * as repos from './repos'
import { runSearch } from './run'

/**
 * @description 网络检索 IPC 命令表。
 */
export const commands: Record<string, Cmd> = {
  search_papers: async (d, a) =>
    runSearch(d.core, {
      query: String(a.query ?? ''),
      source: String(a.source ?? ''),
      cursor: a.cursor == null || a.cursor === ''
        ? null
        : String(a.cursor),
      limit: Number(a.limit ?? 20),
      filters: (a.filters ?? null),
    }),

  /* 搜索缓存条数（设置页清理区展示） */
  search_cache_count: d => repos.cacheCount(d.core.localHandle),

  /* 清空搜索缓存 */
  search_cache_clear: (d) => {
    repos.cacheClear(d.core.localHandle)
    return { ok: true }
  },
}
