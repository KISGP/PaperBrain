// 搜索源 id 契约单点：main 的源实例注册表与 renderer 的源清单都以它为键。
// 新增/改名源时：main 的 Record 注册表缺项即编译错误；renderer 清单的 id 受本类型约束。

/** 全部搜索源 id（聚合顺序与展示顺序各侧自持，id 集合唯一事实源在此）。 */
export const SEARCH_SOURCE_IDS = [
  'arxiv',
  'openalex',
  'crossref',
  'scopus',
  'pubmed',
  'google_scholar',
] as const

/** 搜索源 id。 */
export type SearchSourceId = (typeof SEARCH_SOURCE_IDS)[number]
