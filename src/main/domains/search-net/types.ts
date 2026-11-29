// 搜索源公共类型与 HTTP 封装（Node 原生 fetch）。
import type { SearchFilters } from '@shared/arxiv/domain'
import type { SearchSourceCapabilities } from '@shared/search-net/capabilities'
import { scopedUa } from '@shared/lib/userAgent'
import { appFetch } from '../../infra/proxy'

export type { SearchFilters }
export interface SearchItem {
  title: string
  authors: string[]
  year?: number | null
  month?: number | null
  day?: number | null
  venue?: string | null
  abstract: string
  doi?: string | null
  arxiv_id?: string | null
  cited_by?: number | null
  comment?: string | null
  url?: string | null
  /** 出版卷 / 期 / 页码（Crossref / Scopus / PubMed / OpenAlex / DOI 拉取提供，arXiv 无） */
  volume?: string | null
  issue?: string | null
  pages?: string | null
  /** PubMed PMID（PubMed 提供，OpenAlex 附带） */
  pmid?: string | null
  /** 条目更新日期（YYYY-MM-DD；arXiv lastUpdatedDate 提供） */
  updated_at?: string | null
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

/**
 * @description 出站请求统一 User-Agent（各搜索源共享）。
 */
export const UA = scopedUa('paper search')

/**
 * @description GET 请求取 JSON（统一 UA）；非 2xx 抛错（带 host 与状态码）。
 */
export async function getJson(url: string, signal?: AbortSignal, init?: RequestInit): Promise<unknown> {
  const r = await appFetch(url, {
    headers: { 'user-agent': UA },
    signal,
    ...init,
  })
  if (!r.ok)
    throw new Error(`${new URL(url).host} 返回状态 ${r.status}`)
  return r.json()
}

/**
 * @description GET 请求取文本（统一 UA）；不按状态抛错，状态码随返回值由源自行判定。
 */
export async function getText(url: string, signal?: AbortSignal, init?: RequestInit): Promise<{ status: number, text: string }> {
  const r = await appFetch(url, {
    headers: { 'user-agent': UA },
    signal,
    ...init,
  })
  return { status: r.status, text: await r.text() }
}
