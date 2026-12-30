/**
 * @description 自动阅读进度：证据合并 + 三证据融合评分。
 * trace 是唯一持久化的原始证据（每页停留秒数 + 文本量），自动进度是它的纯函数——
 * 「恢复自动」不存快照，重算即可。标注证据不进 trace（annotations 表可现算）。
 */

import { annotatedPagesOf, getPaper, getReadingProgress, getReadingTrace, normalizeTrace, saveReadingTrace, scoreAuto, updatePaperRow } from '@main/domains/papers'
import { type Core, type Emitter } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'

export interface ReadingDeps {
  core: Core
  emit: Emitter
  /** 「活跃阅读」门控：该论文是否正被聚焦阅读（壳窗可见+聚焦+活动标签） */
  isReadingActive: (paperId: string) => boolean
}

/**
 * @description 单次上报的停留秒数上限：约束文档时长与单页停留的异常增量。
 */
const MAX_DELTA_SECONDS = 60

/**
 * @description 合并阅读证据并重算自动进度；文档时长每批只累计一次，逐页停留仅用于覆盖度。
 * @param d 阅读进度依赖。
 * @param paperId 论文标识。
 * @param delta 文档结构、聚焦阅读秒数与逐页停留秒数增量。
 * @remarks 手动挡是数值下限：自动估算高于手动值时抬升数值并保持 progress_source='manual'，永不回落。
 */
export function reportReading(d: ReadingDeps, paperId: string, delta: Json): Json {
  if (!paperId)
    throw new Error('paperId 必填')
  const paper = getReadingProgress(d.core.handle, paperId)
  if (!paper)
    throw new Error(`paper not found: ${paperId}`)
  const source = paper.progressSource === 'manual'
    ? 'manual'
    : 'auto'

  // 门控拒绝：trace 不动，渲染层丢弃本批增量（损失上界 = 上报周期）
  if (!d.isReadingActive(paperId)) {
    return { accepted: false, progress: paper.progress, progressSource: source }
  }

  const trace = normalizeTrace(getReadingTrace(d.core.handle, paperId))
  const doc = delta.doc as Json | undefined
  if (doc && typeof doc === 'object') {
    const totalPages = Number(doc.totalPages) || 0
    const chars = Array.isArray(doc.pageChars)
      ? (doc.pageChars as unknown[])
      : []
    if (totalPages > 0 && chars.length === totalPages) {
      trace.totalPages = totalPages
      trace.pageChars = chars.map(c => (typeof c === 'number' && c > 0
        ? Math.round(c)
        : 0))
    }
  }
  const activeSeconds = delta.activeSeconds ?? 0
  if (typeof activeSeconds !== 'number' || !Number.isInteger(activeSeconds) || activeSeconds < 0 || activeSeconds > MAX_DELTA_SECONDS)
    throw new TypeError('阅读时长增量无效。')
  // PDF 停留仅用于进度评分，条目时长由阅读窗口统一采集。
  trace.activeSeconds += activeSeconds
  const dwell = delta.dwell as Record<string, unknown> | undefined
  if (dwell && typeof dwell === 'object') {
    for (const [page, sec] of Object.entries(dwell)) {
      const v = Number(sec)
      if (!(v > 0) || Number(page) < 1)
        continue
      trace.dwell[page] = Math.min(MAX_DELTA_SECONDS, v) + (trace.dwell[page] ?? 0)
    }
  }
  saveReadingTrace(d.core.handle, paperId, trace as unknown as Json)

  const autoScore = scoreAuto(trace, annotatedPagesOf(d.core.handle, paperId))
  if (source === 'manual') {
    // 手动挡=数值下限：自动估算只抬升不回落（trace 照常累积，「恢复自动估算」时去下限取纯自动值）
    const floor = typeof paper.progress === 'number'
      ? paper.progress
      : 0
    const progress = Math.max(floor, autoScore)
    if (Math.abs(progress - floor) >= 0.01) {
      updatePaperRow(d.core.handle, paperId, { progress })
      d.emit('reading-progress-changed', { paperId, progress, progressSource: source })
    }
    return { accepted: true, progress, progressSource: source }
  }
  const prev = typeof paper.progress === 'number'
    ? paper.progress
    : 0
  if (Math.abs(autoScore - prev) >= 0.01) {
    updatePaperRow(d.core.handle, paperId, { progress: autoScore })
    d.emit('reading-progress-changed', { paperId, progress: autoScore, progressSource: source })
  }
  return { accepted: true, progress: autoScore, progressSource: source }
}

/**
 * @description 弃用手动值：从持久化 trace 重算自动进度并写回（progress_source='auto'）。
 */
export function resetReadingProgress(d: Omit<ReadingDeps, 'isReadingActive'>, paperId: string): Json {
  const paper = getReadingProgress(d.core.handle, paperId)
  if (!paper)
    throw new Error(`paper not found: ${paperId}`)
  const trace = normalizeTrace(getReadingTrace(d.core.handle, paperId))
  const progress = scoreAuto(trace, annotatedPagesOf(d.core.handle, paperId))
  updatePaperRow(d.core.handle, paperId, { progress, progressSource: 'auto' })
  d.emit('reading-progress-changed', { paperId, progress, progressSource: 'auto' })
  return getPaper(d.core.handle, paperId)!
}
