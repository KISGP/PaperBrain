/**
 * @description 搜索源 id 契约单点：main 的源实例注册表、renderer 的源清单都以它为键，agent 工具 schema 的 enum 派生自本数组。
 * 新增/改名源时：main 的 Record 注册表与 renderer 源清单缺项即编译错误；agent 工具 enum 随本数组自动跟随。
 * 全部搜索源 id（聚合顺序与展示顺序各侧自持，id 集合唯一事实源在此）。
 */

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
