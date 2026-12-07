/**
 * @description 搜索能力契约：各检索源对高级筛选各维度的执行方式（native / approximate / unsupported）。
 * main 的查询组装与 renderer 的降级提示、纯筛选路由共用此表，避免两侧各自维护映射口径。
 */

import { type SearchField, type SearchFilters, type SearchOperator, type SearchSort } from '@shared/search/filters'

/**
 * @description 能力执行方式：native = 原生支持，approximate = 近似映射，unsupported = 不执行。
 */
export type CapabilityLevel = 'native' | 'approximate' | 'unsupported'

/**
 * @description 单项能力描述。
 */
export interface SearchCapability {
  /** 执行方式 */
  level: CapabilityLevel
  /** 近似或不支持时的具体行为（native 可省略） */
  note?: string
}

/**
 * @description 日期区间能力：附带源可表达的日期精度。
 */
export interface SearchDateRangeCapability extends SearchCapability {
  /** 日期精度：day = 年月日，year = 仅年份 */
  precision: 'day' | 'year'
}

/**
 * @description 源的高级搜索能力描述。
 */
export interface SearchSourceCapabilities {
  /** 是否消费任一生效筛选（false = 纯筛选请求不派发） */
  advanced: boolean
  /** 字段限定执行方式（all = 不限字段关键词） */
  fields: Record<SearchField, SearchCapability>
  /** 行间连接词执行方式 */
  operators: Record<SearchOperator, SearchCapability>
  /** 分类多选执行方式 */
  categories: SearchCapability
  /** 日期区间执行方式与精度 */
  dateRange: SearchDateRangeCapability
  /** 排序执行方式 */
  sorts: Record<SearchSort, SearchCapability>
}

/**
 * @description 原生能力常量（多处复用以保持表体紧凑）。
 */
const NATIVE: SearchCapability = { level: 'native' }

/**
 * @description 不支持能力常量。
 */
const UNSUPPORTED: SearchCapability = { level: 'unsupported' }

/**
 * @description 各源能力表（键 = 源 id，与 findSource 注册表对齐）。
 */
export const SEARCH_CAPABILITIES = {
  arxiv: {
    advanced: true,
    fields: {
      all: NATIVE,
      ti: NATIVE,
      au: NATIVE,
      abs: NATIVE,
      co: NATIVE,
      jr: NATIVE,
    },
    operators: { AND: NATIVE, OR: NATIVE, ANDNOT: NATIVE },
    categories: NATIVE,
    dateRange: { level: 'native', precision: 'day' },
    sorts: { relevance: NATIVE, submittedDesc: NATIVE, updatedDesc: NATIVE },
  },
  openalex: {
    advanced: true,
    fields: {
      all: NATIVE,
      ti: NATIVE,
      au: NATIVE,
      abs: NATIVE,
      co: { level: 'approximate', note: '按标题与摘要检索' },
      jr: NATIVE,
    },
    operators: {
      AND: NATIVE,
      OR: { level: 'approximate', note: '按 AND 合并' },
      ANDNOT: { level: 'approximate', note: '按 AND 合并（不排除）' },
    },
    categories: UNSUPPORTED,
    dateRange: { level: 'native', precision: 'day' },
    sorts: {
      relevance: NATIVE,
      submittedDesc: NATIVE,
      updatedDesc: { level: 'unsupported', note: '免费层不提供更新日期' },
    },
  },
  crossref: {
    advanced: true,
    fields: {
      all: NATIVE,
      ti: { level: 'approximate', note: '按题录字段检索' },
      au: NATIVE,
      abs: { level: 'approximate', note: '按题录字段检索' },
      co: { level: 'approximate', note: '按题录字段检索' },
      jr: NATIVE,
    },
    operators: {
      AND: NATIVE,
      OR: { level: 'approximate', note: '按 AND 合并' },
      ANDNOT: { level: 'approximate', note: '按 AND 合并（不排除）' },
    },
    categories: UNSUPPORTED,
    dateRange: { level: 'native', precision: 'day' },
    sorts: {
      relevance: NATIVE,
      submittedDesc: NATIVE,
      updatedDesc: { level: 'unsupported', note: '无更新日期字段' },
    },
  },
  scopus: {
    advanced: true,
    fields: {
      all: NATIVE,
      ti: NATIVE,
      au: NATIVE,
      abs: NATIVE,
      co: { level: 'approximate', note: '按标题-摘要-关键词检索' },
      jr: NATIVE,
    },
    operators: { AND: NATIVE, OR: NATIVE, ANDNOT: NATIVE },
    categories: UNSUPPORTED,
    dateRange: { level: 'approximate', precision: 'year', note: '按年份粒度过滤' },
    sorts: {
      relevance: NATIVE,
      submittedDesc: NATIVE,
      updatedDesc: { level: 'unsupported', note: '无更新日期字段' },
    },
  },
  pubmed: {
    advanced: true,
    fields: {
      all: NATIVE,
      ti: NATIVE,
      au: NATIVE,
      abs: { level: 'approximate', note: '标题与摘要' },
      co: { level: 'approximate', note: '全字段检索' },
      jr: NATIVE,
    },
    operators: { AND: NATIVE, OR: NATIVE, ANDNOT: NATIVE },
    categories: UNSUPPORTED,
    dateRange: { level: 'native', precision: 'day' },
    sorts: {
      relevance: NATIVE,
      submittedDesc: NATIVE,
      updatedDesc: { level: 'unsupported', note: '无更新日期字段' },
    },
  },
  google_scholar: {
    advanced: false,
    fields: {
      all: UNSUPPORTED,
      ti: UNSUPPORTED,
      au: UNSUPPORTED,
      abs: UNSUPPORTED,
      co: UNSUPPORTED,
      jr: UNSUPPORTED,
    },
    operators: { AND: UNSUPPORTED, OR: UNSUPPORTED, ANDNOT: UNSUPPORTED },
    categories: UNSUPPORTED,
    dateRange: { level: 'unsupported', precision: 'day' },
    sorts: { relevance: UNSUPPORTED, submittedDesc: UNSUPPORTED, updatedDesc: UNSUPPORTED },
  },
} satisfies Record<string, SearchSourceCapabilities>

/**
 * @description 按源 id 取能力描述。
 * @param id 源 id。
 * @returns 能力描述；未注册源返回 null。
 */
export function sourceCapabilities(id: string): SearchSourceCapabilities | null {
  const table = SEARCH_CAPABILITIES as Record<string, SearchSourceCapabilities>
  return table[id] ?? null
}

/**
 * @description 判定源是否执行某字段限定。
 * @param caps 源能力描述。
 * @param field 字段限定。
 * @returns 非 unsupported 即为执行（含近似映射）。
 */
export function sourceSupportsField(caps: SearchSourceCapabilities, field: SearchField): boolean {
  return caps.fields[field].level !== 'unsupported'
}

/**
 * @description 判定源是否执行某排序键。
 * @param caps 源能力描述。
 * @param sort 排序键。
 * @returns 非 unsupported 即为执行（含近似映射）。
 */
export function sourceSupportsSort(caps: SearchSourceCapabilities, sort: SearchSort): boolean {
  return caps.sorts[sort].level !== 'unsupported'
}

/**
 * @description 判定源是否消费任一生效筛选（纯筛选检索的派发与入口校验共用）。
 * @param caps 源能力描述。
 * @param filters 结构化筛选。
 * @returns 至少一项已填筛选被执行（原生或近似）时为 true；排序不计入。
 */
export function sourceConsumesFilters(
  caps: SearchSourceCapabilities,
  filters: SearchFilters | null | undefined,
): boolean {
  if (!caps.advanced || !filters)
    return false
  for (const c of filters.conditions ?? []) {
    if (c.text.trim() && sourceSupportsField(caps, c.field))
      return true
  }
  if ((filters.categories?.length ?? 0) > 0 && caps.categories.level !== 'unsupported')
    return true
  if ((filters.dateFrom || filters.dateTo) && caps.dateRange.level !== 'unsupported')
    return true
  return false
}
