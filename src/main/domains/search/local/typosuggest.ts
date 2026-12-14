/**
 * @description 本地拼写候选（纯 TypeScript，无平台扩展依赖）：词频词表 + 长度分档截断编辑距离。
 * 按不相交二元组索引读取当前候选，避免扫描正文或在内存中保留失效词频。
 * 查询按词长分档给 typo 预算（<5 字母不候选，5-8 字母至多 1 次编辑，9 字母以上至多 2 次），
 * 候选按编辑距离、词频排序取至多三个，沿用原词序号参与检索并按纠错代价参与论文排序。
 */

import type Database from 'better-sqlite3'
import { gramToken, SPELL_TABLE, VOCAB_TABLE } from '@main/domains/search/local/schema'

const WORD_LENGTH = /^[a-z]{4,32}$/
const CANDIDATE_LIMIT = 3

/**
 * @description 拼写候选及其编辑代价。
 */
export interface Candidate { word: string, distance: number }

/**
 * @description 按二元组召回的词频词表拼写候选器。
 */
export class TypoSuggest {
  /**
   * @description 创建拼写候选器。
   */
  constructor(private readonly db: Database.Database) {}

  /**
   * @description 返回检索词的拼写候选；词长不足 5 或词表未就绪时返回空。
   * @param term 小写化后的检索词按长度分档取编辑预算（5-8 字母 1 次，9 字母以上 2 次）。
   */
  candidates(term: string): Candidate[] {
    const lower = term.toLowerCase()
    if (!WORD_LENGTH.test(lower))
      return []
    if (lower.length < 5)
      return []
    const maxDistance = lower.length >= 9
      ? 2
      : 1
    const hits: Array<Candidate & { freq: number }> = []
    // 每次编辑至多破坏一个不相交的二元组，预算内至少保留一个。
    const match = Array.from({ length: maxDistance + 1 }, (_, i) =>
      gramToken(lower.slice(i * 2, i * 2 + 2))).join(' OR ')
    const read = this.db.prepare<[string, number, number], { word: string, freq: number }>(
      `SELECT word, freq FROM ${SPELL_TABLE} g CROSS JOIN ${VOCAB_TABLE} v
       WHERE ${SPELL_TABLE} MATCH ? AND v.rowid = g.rowid AND length(word) BETWEEN ? AND ?`,
    )
    for (const { word, freq } of read.iterate(match, lower.length - maxDistance, lower.length + maxDistance)) {
      if (word === lower)
        continue
      const distance = boundedLevenshtein(lower, word, maxDistance)
      if (distance == null)
        continue
      hits.push({ word, distance, freq })
    }
    hits.sort((a, b) => a.distance - b.distance || b.freq - a.freq || (a.word < b.word
      ? -1
      : 1))
    return hits.slice(0, CANDIDATE_LIMIT).map(({ word, distance }) => ({ word, distance }))
  }
}

/**
 * @description 带预算早退的编辑距离（Levenshtein，无换位）。
 * @param a 源词。
 * @param b 目标词。
 * @param max 允许的最大编辑次数。
 * @returns 编辑次数；超出预算时为 null（尽早剪枝）。
 */
function boundedLevenshtein(a: string, b: string, max: number): number | null {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > max)
    return null
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i]
    let rowMin = i
    for (let j = 1; j <= n; j++) {
      const value = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1]
          ? 0
          : 1),
      )
      cur.push(value)
      if (value < rowMin)
        rowMin = value
    }
    if (rowMin > max)
      return null
    prev = cur
  }
  return prev[n] <= max
    ? prev[n]
    : null
}
