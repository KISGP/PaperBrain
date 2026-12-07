/**
 * @description 检索源产出侧契约：字段表单点在 shared 的 SearchItemFields，产出侧收紧 title/authors/abstract 必填。
 */

import { type SearchFilters } from '@shared/search/filters'
import { type SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { type SearchItemFields } from '@shared/search/net/types'

export type { SearchFilters }

/**
 * @description 检索源产出的单条结果：基座字段全量可选，产出侧保证 title / authors / abstract 必有。
 */
export interface SearchItem extends SearchItemFields {
  title: string
  authors: string[]
  abstract: string
}

export interface SearchPage {
  source: string
  items: SearchItem[]
  has_more: boolean
  /** 下一页游标（has_more 时必须给出；消费方原样回传 search） */
  next?: string | null
}

export interface SearchSource {
  /**
   * @description 源标识（检索路由与聚合来源标记用）。
   */
  id: () => string
  /**
   * @description 高级搜索能力描述（字段/算符/分类/日期精度/排序的执行方式）；路由据此放行纯筛选检索。
   */
  readonly capabilities: SearchSourceCapabilities
  /**
   * @description 检索一页。cursor=null=第一页；后续传上次响应的 next 游标串。各源把游标换算成自家分页参数（数字偏移型源内部 String→Number，令牌型源原样透传），消费方不感知分页机制。
   * @param query 关键词（纯筛选检索时为空串）。
   * @param cursor 游标（null=第一页）。
   * @param limit 每页条数（源自行钳制到 API 上限）。
   * @param filters 结构化筛选，各源按 capabilities 消费（不支持的维度不执行）。
   * @param signal 取消信号（命令层注入整页超时；多步请求的源须透传到每一步）。
   */
  search: (
    query: string,
    cursor: string | null,
    limit: number,
    filters?: SearchFilters,
    signal?: AbortSignal,
  ) => Promise<SearchPage>
}
