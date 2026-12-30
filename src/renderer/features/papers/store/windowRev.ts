/**
 * @description 记录论文窗口重置、后台刷新、阅读排序和行级缓存的版本。
 */

import { READING_DAY_COUNT, readingDay } from '@shared/lib/reading'
import { create } from 'zustand'

function calendar(now: Date): string[] {
  return Array.from({ length: READING_DAY_COUNT }, (_, i) => readingDay(now, i + 1 - READING_DAY_COUNT))
}

interface PaperWindowRevState {
  /** 纪元号（窗口查询键的一部分） */
  rev: number
  // 后台刷新版本，取数时保留当前显示的页。
  refresh: number
  // 最近阅读时间变化后，依赖该字段的窗口使用新版本取数。
  readingOrder: number
  // 时长上报只影响按累计时长排序的窗口。
  durationOrder: number
  // 所有可见曲线共用一个日期窗口。
  readingDates: string[]
  // 主窗口获焦时允许提交待处理的阅读重排。
  mainWindowFocused: boolean
  /** 行级补丁计数（缓存就地更新后用于重建行映射） */
  patch: number
  bump: () => void
  bumpRefresh: () => void
  bumpPatch: () => void
}

/**
 * @description 窗口取数状态，记录刷新依据和主窗口焦点。
 */
export const usePaperWindowRev = create<PaperWindowRevState>(set => ({
  rev: 0,
  refresh: 0,
  readingOrder: 0,
  durationOrder: 0,
  readingDates: calendar(new Date()),
  mainWindowFocused: false,
  patch: 0,
  bump: () => set(s => ({ rev: s.rev + 1 })),
  bumpRefresh: () => set(s => ({ refresh: s.refresh + 1 })),
  bumpPatch: () => set(s => ({ patch: s.patch + 1 })),
}))

/**
 * @description 午夜及窗口恢复时平移所有阅读曲线，日期变化后重新取当前窗口。
 */
export function updateReadingDates(): void {
  const now = new Date()
  if (usePaperWindowRev.getState().readingDates.at(-1) !== readingDay(now)) {
    usePaperWindowRev.setState(s => ({
      readingDates: calendar(now),
      refresh: s.refresh + 1,
    }))
  }
}

/**
 * @description 递增窗口纪元：论文集合或排序依据发生结构性变化时调用。
 */
export function bumpPaperWindow(): void {
  usePaperWindowRev.getState().bump()
}

/**
 * @description 递增后台刷新版本，到齐后再切换显示的窗口页。
 */
export function refreshPaperWindow(): void {
  usePaperWindowRev.getState().bumpRefresh()
}

/**
 * @description 递增行级补丁计数：窗口缓存就地更新后，行映射按新数据重建。
 */
export function bumpPaperPatch(): void {
  usePaperWindowRev.getState().bumpPatch()
}
