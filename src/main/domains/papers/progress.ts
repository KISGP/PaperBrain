/**
 * @description 自动阅读进度评分：trace 合并后的纯函数与标注证据融合。
 * 评分只依赖 annotations/reading_trace 数据，不依赖 reader 域编排；papers 更新手动进度时复用。
 */

import type { Core } from '@main/infra/core'
import type { Json } from '@main/infra/db/client'
import { annotatedPagesOf, getReadingTrace } from '@main/domains/papers/repos/annotations'

/**
 * @description trace 结构（reading_trace.trace 的 JSON 形态；pageChars 缺省为空=文档文本量未上报）。
 */
export interface Trace {
  totalPages: number
  pageChars: number[]
  // PDF 阅读窗可见且持焦点时累计的文档级秒数。
  activeSeconds: number
  /** 页号（1-based，字符串键）→ 累计有效停留秒数。 */
  dwell: Record<string, number>
}

/**
 * @description 评分调参（唯一出处）。
 */
const TUNING = {
  /** 页覆盖阈值：累计停留达到该秒数才计入覆盖证据。 */
  coverMinSeconds: 20,
  /** 文本折算速度：仅在文本量推算高于页数时长时延长预期。 */
  expectedCharsPerMin: 600,
  /** 预期时长下限（秒）：极短文档防瞬间满格。 */
  minExpectedSeconds: 30,
  /** 页数时长下限：按约 11 分钟/有效页校准前期进度。 */
  expectedSecondsPerPage: 660,
  /** 覆盖满格线：触达文本占比达到该比例即 C=1（容忍文献/附录略读）。 */
  coverFullRatio: 0.9,
  /** 尾部降权页数比例：末尾 ceil(总页数×比例) 页视为参考文献区。 */
  tailRatio: 0.1,
  /** 尾部降权页数上限。 */
  tailMaxPages: 4,
  /** 尾部页权重：引文页几乎不阅读，其文本量/停留按该比例折算，缺读不拖低进度。 */
  tailWeight: 0.15,
  /** 标注满格线：不同页标注数达到该值即 A=1。 */
  annotFullPages: 5,
  /** 权重：时长、覆盖、标注。 */
  wTime: 0.95,
  wCover: 0.03,
  wAnnot: 0.02,
} as const

/**
 * @description 归一化持久化 trace：缺字段与类型不符按空结构兜底（仓库外数据按不可信输入处理）。
 * @param raw 持久化 trace 原始值。
 * @returns 归一化 trace。
 */
export function normalizeTrace(raw: Json | null): Trace {
  const t = raw && typeof raw === 'object'
    ? raw
    : {}
  const chars = Array.isArray(t.pageChars)
    ? (t.pageChars as unknown[])
    : []
  const activeSeconds = t.activeSeconds
  return {
    totalPages: Number(t.totalPages) || 0,
    pageChars: chars.map(c => (typeof c === 'number' && c > 0
      ? Math.round(c)
      : 0)),
    activeSeconds:
      typeof activeSeconds === 'number' && Number.isFinite(activeSeconds) && activeSeconds > 0
        ? activeSeconds
        : 0,
    dwell: t.dwell && typeof t.dwell === 'object'
      ? { ...(t.dwell as Record<string, number>) }
      : {},
  }
}

/**
 * @description 尾部（参考文献区）页数：末尾 ceil(总页数×tailRatio) 页，单页文档不设尾部。
 * @param totalPages 总页数。
 * @returns 尾部页数。
 */
function tailPagesOf(totalPages: number): number {
  if (totalPages <= 1)
    return 0
  return Math.min(TUNING.tailMaxPages, Math.max(1, Math.ceil(totalPages * TUNING.tailRatio)))
}

/**
 * @description 融合评分：文档级聚焦时长为主，页面覆盖与标注仅提供少量加成。
 * @param trace 归一化 trace。
 * @param annotatedPages 有标注的页号列表。
 * @returns 0..1 自动进度。
 */
export function scoreAuto(trace: Trace, annotatedPages: number[]): number {
  const n = Math.max(trace.totalPages, trace.pageChars.length)
  const tailPages = tailPagesOf(n)
  const mainPages = n - tailPages
  const weightOf = (page: number) => (page > mainPages
    ? TUNING.tailWeight
    : 1)
  // 正文文本量与页面覆盖均按尾页权重折算。
  let charsEff = 0
  for (let i = 0; i < trace.pageChars.length; i++) charsEff += weightOf(i + 1) * trace.pageChars[i]
  // 文本密度高时采用字符估时，否则按有效页数保留最低预期时长。
  const effPages = mainPages + tailPages * TUNING.tailWeight
  const expected = Math.max(
    TUNING.minExpectedSeconds,
    charsEff > 0
      ? (charsEff / TUNING.expectedCharsPerMin) * 60
      : 0,
    effPages * TUNING.expectedSecondsPerPage,
  )
  const t = n > 0
    ? Math.min(1, trace.activeSeconds / expected)
    : 0
  // 覆盖只提供少量加成，短暂停留不算读过页面。
  let coveredEff = 0
  for (let i = 0; i < trace.pageChars.length; i++) {
    if ((trace.dwell[String(i + 1)] ?? 0) >= TUNING.coverMinSeconds) {
      coveredEff += weightOf(i + 1) * trace.pageChars[i]
    }
  }
  const c = charsEff > 0
    ? Math.min(1, coveredEff / charsEff / TUNING.coverFullRatio)
    : 0
  // A：不同页标注分布
  const a = Math.min(1, annotatedPages.length / TUNING.annotFullPages)
  const raw = TUNING.wTime * t + TUNING.wCover * c + TUNING.wAnnot * a
  return Math.max(0, Math.min(1, raw))
}

/**
 * @description 按持久化 trace 与标注页重算自动进度（手动值上限由调用方决定）。
 * @param core 存储上下文。
 * @param paperId 论文 id。
 * @returns 0..1 自动进度。
 */
export function autoProgressOf(core: Core, paperId: string): number {
  const trace = normalizeTrace(getReadingTrace(core.handle, paperId))
  return scoreAuto(trace, annotatedPagesOf(core.handle, paperId))
}
