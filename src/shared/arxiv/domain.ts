// arXiv 域知识单点：ID 规范、URL 与文件名约定、高级搜索语义表与查询契约类型。
// main / preload / renderer 三方引用；各搜索源按此映射到自家语法。
import { sanitizeId } from '../lib/sanitize'

/**
 * @description 关键词字段限定：all=任意字段，其余为 arXiv 原生前缀（ti:/au:/abs:/co:/jr:）。
 */
export type SearchField = 'all' | 'ti' | 'au' | 'abs' | 'co' | 'jr'

/**
 * @description 行间连接词：该条件与前文检索结果的布尔连接方式（arXiv 原生算符）。
 */
export type SearchOperator = 'AND' | 'OR' | 'ANDNOT'

/**
 * @description 多字段条件行。
 */
export interface SearchCondition {
  /** 字段限定 */
  field: SearchField
  /** 关键词文本（空串 = 不参与检索的编辑态占位行） */
  text: string
  /** 与前文结果的连接词（缺省 AND；首个生效条件忽略 op） */
  op?: SearchOperator
}

/**
 * @description 结果排序键：相关度 / 提交日期新→旧 / 更新日期新→旧。
 */
export type SearchSort = 'relevance' | 'submittedDesc' | 'updatedDesc'

/**
 * @description 结构化搜索筛选；conditions 行间按 op 连接，conditions/categories/date 之间 AND，categories 多选之间 OR。
 */
export interface SearchFilters {
  /** 多字段条件行（联合搜索；缺省 = 无条件行） */
  conditions?: SearchCondition[]
  /** 分类代码列表（如 cs.LG、stat.ML；多选之间 OR） */
  categories?: string[]
  /** 起始日期（YYYY-MM-DD；缺省 = 不设下界） */
  dateFrom?: string
  /** 截止日期（YYYY-MM-DD；缺省 = 不设上界） */
  dateTo?: string
  /** 排序键（缺省 relevance） */
  sort?: SearchSort
}

/**
 * @description 判定筛选是否至少一项过滤条件生效；供纯筛选检索的入口校验与高级按钮激活标记使用。空词条件行不参与检索、不算生效。
 * @param f 待判定的筛选对象（可为空）。
 * @returns 是否存在任一影响命中集合的条件（非空词条件行、分类、日期任一非默认）。
 */
export function hasActiveFilters(f: SearchFilters | null | undefined): boolean {
  if (!f)
    return false
  return (
    !!(f.conditions && f.conditions.some(c => c.text.trim() !== ''))
    || (!!f.categories && f.categories.length > 0)
    || !!f.dateFrom
    || !!f.dateTo
  )
}

/**
 * @description 规整筛选：剔除空值与等于默认值的键，条件行 trim 词文并剥首行 op，保证序列化与缓存键稳定。排序键保留（影响返回顺序与缓存键）；空词条件行保留（编辑态占位）；分类与条件行复制为新数组避免共享引用。
 * @param f 原始筛选对象（可为空）。
 * @returns 只保留非默认过滤条件的新对象。
 */
export function normalizeFilters(f: SearchFilters | null | undefined): SearchFilters {
  const out: SearchFilters = {}
  if (!f)
    return out
  if (f.conditions?.length) {
    out.conditions = f.conditions.map((c, i) => {
      const row: SearchCondition = {
        field: c.field,
        text: c.text.trim(),
      }
      if (i > 0 && c.op)
        row.op = c.op
      return row
    })
  }
  if (f.categories?.length)
    out.categories = [...f.categories]
  if (f.dateFrom)
    out.dateFrom = f.dateFrom
  if (f.dateTo)
    out.dateTo = f.dateTo
  if (f.sort && f.sort !== 'relevance')
    out.sort = f.sort
  return out
}

/**
 * @description 归一化 arXiv ID：剥 abs URL / arXiv: 前缀与版本号。
 * @param raw 用户输入的原始 ID（裸 ID / abs 链接 / arXiv: 前缀均可，可带版本号）。
 * @returns 归一化后的无版本 ID（如 2401.12345）；形态不合法返回空串。
 */
export function normalizeArxivId(raw: string): string {
  const s = raw.trim().replace(/^https?:\/\/arxiv\.org\/abs\//i, '').replace(/^arxiv:/i, '')
  const m = s.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/)
  return m ? m[1] : ''
}

/**
 * @description 判定原始输入是否为合法 arXiv ID 形态（归一化的宽松前判）。
 * @param raw 用户输入的原始 ID。
 * @returns 归一化非空即为合法。
 */
export function isArxivId(raw: string): boolean {
  return normalizeArxivId(raw) !== ''
}

/**
 * @description 归一化 DOI：剥 doi.org / dx.doi.org 链接前缀与 doi: 前缀。
 * @param raw 用户输入的原始 DOI（裸 DOI / doi.org 链接均可）。
 * @returns 归一化 DOI（如 10.1000/journal.123）；形态不合法返回空串。
 */
export function normalizeDoi(raw: string): string {
  const s = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
  return /^10\.\d{4,9}\/\S+$/.test(s)
    ? s
    : ''
}

/**
 * @description 从文本中提取 arXiv ID（要求 arXiv: 前缀或时间戳行上下文）。
 * @param text 页面文本（PDF 首页等）。
 * @returns 无版本 ID；未命中返回 undefined。
 */
export function matchArxivIdInText(text: string): string | undefined {
  const m = text.match(/arxiv[:\s]*(\d{4}\.\d{4,5})(?:v\d+)?/i)
  return m ? m[1] : undefined
}

/**
 * @description 从 Atom feed 的 <id> URI 中提取无版本 arXiv ID。
 * @param uri 形如 http://arxiv.org/abs/2401.12345v2 的 URI。
 * @returns 无版本 ID；无 /abs/ 段返回 null。
 */
export function idFromAtomUri(uri: string): string | null {
  const pos = uri.indexOf('/abs/')
  if (pos < 0)
    return null
  return uri.slice(pos + 5).split('v')[0] || null
}

/**
 * @description 论文 abs 页 URL。
 */
export function absUrl(arxivId: string): string {
  return `https://arxiv.org/abs/${arxivId}`
}

/**
 * @description PDF 直链 URL。
 */
export function pdfUrl(arxivId: string): string {
  return `https://arxiv.org/pdf/${arxivId}.pdf`
}

/**
 * @description 该 arXiv ID 下载后的 PDF 文件名（如 2412.01496 → 2412_01496.pdf；与主进程附件夹命名同一安全串规则）。
 */
export function pdfNameForArxiv(id: string | null | undefined): string {
  return `${sanitizeId(String(id ?? ''))}.pdf`
}

/**
 * @description 从 arXiv 链接提取无版本 ID（abs/pdf 链接均支持；其他链接返回 null）。
 * @param url 原始链接。
 * @returns 形如 2412.01496 的 ID；无法提取时 null。
 */
export function arxivIdFromUrl(url: string): string | null {
  const m = /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})(?:v\d+)?/i.exec(url)
  return m ? m[1] : null
}

/**
 * @description 字段限定选项（条件行下拉与筛选摘要共用）。
 */
export const FIELD_OPTIONS: { v: SearchField, label: string }[] = [
  { v: 'all', label: '任意字段' },
  { v: 'ti', label: '标题' },
  { v: 'au', label: '作者' },
  { v: 'abs', label: '摘要' },
  { v: 'co', label: '评论' },
  { v: 'jr', label: '期刊' },
]

/**
 * @description 行间连接词选项（条件行下拉共用）。
 */
export const OP_OPTIONS: { v: SearchOperator, label: string }[] = [
  { v: 'AND', label: 'AND' },
  { v: 'OR', label: 'OR' },
  { v: 'ANDNOT', label: 'ANDNOT' },
]

/**
 * @description 排序选项（高级面板下拉共用）。
 */
export const SORT_OPTIONS: { v: SearchSort, label: string }[] = [
  { v: 'relevance', label: '相关度' },
  { v: 'submittedDesc', label: '提交日期新→旧' },
  { v: 'updatedDesc', label: '更新日期新→旧' },
]

/**
 * @description 排序键 → arXiv sortBy API 参数（sortOrder 固定 descending）。
 */
export const SORT_API_MAP: Record<SearchSort, string> = {
  relevance: 'relevance',
  submittedDesc: 'submittedDate',
  updatedDesc: 'lastUpdatedDate',
}

/**
 * @description 筛选缓存键：normalize 后的过滤条件按固定字段序序列化 + 排序键。排序不影响命中集合但影响返回顺序，计入键；空词条件行不参与检索、不计入键。
 * @param f 筛选对象（可为空）。
 * @returns 稳定字符串键，同筛选恒等。
 */
export function filtersKey(f: SearchFilters | null | undefined): string {
  const n = normalizeFilters(f)
  const conds = (n.conditions ?? [])
    .filter(c => c.text !== '')
    .map(c => `${c.op ?? ''}:${c.field}:${c.text}`)
  return [
    conds.join(','),
    (n.categories ?? []).join(','),
    n.dateFrom ?? '',
    n.dateTo ?? '',
    n.sort ?? '',
  ].join('|')
}

/**
 * @description 筛选摘要：历史条目（纯筛选无词时）的显示文本。条件行段在前（空词行跳过），行间以原生算符连接，all 字段行只显示词文；日期段统一斜杠显示，空端显示 …。
 * @param f 筛选对象。
 * @returns 形如「标题:x AND 作者:y · cs.LG+stat.ML · 2024/01/01~…」的短串；全空返回空串。
 */
export function filtersSummary(f: SearchFilters): string {
  const segs: string[] = []
  const conds = (f.conditions ?? []).filter(c => c.text.trim() !== '')
  if (conds.length) {
    segs.push(
      conds
        .map((c, i) => {
          const label
            = c.field === 'all'
              ? c.text.trim()
              : `${FIELD_OPTIONS.find(o => o.v === c.field)?.label ?? c.field}:${c.text.trim()}`
          return i === 0
            ? label
            : `${c.op ?? 'AND'} ${label}`
        })
        .join(' '),
    )
  }
  if (f.categories?.length)
    segs.push(f.categories.join('+'))
  if (f.dateFrom || f.dateTo) {
    segs.push(`${(f.dateFrom || '…').replace(/-/g, '/')}~${(f.dateTo || '…').replace(/-/g, '/')}`)
  }
  return segs.join(' · ')
}
