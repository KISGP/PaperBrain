/**
 * @description 命中摘录构造：在索引行内枚举全部命中位置，按窗口分值选窗（多词覆盖 > 命中密度 >
 * 句首加分，参考文献样式扣分），边缘向句界对齐，避免从词句中间截断，也避免窗口落在
 * 文献列表区；短行（题名、期刊、标签、文件名等）整行展示不做窗口。
 * 摘录构造输入。
 */

export interface ExcerptInput {
  // 命中所在索引行的原文。
  body: string
  // 该行命中的检索词，主命中在前。
  terms: string[]
}

/** 窗口预算（字符）；行长不超过它时整行展示（题名、标签、文件名等短行）。 */
const SINGLE_BUDGET = 240
/** 命中词前的保留上下文。 */
const SINGLE_BEFORE = 90
/** 片段边缘向句界对齐的最大跨度。 */
const SNAP_MAX = 20
/** 单词命中位置枚举上限（整文件入索引的附件行防全量扫描）。 */
const OCCURRENCE_MAX = 200
/** 句界字符（换行视为句界）。 */
const SENTENCE_CHARS = '.!?;:。！？；：\n'
// 参考文献页特征：行首 [n] 编号与 pp. 页码串，窗口落在文献区时按命中数扣分。
const REFS_LINE_START = /(?:^|\n)\s*\[\d{1,3}\]/gu
const REFS_PAGE_RANGE = /\bpp\.\s*\d+/gu

/**
 * @description 命中词在行内的一次出现位置。
 */
interface Occurrence {
  // 起始字符偏移（含）。
  start: number
  // 结束字符偏移（不含）。
  end: number
}

/**
 * @description 带检索词序号的命中位置。
 */
type OccHit = Occurrence & {
  // 检索词在词表中的序号。
  term: number
}

/**
 * @description 候选窗口：几何范围与评分。
 */
interface Window {
  // 起始偏移（含）。
  start: number
  // 结束偏移（不含）。
  end: number
  // 评分：不同检索词覆盖 ×100 + 命中数 ×10 + 句首加分 − 文献样式扣分。
  score: number
}

/**
 * @description 摘录片段的最终字符区间。
 */
interface Fragment {
  // 起始偏移（含）。
  start: number
  // 结束偏移（不含）。
  end: number
}

/**
 * @description 构造一条证据行的摘录：短行整行展示，长行按评分选单一窗口，边缘向句界对齐。
 * @param input 命中所在行原文与该行命中的检索词。
 * @returns 纯文本摘录；窗口未顶到行首/行尾时以「…」标记截断。
 */
export function buildExcerpt(input: ExcerptInput): string {
  const { body } = input
  if (body.length <= SINGLE_BUDGET)
    return body.trim()
  const needles = [
    ...new Set(input.terms.map(term => term.trim().toLowerCase()).filter(Boolean)),
  ]
  if (!needles.length)
    return headExcerpt(body)
  const lower = body.toLowerCase()
  const occs = needles
    .flatMap((needle, term) => occurrencesOf(lower, needle).map(occ => ({ ...occ, term })))
    .sort((a, b) => a.start - b.start || a.end - b.end)
  if (!occs.length)
    return headExcerpt(body)

  const candidates: Window[] = occs.map((occ) => {
    const range = windowRange(body, occ.start, SINGLE_BEFORE, SINGLE_BUDGET)
    return {
      ...range,
      score: windowScore(body, range, occs),
    }
  })
  candidates.sort((a, b) => b.score - a.score || a.start - b.start)
  return renderFragments(body, [
    trimFragment(body, snapFragment(body, candidates[0])),
  ])
}

/**
 * @description 摘录兜底：未在行内逐字符定位到命中词时的行首截取（短语命中但原文
 * 大小写或字符宽度差异导致 indexOf 失配的场景）。
 * @param body 索引行原文。
 * @returns 行首片段。
 */
function headExcerpt(body: string): string {
  return body.slice(0, SINGLE_BUDGET)
}

/**
 * @description 枚举一个词在行内的全部出现位置，超出上限即止。
 * @param lower 行原文小写。
 * @param needle 小写检索词。
 * @returns 出现位置列表。
 */
function occurrencesOf(lower: string, needle: string): Occurrence[] {
  const list: Occurrence[] = []
  let at = lower.indexOf(needle)
  while (at !== -1 && list.length < OCCURRENCE_MAX) {
    list.push({ start: at, end: at + needle.length })
    at = lower.indexOf(needle, at + needle.length)
  }
  return list
}

/**
 * @description 以命中为锚点开出候选窗口。
 * @param body 索引行原文。
 * @param anchor 锚点命中起始偏移。
 * @param before 命中前的保留上下文。
 * @param budget 窗口总预算。
 * @returns 夹取到行范围内的窗口区间。
 */
function windowRange(body: string, anchor: number, before: number, budget: number): { start: number, end: number } {
  const start = Math.max(0, anchor - before)
  return {
    start,
    end: Math.min(body.length, start + budget),
  }
}

/**
 * @description 给窗口评分：覆盖的不同检索词为主，命中密度次之，句首小加分，
 * 行首 [n] 编号与 pp. 页码串按命中数扣分（压低文献区窗口）。
 * @param body 索引行原文。
 * @param range 窗口区间。
 * @param occs 行内全部命中位置。
 * @returns 窗口评分。
 */
function windowScore(body: string, range: { start: number, end: number }, occs: OccHit[]): number {
  const covered = occs.filter(occ => occ.start >= range.start && occ.end <= range.end)
  const terms = new Set(covered.map(occ => occ.term))
  const text = body.slice(range.start, range.end)
  const refs = countMatches(REFS_LINE_START, text) * 8 + countMatches(REFS_PAGE_RANGE, text) * 4
  const startBonus = range.start === 0 || SENTENCE_CHARS.includes(body[range.start - 1])
    ? 5
    : 0
  return terms.size * 100 + covered.length * 10 + startBonus - refs
}

/**
 * @description 统计正则匹配次数（每次调用新建实例，避免全局 lastIndex 残留）。
 * @param pattern 正则。
 * @param text 被检文本。
 * @returns 匹配次数。
 */
function countMatches(pattern: RegExp, text: string): number {
  const re = new RegExp(pattern.source, pattern.flags)
  let count = 0
  while (re.exec(text) !== null) count += 1
  return count
}

/**
 * @description 片段边缘向句界对齐：起点向句界回缩，终点向句界/词界延伸。
 * @param body 索引行原文。
 * @param range 对齐前的窗口区间。
 * @returns 对齐后的区间。
 * @remarks 起点回退失败时向前扫描词界，命中前的保留上下文必须大于 SNAP_MAX，扫描不会越过命中。
 */
function snapFragment(body: string, range: { start: number, end: number }): Fragment {
  let start = range.start
  for (let k = 1; k <= SNAP_MAX; k++) {
    const p = start - k
    if (p < 0) {
      start = 0
      break
    }
    if (SENTENCE_CHARS.includes(body[p])) {
      start = p + 1
      break
    }
  }
  if (start === range.start) {
    for (let k = 1; k <= SNAP_MAX; k++) {
      if (body[range.start + k] === ' ') {
        start = range.start + k + 1
        break
      }
    }
  }
  let end = range.end
  for (let k = 0; k <= SNAP_MAX; k++) {
    const p = range.end + k
    if (p >= body.length) {
      end = body.length
      break
    }
    const c = body[p]
    if (SENTENCE_CHARS.includes(c)) {
      end = p + 1
      break
    }
    if (c === ' ') {
      end = p
      break
    }
  }
  return { start, end }
}

/**
 * @description 去掉片段两端残留空格。
 * @param body 索引行原文。
 * @param frag 片段区间。
 * @returns 修剪后的片段。
 */
function trimFragment(body: string, frag: Fragment): Fragment {
  let { start, end } = frag
  while (start < end && body[start] === ' ') start += 1
  while (end > start && body[end - 1] === ' ') end -= 1
  return { start, end }
}

/**
 * @description 把片段渲染为摘录文本，截断处以「…」标记。
 * @param body 索引行原文。
 * @param frags 片段列表（按行内顺序）。
 * @returns 摘录文本。
 */
function renderFragments(body: string, frags: Fragment[]): string {
  let out = ''
  frags.forEach((frag, index) => {
    const seg = body.slice(frag.start, frag.end)
    if (index === 0) {
      out += frag.start > 0
        ? `…${seg}`
        : seg
    }
    else {
      out += ` … ${seg}`
    }
  })
  const last = frags[frags.length - 1]
  if (last.end < body.length)
    out += ' …'
  return out
}
