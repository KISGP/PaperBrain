/**
 * @description 检索源返回的单条结果（snake_case 字段沿用各源原始命名，聚合层不转写）。
 */
export interface SearchItem {
  title?: string
  authors?: string[]
  year?: number | null
  month?: number | null
  day?: number | null
  venue?: string | null
  abstract?: string | null
  url?: string | null
  doi?: string | null
  arxiv_id?: string | null
  /** 被引数（OpenAlex / Scopus / Crossref 提供，arXiv 无） */
  cited_by?: number | null
  /** arXiv comment（页数、录用信息、项目页等） */
  comment?: string | null
  /** 出版卷 / 期 / 页码（Crossref / Scopus / PubMed / OpenAlex 提供，arXiv 无） */
  volume?: string | null
  issue?: string | null
  pages?: string | null
  /** PubMed PMID（PubMed 提供，OpenAlex 附带） */
  pmid?: string | null
  /** 条目更新日期（YYYY-MM-DD；arXiv lastUpdatedDate 提供） */
  updated_at?: string | null
  /** 前端合并时注入的主来源标记 */
  __source?: string
  [key: string]: unknown
}

/**
 * @description 检索页（items + 续页游标；单源响应，跨源合并由 renderer 聚合层完成）。
 */
export interface SearchResult {
  items: SearchItem[]
  has_more: boolean
  /** 下一页游标（has_more 时给出；消费方原样回传 search_papers） */
  next?: string | null
}
