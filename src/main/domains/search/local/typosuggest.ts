/**
 * @description 本地拼写候选（纯 TypeScript，无平台扩展依赖）：词频词表 + 长度分档截断编辑距离。
 * 词表从 FTS 全文按词频提取（全量扫描后重建，持久化在 local.sqlite，启动时加载进内存）；
 * 查询按词长分档给 typo 预算（<5 字母不候选，5-8 字母至多 1 次编辑，9 字母以上至多 2 次），
 * 候选按编辑距离、词频排序取至多三个，沿用原词序号参与检索并按纠错代价参与论文排序。
 */

import type Database from 'better-sqlite3'
import { setImmediate } from 'node:timers/promises'
import { FTS_TABLE, VOCAB_TABLE } from '@main/domains/search/local/schema'

const WORD_LENGTH = /^[a-z]{4,32}$/
const WORD_RE = /\b[a-z]{4,32}\b/g
/** 词表规模上限（词频 Top N）：拼写候选只需覆盖高频词，控制常驻内存。 */
const VOCAB_MAX = 120_000
const CANDIDATE_LIMIT = 3
/** 词表重建时的 FTS 批读取大小（与扫描同一让出节奏）。 */
const BATCH_SIZE = 32

/**
 * @description 拼写候选及其编辑代价。
 */
export interface Candidate { word: string, distance: number }

/**
 * @description 按长度分桶的词频词表拼写候选器。
 */
export class TypoSuggest {
  /** 词长 → 词 → 词频；空 Map 表示词表未就绪（禁用候选，走精确检索）。 */
  private byLength = new Map<number, Map<string, number>>()

  /**
   * @description 创建拼写候选器并加载持久化词表。
   * @param db 设备库连接（词表所在库）。
   */
  constructor(private readonly db: Database.Database) {
    try {
      const rows = db
        .prepare<[number], { word: string, freq: number }>(
          `SELECT word, freq FROM ${VOCAB_TABLE} ORDER BY freq DESC LIMIT ?`,
        )
        .all(VOCAB_MAX)
      const loaded = new Map<number, Map<string, number>>()
      for (const { word, freq } of rows) {
        let bucket = loaded.get(word.length)
        if (!bucket) {
          bucket = new Map()
          loaded.set(word.length, bucket)
        }
        bucket.set(word, freq)
      }
      this.byLength = loaded
    }
    catch (error) {
      console.warn(`读取本地拼写词表失败: ${String((error as Error)?.message ?? error)}`)
    }
  }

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
    for (let length = lower.length - maxDistance; length <= lower.length + maxDistance; length++) {
      const bucket = this.byLength.get(length)
      if (!bucket)
        continue
      for (const [word, freq] of bucket) {
        if (word === lower)
          continue
        const distance = boundedLevenshtein(lower, word, maxDistance)
        if (distance == null)
          continue
        hits.push({ word, distance, freq })
      }
    }
    hits.sort((a, b) => a.distance - b.distance || b.freq - a.freq || (a.word < b.word
      ? -1
      : 1))
    return hits.slice(0, CANDIDATE_LIMIT).map(({ word, distance }) => ({ word, distance }))
  }

  /**
   * @description 从 FTS 全文分批重建词频词表并原子替换内存词表。
   * @remarks 与索引扫描共用同一任务节奏；重建期间查询继续使用旧词表。
   */
  async rebuild(): Promise<void> {
    const counts = new Map<string, number>()
    const read = this.db.prepare<[number, number], { rowid: number, body: string }>(
      `SELECT rowid, body FROM ${FTS_TABLE} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
    )
    let rowid = 0
    for (;;) {
      const rows = read.all(rowid, BATCH_SIZE)
      if (!rows.length)
        break
      for (const { body } of rows) {
        const words = body.toLowerCase().match(WORD_RE)
        if (!words)
          continue
        for (const word of new Set(words)) counts.set(word, (counts.get(word) ?? 0) + 1)
      }
      rowid = rows[rows.length - 1].rowid
      await setImmediate()
    }

    const top = [...counts]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0]
        ? -1
        : 1))
      .slice(0, VOCAB_MAX)
    const write = this.db.transaction((entries: Array<[string, number]>) => {
      this.db.prepare(`DELETE FROM ${VOCAB_TABLE}`).run()
      const insert = this.db.prepare(
        `INSERT OR REPLACE INTO ${VOCAB_TABLE}(word, freq) VALUES (?, ?)`,
      )
      for (const [word, freq] of entries) insert.run(word, freq)
    })
    write(top)

    const loaded = new Map<number, Map<string, number>>()
    for (const [word, freq] of top) {
      let bucket = loaded.get(word.length)
      if (!bucket) {
        bucket = new Map()
        loaded.set(word.length, bucket)
      }
      bucket.set(word, freq)
    }
    this.byLength = loaded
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
