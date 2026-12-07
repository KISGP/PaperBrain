import { type Cmd } from '@main/app/backend'
import { cacheClear, cacheCount } from '@main/domains/search/net/repos'
import { runSearch } from '@main/domains/search/net/run'
import { type SearchCondition, type SearchFilters } from '@shared/search/filters'

/**
 * @description IPC 入口的 filters 形状规整：数组型字段仅收数组、标量字段仅收非空字符串，形状不合规的成员剔除或回落，保证下游 normalizeFilters 只见合法形状。
 * @param v 跨进程传入的原始 filters 参数（不可信输入）。
 * @returns 规整后的筛选对象；整体非对象或不含任何有效键时为 null。
 */
function sanitizeFiltersInput(v: unknown): SearchFilters | null {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return null
  const f = v as Partial<SearchFilters>
  const out: SearchFilters = {}
  if (Array.isArray(f.conditions)) {
    const rows: SearchCondition[] = []
    for (const c of f.conditions) {
      if (!c || typeof c !== 'object')
        continue
      const op = c.op === 'AND' || c.op === 'OR' || c.op === 'ANDNOT'
        ? (c.op)
        : undefined
      rows.push({
        field: typeof c.field === 'string'
          ? c.field
          : 'all',
        text: typeof c.text === 'string'
          ? c.text
          : '',
        ...(op
          ? { op }
          : {}),
      })
    }
    out.conditions = rows
  }
  if (Array.isArray(f.categories))
    out.categories = f.categories.map(String)
  if (typeof f.dateFrom === 'string' && f.dateFrom)
    out.dateFrom = f.dateFrom
  if (typeof f.dateTo === 'string' && f.dateTo)
    out.dateTo = f.dateTo
  if (typeof f.sort === 'string' && f.sort)
    out.sort = f.sort
  return Object.keys(out).length
    ? out
    : null
}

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
      filters: sanitizeFiltersInput(a.filters),
    }),

  /* 搜索缓存条数（设置页清理区展示） */
  search_cache_count: d => cacheCount(d.core.localHandle),

  /* 清空搜索缓存 */
  search_cache_clear: (d) => {
    cacheClear(d.core.localHandle)
    return { ok: true }
  },
}
