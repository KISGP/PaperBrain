/**
 * @description 查询执行：FTS 命中行读取（排序/分页/权重）与证据去重。
 * source_kind 词表与权重在此单点（indexing 写入的 kind 集合与之对应）。
 */

import type Database from 'better-sqlite3'
import { ANNOTATION_SEP, FTS_TABLE, ROWS_TABLE, SHORT_TABLE } from '@main/domains/search/local/schema'

/** 单次查询的最大论文页长。 */
export const PAGE_SIZE_MAX = 50
/** 默认单页论文数（IPC 未传 limit 时）。 */
export const DEFAULT_PAGE_SIZE = 20
/** 每篇论文最终返回的证据行数。 */
export const MATCH_LINES_MAX = 6
/** 参与摘录构造与去重的候选行数（去重后截回 MATCH_LINES_MAX）。 */
const EXCERPT_ROWS_MAX = 10

/** 摘录互含判定阈值（归一化后字符数，短摘录不做互含判定）。 */
const DUP_EXCERPT_MIN = 80
/** 正文前缀取样长度与启用下限（短行不参与前缀判定）。 */
const DUP_BODY_PREFIX = 200
const DUP_BODY_PREFIX_MIN = 120

/**
 * @description 命中来源类型的排序权重（值越大越靠前；表外 kind 用兜底权重）。
 */
const KIND_WEIGHT: Record<string, number> = {
  title: 100,
  venue: 90,
  tag: 85,
  group: 80,
  authors: 75,
  bibliographic: 70,
  abstract: 60,
  attachment_name: 50,
  annotation: 40,
  figure: 35,
  outline: 30,
  formula: 25,
  reference: 20,
  attachment: 15,
}

/** 表外 kind 的兜底权重。 */
const KIND_WEIGHT_DEFAULT = 10

// 权重表拼入 readPage 的 CASE 段（单条 SQL 内完成排序）。
const KIND_WEIGHT_CASE = Object.entries(KIND_WEIGHT)
  .map(([kind, weight]) => `WHEN '${kind}' THEN ${weight}`)
  .join(' ')

/**
 * @description 同时携带论文排序信息和一处命中原文的查询行。
 */
export interface FtsHit {
  paper_id: string
  cost: number
  score: number
  source_kind: string
  source_id: string | null
  file_name: string | null
  page: number | null
  // 命中所在索引行原文（摘录构造与跨行去重的输入）。
  body: string
  matched_text: string
  // 该行命中的全部检索词（\u001f 连接；主命中单列于 matched_text）。
  matched_terms: string | null
}

/**
 * @description 一篇论文内一条证据行的摘录产物。
 */
export interface Evidence {
  row: FtsHit
  excerpt: string
  terms: string[]
}

/**
 * @description 汇总一行命中的全部检索词，主命中排首。
 * @param row FTS 命中行。
 * @returns 去重后的检索词列表。
 */
export function matchedTermsOf(row: FtsHit): string[] {
  const others = [
    ...new Set(
      (row.matched_terms ?? '').split(ANNOTATION_SEP).filter(term => term !== '' && term !== row.matched_text),
    ),
  ]
  return [row.matched_text, ...others]
}

/**
 * @description 归一化文本：小写并压缩连续空白。
 * @param value 原文。
 * @returns 归一化文本。
 */
function normText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * @description 判定候选证据行是否与已收行重复：摘录互含（同段命中换行切片），或已收行
 * 正文前缀出现在候选行正文中（摘要行对应包含摘要的 PDF 页、参考文献行对应文献页）。
 * @param candidate 候选行的摘录与原文。
 * @param kept 该论文已收的证据行。
 * @returns 重复时为真。
 */
export function isDuplicateEvidence(candidate: { excerpt: string, body: string }, kept: Evidence[]): boolean {
  const cExcerpt = normText(candidate.excerpt)
  const cBody = normText(candidate.body)
  for (const prev of kept) {
    const pExcerpt = normText(prev.excerpt)
    if (cExcerpt === pExcerpt)
      return true
    if (
      cExcerpt.length >= DUP_EXCERPT_MIN
      && pExcerpt.length >= DUP_EXCERPT_MIN
      && (cExcerpt.includes(pExcerpt) || pExcerpt.includes(cExcerpt))
    ) {
      return true
    }
    // 批注行的正文探针取摘录部分（分隔符后的段），用户评注不参与比对。
    const prevBody
      = prev.row.source_kind === 'annotation'
        ? prev.row.body.split(ANNOTATION_SEP).slice(1).join(' ')
        : prev.row.body
    const pPrefix = normText(prevBody).slice(0, DUP_BODY_PREFIX)
    if (pPrefix.length >= DUP_BODY_PREFIX_MIN && cBody.includes(pPrefix))
      return true
  }
  return false
}

/**
 * @description 把纯文本检索词编码为 FTS5 短语。
 */
export function ftsPhrase(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

/**
 * @description 对每篇论文按各词的最低纠错代价排序，返回候选命中行（含行原文与全部命中词，
 * 摘录由调用方构造）。
 * @param localDb 设备库读写连接（FTS 只读查询）。
 * @param variants 包含原词与候选词的 JSON，各候选沿用原词序号。
 * @param termCount 论文必须命中的原词数。
 * @param limit 结果上限，含用于判断是否还有下一页的额外记录。
 * @param offset 跳过的论文数。
 */
export function readPage(localDb: Database.Database, variants: string, termCount: number, limit: number, offset: number): FtsHit[] {
  return localDb.prepare<[string, number, number, number, number], FtsHit>(
    `WITH variants AS (
       SELECT json_extract(value, '$.index') AS term_index, json_extract(value, '$.text') AS text,
              json_extract(value, '$.gram') AS gram, json_extract(value, '$.phrase') AS phrase, json_extract(value, '$.cost') AS cost
       FROM json_each(?)
     ), hits AS MATERIALIZED (
       SELECT v.term_index, v.text, v.cost, f.rowid AS row_id, f.paper_id, f.source_kind
       FROM variants v CROSS JOIN ${FTS_TABLE} f
       WHERE v.phrase IS NOT NULL AND f.body MATCH v.phrase
       UNION ALL
       SELECT v.term_index, v.text, v.cost, f.rowid, f.paper_id, f.source_kind
       FROM variants v CROSS JOIN ${SHORT_TABLE} g CROSS JOIN ${ROWS_TABLE} f
       WHERE v.phrase IS NULL AND ${SHORT_TABLE} MATCH v.gram AND f.id = g.rowid
     ), best_terms AS MATERIALIZED (
       SELECT paper_id, term_index, MIN(cost) AS cost FROM hits GROUP BY paper_id, term_index
     ), qualified AS (
       SELECT paper_id, SUM(cost) AS cost FROM best_terms GROUP BY paper_id HAVING COUNT(*) = ?
     ), best_rows AS MATERIALIZED (
       SELECT h.*, CASE h.source_kind
         ${KIND_WEIGHT_CASE} ELSE ${KIND_WEIGHT_DEFAULT} END AS weight
       FROM hits h INNER JOIN best_terms b USING (paper_id, term_index, cost)
     ), page_results AS MATERIALIZED (
       SELECT q.paper_id, q.cost, MAX(r.weight) * 1000 + COUNT(DISTINCT r.row_id) AS score
       FROM qualified q INNER JOIN best_rows r USING (paper_id)
       GROUP BY q.paper_id, q.cost ORDER BY q.cost, score DESC, q.paper_id LIMIT ? OFFSET ?
     ), page_hits AS (
       SELECT r.*, ROW_NUMBER() OVER (
         PARTITION BY r.row_id ORDER BY (r.cost > 0) DESC, r.cost, r.term_index, r.text
       ) AS row_match
       FROM page_results p INNER JOIN best_rows r USING (paper_id)
     ), excerpts AS (
       SELECT paper_id, row_id, text, ROW_NUMBER() OVER (
         PARTITION BY paper_id ORDER BY (cost > 0) DESC, weight DESC, cost, row_id
       ) AS match_number
       FROM page_hits WHERE row_match = 1
     )
     SELECT p.paper_id, p.cost, p.score, f.source_kind, f.source_id, f.file_name, f.page,
            f.body AS body, e.text AS matched_text,
            (SELECT group_concat(h2.text, char(31)) FROM page_hits h2 WHERE h2.row_id = e.row_id) AS matched_terms
     FROM page_results p INNER JOIN excerpts e USING (paper_id)
     CROSS JOIN ${FTS_TABLE} f ON f.rowid = e.row_id
     WHERE e.match_number <= ? ORDER BY p.cost, p.score DESC, p.paper_id, e.match_number`,
  ).all(variants, termCount, limit, offset, EXCERPT_ROWS_MAX)
}
