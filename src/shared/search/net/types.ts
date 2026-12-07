/**
 * @description 检索条目字段基座：main 产出侧与渲染侧共用的单一字段表（新增字段只改此处；snake_case 沿用各源原始命名，聚合层不转写）。
 */

export interface SearchItemFields {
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
}

/**
 * @description 渲染侧检索条目：基座字段全可选 + 索引签名（聚合层对额外注入键容错）。
 */
export interface SearchItem extends SearchItemFields {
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
