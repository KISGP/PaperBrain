import type { PaperDetail } from '@shared/types'

/**
 * @description 本地文库全文检索中的单篇论文命中。
 */
export interface LibrarySearchItem {
  /** 论文完整信息。 */
  paper: PaperDetail
  /** 该论文中按相关度排列的命中摘录。 */
  matches: LibrarySearchMatch[]
  /** 纠错代价相同的论文按此来源相关度分值排序。 */
  score: number
  /** 是否至少一个检索词必须通过拼写候选命中。 */
  approximate: boolean
}

/**
 * @description 本地全文检索中的单处命中位置与摘录。
 */
export interface LibrarySearchMatch {
  /** 命中内容类型，如题名、标签、PDF 或批注。 */
  sourceKind: string
  /** 命中附件或字段标识；无关联对象时为空。 */
  sourceId: string | null
  /** 命中附件相对路径；论文字段命中时为空。 */
  fileName: string | null
  /** 命中页码；无页码时为空。 */
  page: number | null
  /** 命中附近的纯文本摘录；含两段命中窗口时以「…」分隔。 */
  excerpt: string
  /** 摘录中实际命中的检索词，主命中在前；模糊匹配时含拼写候选词。 */
  matchedTerms: string[]
}

/**
 * @description 本地全文索引后台任务进度。
 */
export interface LibrarySearchProgress {
  /** 是否仍在建立或刷新索引。 */
  indexing: boolean
  /** 本轮需要处理的论文与附件数。 */
  total: number
  /** 已处理的论文与附件数。 */
  completed: number
  /** 无法读取或解析的来源数。 */
  failed: number
  /** 当前处理的附件相对路径。 */
  currentFile?: string
  /** 当前正在提取的 PDF 页码。 */
  currentPage?: number
  /** 当前附件的总页数（仅 PDF 提取期间存在）。 */
  totalPages?: number
  /** 索引任务发生的顶层错误。 */
  error?: string
}

/**
 * @description 本地文库全文检索响应。
 */
export interface LibrarySearchResult {
  /** 当前页按论文去重后的命中项。 */
  items: LibrarySearchItem[]
  /** 是否存在后续论文页。 */
  has_more: boolean
  /** 下一页偏移游标。 */
  next: string | null
  /** 当前索引进度。 */
  progress: LibrarySearchProgress
}
