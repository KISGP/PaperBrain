/**
 * @description 检索执行核心：源启用校验 + Key 装配 + 单源检索 + 整页超时 + TTL 结果缓存。
 * IPC 命令（commands.ts）与 MCP 全局搜索工具共用此路径。
 */

import type { SearchCacheKey } from '@main/domains/search/net/repos'
import type { SearchPage } from '@main/domains/search/net/types'
import type { Core } from '@main/infra/core'
import type { SearchFilters } from '@shared/search/filters'
import { findSource } from '@main/domains/search/net/registry'
import { cacheGet, cachePurgeExpired, cacheSet } from '@main/domains/search/net/repos'
import { getSettings } from '@main/domains/settings'
import { filtersKey, hasActiveFilters } from '@shared/search/filters'
import { sourceConsumesFilters } from '@shared/search/net/capabilities'
import { SEARCH_API_KEY_SETTINGS } from '@shared/search/net/keys'

/**
 * @description 单页检索和元数据拉取的超时时限；对端未响应时返回可读的超时错误，并结束调用。
 */
const SEARCH_TIMEOUT_MS = 20_000

/**
 * @description 超时中止识别：AbortSignal.timeout 触发的错误名（区分于取消与网络错误）。
 */
function isTimeoutAbort(e: unknown): boolean {
  const err = e as { name?: string, message?: string } | null
  return err?.name === 'TimeoutError' || /timed?\s?out/i.test(err?.message ?? '')
}

/**
 * @description 过期清扫已执行标记：应用启动后首次启用缓存的检索时清扫一次，进程内不重复。
 */
let cachePurged = false

/**
 * @description 执行一次单源检索：校验源启用态（settings.searchSources，缺省视为启用）与筛选合法性，
 *   按设置装配 API Key，20s 整页超时；settings.searchCacheTtl>0 时走 TTL 结果缓存
 *   （同源同词同筛选同游标同页长在 TTL 内命中秒回，失败/超时不缓存、空页缓存）。
 * @throws 源停用、未知源、纯筛选不被支持、超时或网络错误时抛错。
 */
export async function runSearch(
  core: Core,
  a: { query: string, source: string, cursor: string | null, limit: number, filters?: SearchFilters | null },
): Promise<SearchPage> {
  const query = a.query.trim()
  const filters = a.filters ?? null
  const srcId = a.source
  const cursor = a.cursor == null || a.cursor === ''
    ? null
    : a.cursor
  const settings = getSettings(core)
  const enableMap = settings.searchSources as Record<string, { enabled?: boolean }> | undefined
  if (enableMap?.[srcId]?.enabled === false)
    throw new Error(`搜索源已停用: ${srcId}`)
  const source = findSource(
    srcId,
    settings[SEARCH_API_KEY_SETTINGS.elsevier] as string | undefined,
    settings[SEARCH_API_KEY_SETTINGS.pubmed] as string | undefined,
    settings[SEARCH_API_KEY_SETTINGS.openalex] as string | undefined,
  )
  if (!source)
    throw new Error(`未知搜索源: ${srcId}`)
  // 纯筛选检索：至少一项已填筛选必须被该源执行（原生或近似），否则明确拒绝而非发空查询
  if (!query) {
    if (!hasActiveFilters(filters))
      throw new Error('请输入搜索关键词')
    if (!sourceConsumesFilters(source.capabilities, filters)) {
      throw new Error('当前搜索源不支持所选筛选条件')
    }
  }
  // TTL 缓存（0=禁用）；首次启用时清扫过期条目（阈值按当前 TTL）
  const ttlMin = Math.round(Number(settings.searchCacheTtl))
  const ttlMs = Number.isFinite(ttlMin) && ttlMin > 0
    ? ttlMin * 60_000
    : 0
  const cutoff = Date.now() - ttlMs
  let key: SearchCacheKey | null = null
  if (ttlMs > 0) {
    if (!cachePurged) {
      cachePurgeExpired(core.localHandle, cutoff)
      cachePurged = true
    }
    key = {
      source: srcId,
      query,
      filters: filtersKey(filters),
      cursor: cursor ?? '',
      perPage: a.limit,
    }
    const hit = cacheGet(core.localHandle, key, cutoff)
    if (hit)
      return hit
  }
  try {
    const page = await source.search(query, cursor, a.limit, filters ?? undefined, AbortSignal.timeout(SEARCH_TIMEOUT_MS))
    if (key)
      cacheSet(core.localHandle, key, page)
    return page
  }
  catch (e) {
    if (isTimeoutAbort(e))
      throw new Error(`搜索超时（${SEARCH_TIMEOUT_MS / 1000}s），请稍后重试`)
    throw e
  }
}
