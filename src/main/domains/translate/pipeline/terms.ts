/**
 * @description 术语管线（省 token 版）：本地正则挖候选（0 token）→ LLM 词表小请求 → 投票合并 →
 * 页级命中注入。投票与变体归一对齐 BabelDOC glossary.rs finalize_terms 语义。
 */

import type { TranslateLlmConfig } from '@main/domains/translate/pipeline/llm'
import { translateTermList } from '@main/domains/translate/pipeline/llm'

const STOP_RE
  = /^(?:fig|table|eq|equation|section|the|this|these|we|our|in|on|for|with|from|and|a|an|of|to|by|as|is|are|that|it|its|each|which|can|has|have)\b/i

/**
 * @description 术语候选本地挖掘：大写开头词组（2-5 词）/ 全大写缩写 / 连字符复合词，
 *   全库词频过滤（短语与缩写需出现 ≥2 次，缩写豁免单次），按频次取前 100。
 */
function mineTermCandidates(texts: string[]): string[] {
  const freq = new Map<string, number>()
  const bump = (s: string) => freq.set(s, (freq.get(s) || 0) + 1)
  for (const text of texts) {
    for (const m of text.matchAll(/\b[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){1,4}\b/g)) bump(m[0])
    for (const m of text.matchAll(/\b[A-Z]{2,}s?\b/g)) bump(m[0])
    for (const m of text.matchAll(/\b[A-Z][a-z]+(?:-[A-Za-z]+)+\b/g)) bump(m[0])
  }
  return [...freq]
    .filter(([s, n]) => !STOP_RE.test(s) && (n >= 2 || /\b[A-Z]{2,}\b/.test(s)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 100)
    .map(([s]) => s)
}

/**
 * @description 术语投票合并：同源词取众数译法（平票取码点最小），再按规范化拼写。
 *   （小写+空白折叠）归并变体取众数拼写。
 */
export function finalizeTerms(rawPairs: Array<[string, string]>): Array<{ src: string, tgt: string }> {
  const groups = new Map<string, Map<string, number>>()
  for (const [src, tgt] of rawPairs) {
    if (!groups.has(src))
      groups.set(src, new Map())
    const tg = groups.get(src)
    if (!tg)
      continue
    tg.set(tgt, (tg.get(tgt) || 0) + 1)
  }
  const entries: Array<{ src: string, tgt: string }> = []
  for (const [src, tg] of groups) {
    let best: { tgt: string, count: number } | null = null
    for (const [tgt, count] of tg) {
      if (!best || count > best.count || (count === best.count && tgt < best.tgt))
        best = { tgt, count }
    }
    if (best)
      entries.push({ src, tgt: best.tgt })
  }
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
  const spell = new Map<string, Map<string, number>>()
  for (const e of entries) {
    const k = norm(e.src)
    if (!spell.has(k))
      spell.set(k, new Map())
    const sm = spell.get(k)
    if (!sm)
      continue
    sm.set(e.src, (sm.get(e.src) || 0) + 1)
  }
  const out: Array<{ src: string, tgt: string }> = []
  for (const e of entries) {
    const sm = spell.get(norm(e.src))
    let best: { src: string, count: number } | null = null
    for (const [variant, count] of sm ?? []) {
      if (!best || count > best.count || (count === best.count && variant < best.src))
        best = { src: variant, count }
    }
    out.push({
      src: best ? best.src : e.src,
      tgt: e.tgt,
    })
  }
  const dedup = new Map<string, string>()
  for (const e of out) {
    if (!dedup.has(e.src))
      dedup.set(e.src, e.tgt)
  }
  return [...dedup].map(([src, tgt]) => ({ src, tgt }))
}

/**
 * @description 术语匹配键归一：连续空白折叠为单空格。
 */
const normMatch = (t: string) => t.replace(/\s+/g, ' ')
/**
 * @description 源文本归一：转小写 + 空白折叠 + 去首尾（大小写不敏感命中用）。
 */
const normSrc = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * @description 页级术语注入块：仅注入该页文本命中（大小写不敏感、空白折叠）的条目。
 *   无命中返回空串（prompt 不含术语节）。
 * @remarks 短术语（≤3 字符，多为 AI 等全大写缩写）按词边界命中——裸子串会把 said/certain 之类误判命中，
 *   往 prompt 注入大量无关条目。
 */
export function glossaryBlockFor(pageText: string, glossary: Array<{ src: string, tgt: string }>): string {
  const hay = normMatch(pageText).toLowerCase()
  const active = glossary.filter((e) => {
    const src = normSrc(e.src)
    if (!e.src || !src)
      return false
    if (src.length > 3)
      return hay.includes(src)
    const esc = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z])${esc}([^a-z]|$)`).test(hay)
  })
  if (!active.length)
    return ''
  const lines = [
    '## Glossary',
    '',
    'Always use the glossary\'s **Target Term** for any occurrence of its **Source Term** (including variants, inside tags, or broken across lines).',
    '',
    'Unlisted terms are translated naturally.',
    '',
    '| Source Term | Target Term |',
    '|-------------|-------------|',
  ]
  for (const e of active) lines.push(`| ${e.src} | ${e.tgt} |`)
  return lines.join('\n')
}

/**
 * @description 术语挖掘+词表翻译编排：候选为空直接返回空表。
 * @returns 投票合并后的术语表。
 */
export async function buildGlossary(
  cfg: TranslateLlmConfig,
  texts: string[],
  signal: AbortSignal,
): Promise<Array<{ src: string, tgt: string }>> {
  const candidates = mineTermCandidates(texts)
  if (!candidates.length)
    return []
  const raw = await translateTermList(cfg, candidates, signal)
  return finalizeTerms(raw)
}
