/**
 * @description 「全部」聚合：多身份键合并、来源字段补全、跨源名次融合（RRF）与日期排序。
 * 纯函数：输入为各源当前已加载条目，输出合并后的可展示列表（分页追加后重新计算）。
 */

import type { SearchSourceDef } from '@renderer/features/search/net/lib/sources'
import type { SearchSort } from '@shared/search/filters'
import type { SearchSourceId } from '@shared/search/net/sources'
import type { SearchItem } from '@shared/search/net/types'
import {
  arxivKey,
  doiKey,
  firstAuthorTokens,
  itemDateValue,
  itemYear,
  pmidKey,
  titleKey,
} from '@renderer/features/search/net/lib/identity'
import { sourceCapabilities, sourceSupportsSort } from '@shared/search/net/capabilities'

/**
 * @description 合并后的检索条目：保留主来源、全部来源、来源内名次与各源引用数。
 */
export interface MergedSearchItem extends SearchItem {
  /** 主来源（注册表顺序中最先出现该记录的源） */
  __source: string
  /** 全部贡献来源（注册表顺序） */
  __sources: string[]
  /** 各来源内的名次（0 起） */
  __ranks: Record<string, number>
  /** 各来源引用数（口径不合并） */
  __citations: Record<string, number>
  /** cited_by 的提供来源 */
  __citationSource?: string
  /** RRF 融合分数 */
  __rrf: number
  /** 记录稳定键（列表渲染 key） */
  __key: string
}

/**
 * @description 条目在某来源中的原始位置。
 */
interface Entry {
  source: string
  rank: number
  item: SearchItem
}

/**
 * @description 身份簇：同一论文的多来源条目与已归并的身份键。
 */
interface Cluster {
  seq: number
  entries: Entry[]
  strong: Set<string>
  titles: Set<string>
  years: Set<number>
  authors: Set<string>
}

/**
 * @description RRF 常数（标准取值 60）。
 */
const RRF_K = 60

/**
 * @description 非空字符串取值。
 * @param v 任意值。
 * @returns trim 后非空字符串；否则 null。
 */
function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim()
    ? v.trim()
    : null
}

/**
 * @description 判断新条目的强键与簇内同类型强键是否冲突（两边都有值且无交集）。
 * @param cluster 候选簇。
 * @param strongKeys 新条目的强键。
 * @param prefix 键前缀（doi: / arxiv: / pmid:）。
 * @returns 存在同类型互斥标识时为 true。
 */
function strongConflict(cluster: Cluster, strongKeys: string[], prefix: string): boolean {
  const mine = strongKeys.filter(k => k.startsWith(prefix))
  if (!mine.length)
    return false
  const theirs = [...cluster.strong].filter(k => k.startsWith(prefix))
  if (!theirs.length)
    return false
  return !mine.some(k => theirs.includes(k))
}

/**
 * @description 标题弱键匹配确认：强键无冲突，且年份或第一作者至少一项可比对并一致。
 * @param cluster 候选簇。
 * @param item 新条目。
 * @param strongKeys 新条目的强键。
 * @returns 可以按标题并入时为 true。
 */
function titleCompatible(cluster: Cluster, item: SearchItem, strongKeys: string[]): boolean {
  if (strongConflict(cluster, strongKeys, 'doi:'))
    return false
  if (strongConflict(cluster, strongKeys, 'arxiv:'))
    return false
  if (strongConflict(cluster, strongKeys, 'pmid:'))
    return false
  const year = itemYear(item)
  if (year != null && cluster.years.size > 0 && !cluster.years.has(year))
    return false
  const tokens = firstAuthorTokens(item)
  if (tokens.length > 0 && cluster.authors.size > 0 && !tokens.some(t => cluster.authors.has(t))) {
    return false
  }
  const yearCompared = year != null && cluster.years.size > 0
  const authorCompared = tokens.length > 0 && cluster.authors.size > 0
  return yearCompared || authorCompared
}

/**
 * @description 把条目并入簇并补齐年份/作者比对集合。
 * @param cluster 目标簇。
 * @param entry 新条目。
 */
function addEntry(cluster: Cluster, entry: Entry): void {
  cluster.entries.push(entry)
  const year = itemYear(entry.item)
  if (year != null)
    cluster.years.add(year)
  for (const t of firstAuthorTokens(entry.item)) cluster.authors.add(t)
}

/**
 * @description 把被连接到的簇并入目标簇，并改写强键与标题索引指向。
 * @param target 保留的簇。
 * @param other 被吸收的簇。
 * @param strongIndex 强键索引。
 * @param titleIndex 标题索引。
 */
function absorb(
  target: Cluster,
  other: Cluster,
  strongIndex: Map<string, Cluster>,
  titleIndex: Map<string, Cluster[]>,
): void {
  if (target === other)
    return
  for (const e of other.entries) target.entries.push(e)
  for (const k of other.strong) {
    target.strong.add(k)
    strongIndex.set(k, target)
  }
  for (const t of other.titles) {
    target.titles.add(t)
    const list = titleIndex.get(t)
    if (!list)
      continue
    const i = list.indexOf(other)
    if (i >= 0)
      list.splice(i, 1)
    if (!list.includes(target))
      list.push(target)
    if (!list.length)
      titleIndex.delete(t)
  }
  for (const y of other.years) target.years.add(y)
  for (const a of other.authors) target.authors.add(a)
}

/**
 * @description 标题索引登记。
 * @param index 标题索引。
 * @param key 标题键。
 * @param cluster 目标簇。
 */
function addTitleRef(index: Map<string, Cluster[]>, key: string, cluster: Cluster): void {
  const list = index.get(key)
  if (!list)
    index.set(key, [cluster])
  else if (!list.includes(cluster))
    list.push(cluster)
}

/**
 * @description 书目完整度评分（出处 / 卷 / 期 / 页码的非空项数）。
 * @param item 检索条目。
 * @returns 评分（越大越完整）。
 */
function bibScore(item: SearchItem): number {
  let n = 0
  for (const v of [
    item.venue,
    item.volume,
    item.issue,
    item.pages,
  ]) {
    if (text(v))
      n++
  }
  return n
}

/**
 * @description 按条目顺序取首个非空文本。
 * @param entries 已排序条目。
 * @param pick 取值函数。
 * @returns 首个非空值；全空返回 null。
 */
function firstText(entries: Entry[], pick: (item: SearchItem) => unknown): string | null {
  for (const e of entries) {
    const v = text(pick(e.item))
    if (v)
      return v
  }
  return null
}

/**
 * @description 取值时优先书目完整记录的文本。
 * @param bib 书目最完整的条目。
 * @param entries 已排序条目。
 * @param pick 取值函数。
 * @returns bib 非空值，否则首个非空值。
 */
function bibText(bib: Entry, entries: Entry[], pick: (item: SearchItem) => unknown): string | null {
  return text(pick(bib.item)) ?? firstText(entries, pick)
}

/**
 * @description 把身份簇合并为展示条目：主记录非空值优先，书目字段取最完整记录，预印本字段取 arXiv 值。
 * @param cluster 身份簇。
 * @param order 来源注册表顺序（source → index）。
 * @returns 合并条目。
 */
function mergeCluster(cluster: Cluster, order: Map<string, number>): MergedSearchItem {
  const entries = [...cluster.entries].sort(
    (a, b) => (order.get(a.source) ?? 0) - (order.get(b.source) ?? 0) || a.rank - b.rank,
  )
  const primary = entries[0]
  let bib = entries[0]
  for (const e of entries) {
    if (bibScore(e.item) > bibScore(bib.item))
      bib = e
  }
  const arxivEntry
    = entries.find(e => e.source === 'arxiv' && text(e.item.arxiv_id))
      ?? entries.find(e => text(e.item.arxiv_id))
  const pubmedEntry
    = entries.find(e => e.source === 'pubmed' && text(e.item.pmid))
      ?? entries.find(e => text(e.item.pmid))
  const arxivComment
    = entries.find(e => e.source === 'arxiv' && text(e.item.comment))
      ?? entries.find(e => text(e.item.comment))

  const citations: Record<string, number> = {}
  let citedBy: number | null = null
  let citationSource: string | undefined
  for (const e of entries) {
    const v = e.item.cited_by
    if (typeof v === 'number' && Number.isFinite(v)) {
      citations[e.source] ??= v
      if (citedBy == null) {
        citedBy = v
        citationSource = e.source
      }
    }
  }

  const sources: string[] = []
  const ranks: Record<string, number> = {}
  for (const e of entries) {
    if (ranks[e.source] == null) {
      ranks[e.source] = e.rank
      sources.push(e.source)
    }
  }
  let rrf = 0
  for (const r of Object.values(ranks)) rrf += 1 / (RRF_K + r + 1)

  const authorsEntry = entries.find(e => Array.isArray(e.item.authors) && e.item.authors.length > 0)
  // 日期三元组取自同一记录（主记录有年份时用主记录），避免跨记录拼出矛盾日期
  const dateEntry = entries.find(e => itemYear(e.item) != null) ?? primary
  const dateYear = itemYear(dateEntry.item)
  const dateMonth = typeof dateEntry.item.month === 'number'
    ? dateEntry.item.month
    : null
  const dateDay = typeof dateEntry.item.day === 'number'
    ? dateEntry.item.day
    : null

  return {
    ...primary.item,
    title: firstText(entries, it => it.title) ?? '',
    authors: authorsEntry
      ? [
          ...(authorsEntry.item.authors ?? []),
        ]
      : [],
    year: dateYear,
    month: dateMonth,
    day: dateDay,
    venue: bibText(bib, entries, it => it.venue),
    abstract: firstText(entries, it => it.abstract),
    doi: firstText(entries, it => it.doi),
    arxiv_id: arxivEntry
      ? text(arxivEntry.item.arxiv_id)
      : null,
    pmid: pubmedEntry
      ? text(pubmedEntry.item.pmid)
      : null,
    cited_by: citedBy,
    comment: arxivComment
      ? text(arxivComment.item.comment)
      : null,
    url: firstText(entries, it => it.url),
    volume: bibText(bib, entries, it => it.volume),
    issue: bibText(bib, entries, it => it.issue),
    pages: bibText(bib, entries, it => it.pages),
    updated_at: firstText(entries, it => it.updated_at),
    __source: primary.source,
    __sources: sources,
    __ranks: ranks,
    __citations: citations,
    __citationSource: citationSource,
    __rrf: rrf,
    __key: `c${cluster.seq}`,
  }
}

/**
 * @description 条目的最佳来源名次（最小名次与其来源）。
 * @param item 合并条目。
 * @returns 最佳名次与来源。
 */
function bestRank(item: MergedSearchItem): { rank: number, source: string } {
  let best = { rank: Number.POSITIVE_INFINITY, source: '' }
  for (const [s, r] of Object.entries(item.__ranks)) {
    if (r < best.rank)
      best = { rank: r, source: s }
  }
  return best
}

/**
 * @description 相关度基序：RRF 降序 → 最佳来源名次升序 → 注册表来源顺序 → 来源内名次。
 * @param a 条目 A。
 * @param b 条目 B。
 * @param order 来源注册表顺序。
 * @returns 比较结果。
 */
function compareBase(a: MergedSearchItem, b: MergedSearchItem, order: Map<string, number>): number {
  if (a.__rrf !== b.__rrf)
    return b.__rrf - a.__rrf
  const ra = bestRank(a)
  const rb = bestRank(b)
  if (ra.rank !== rb.rank)
    return ra.rank - rb.rank
  const oa = order.get(a.__source) ?? 0
  const ob = order.get(b.__source) ?? 0
  if (oa !== ob)
    return oa - ob
  return (a.__ranks[a.__source] ?? 0) - (b.__ranks[b.__source] ?? 0)
}

/**
 * @description 聚合各源当前已加载条目：多身份键合并 + 来源字段补全 + 排序融合。
 * @param sourceIds 当前实际参与检索的源（注册表顺序）。
 * @param bySource 各源已加载条目（来源内原始顺序）。
 * @param sort 排序键（缺省 relevance）。
 * @returns 合并后的展示列表；单源保持来源原始顺序。
 */
export function aggregateItems(
  sourceIds: string[],
  bySource: Record<string, SearchItem[]>,
  sort?: SearchSort,
): MergedSearchItem[] {
  const order = new Map(sourceIds.map((id, i) => [id, i]))
  const clusters: Cluster[] = []
  const absorbed = new Set<Cluster>()
  const strongIndex = new Map<string, Cluster>()
  const titleIndex = new Map<string, Cluster[]>()
  let seq = 0

  for (const source of sourceIds) {
    const items = bySource[source] ?? []
    for (let rank = 0; rank < items.length; rank++) {
      const item = items[rank]
      const entry: Entry = { source, rank, item }
      const strongKeys = [
        doiKey(item.doi),
        arxivKey(item.arxiv_id),
        pmidKey(item.pmid),
      ].filter(
        (k): k is string => !!k,
      )
      const tKey = titleKey(item.title)
      const candidates = new Set<Cluster>()
      for (const k of strongKeys) {
        const c = strongIndex.get(k)
        if (c)
          candidates.add(c)
      }
      if (tKey) {
        for (const c of [
          ...(titleIndex.get(tKey) ?? []),
        ]) {
          if (titleCompatible(c, item, strongKeys))
            candidates.add(c)
        }
      }
      let cluster: Cluster
      if (!candidates.size) {
        cluster = {
          seq: seq++,
          entries: [],
          strong: new Set(),
          titles: new Set(),
          years: new Set(),
          authors: new Set(),
        }
        clusters.push(cluster)
      }
      else {
        cluster = [...candidates].sort((a, b) => a.seq - b.seq)[0]
        for (const other of candidates) {
          if (other === cluster)
            continue
          absorb(cluster, other, strongIndex, titleIndex)
          absorbed.add(other)
        }
      }
      addEntry(cluster, entry)
      for (const k of strongKeys) {
        cluster.strong.add(k)
        strongIndex.set(k, cluster)
      }
      if (tKey) {
        cluster.titles.add(tKey)
        addTitleRef(titleIndex, tKey, cluster)
      }
    }
  }

  let list = clusters
    .filter(c => !absorbed.has(c))
    .map(c => mergeCluster(c, order))

  const sortKey = sort ?? 'relevance'
  if (sortKey === 'updatedDesc') {
    list = list.filter(m => !!text(m.updated_at))
  }
  // 单源由 API 按排序键返回，保持来源原始顺序（含去重后的相对次序）
  if (sourceIds.length <= 1)
    return list
  if (sortKey === 'submittedDesc') {
    return list.sort((a, b) => {
      const da = itemDateValue(a)
      const db = itemDateValue(b)
      if (da == null && db == null)
        return compareBase(a, b, order)
      if (da == null)
        return 1
      if (db == null)
        return -1
      if (db !== da)
        return db - da
      return compareBase(a, b, order)
    })
  }
  if (sortKey === 'updatedDesc') {
    return list.sort((a, b) => {
      const ua = text(a.updated_at) ?? ''
      const ub = text(b.updated_at) ?? ''
      if (ua !== ub)
        return ub.localeCompare(ua)
      return compareBase(a, b, order)
    })
  }
  return list.sort((a, b) => compareBase(a, b, order))
}

/**
 * @description 结果区视图输入（store 与组件态切片）。
 */
export interface ResultViewInput {
  /** 来源选择（"all" 或单源 id）。 */
  sel: string
  /** 当前启用且可用的源定义（注册表顺序；启用集过滤与排序提示用）。 */
  enabledDefs: SearchSourceDef[]
  /** 本轮实际派发的源（store.queryIds）。 */
  queryIds: string[]
  /** 本轮提交时的排序键。 */
  querySort?: SearchSort
  /** 各源状态表（store.sources）。 */
  sources: Record<string, { items?: SearchItem[], loading?: boolean, hasMore?: boolean, error?: string }>
}

/**
 * @description 结果区派生视图。
 */
export interface ResultView {
  /** 展示范围 = 本轮实际检索的源 ∩ 当前启用集；单源模式再收窄到所选源（未参与本轮检索则为空）。 */
  viewIds: string[]
  /** 聚合后的展示列表。 */
  list: MergedSearchItem[]
  /** 展示范围内是否有源在加载。 */
  loading: boolean
  /** 展示范围内是否任一源还有下一页。 */
  anyMore: boolean
  /** 展示范围内首个非空错误。 */
  sourceError: string
  /** updatedDesc 排序在聚合模式下的人话提示；其余场景为 null。 */
  sortNote: string | null
}

/**
 * @description 由 store 切片派生结果区视图（聚合与排序提示收拢在 lib，组件不再内联拼装）。
 * @param input store 与组件态切片。
 * @returns 结果区视图。
 */
export function resultView(input: ResultViewInput): ResultView {
  const { sel, enabledDefs, queryIds, querySort, sources } = input
  const enabledIds = enabledDefs.map(d => d.id)
  const viewIds = sel === 'all'
    ? queryIds.filter(id => enabledIds.includes(id as SearchSourceId))
    : queryIds.filter(id => id === sel)
  const bySource: Record<string, SearchItem[]> = {}
  for (const id of viewIds) bySource[id] = sources[id]?.items || []
  const list = aggregateItems(viewIds, bySource, querySort)
  const loading = viewIds.some(id => sources[id]?.loading)
  const anyMore = viewIds.some(id => sources[id]?.hasMore)
  const sourceError = viewIds.map(id => sources[id]?.error).find(Boolean) ?? ''
  // 更新日期排序只含真实提供更新日期的来源，其余来源不参与本次检索
  const sortNote = querySort !== 'updatedDesc' || sel !== 'all'
    ? null
    : (() => {
        const supporting = enabledDefs
          .filter((d) => {
            const caps = sourceCapabilities(d.id)
            return caps
              ? sourceSupportsSort(caps, 'updatedDesc')
              : false
          })
          .map(d => d.label)
        return supporting.length
          ? `更新日期排序仅含 ${supporting.join('、')} 的结果，其他来源不提供更新日期。`
          : '没有来源支持更新日期排序。'
      })()
  return {
    viewIds,
    list,
    loading,
    anyMore,
    sourceError,
    sortNote,
  }
}
