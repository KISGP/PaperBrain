/**
 * @description 订阅源自动刷新间隔偏好：localStorage 持久化，按 feedId 存小时数（0=关闭），无记录回落到默认 24 小时。
 */

import { create } from 'zustand'

const STORAGE_KEY = 'pb:rssRefreshInterval'

/**
 * @description 未单独设置时源生效的自动刷新间隔（小时）。
 */
export const DEFAULT_REFRESH_HOURS = 24

/**
 * @description 可选刷新间隔档位；hours 为 0 表示关闭自动刷新。
 */
export const REFRESH_TIERS: ReadonlyArray<{ hours: number, label: string }> = [
  { hours: 0, label: '关闭' },
  { hours: 1, label: '1 小时' },
  { hours: 6, label: '6 小时' },
  { hours: 12, label: '12 小时' },
  { hours: 18, label: '18 小时' },
  { hours: 24, label: '24 小时' },
]

/**
 * @description feedId → 间隔小时数（0=关闭）。
 */
type RssIntervalMap = Record<string, number>

/**
 * @description 读取本地存储中的间隔映射；存储不可用或内容损坏时返回空映射（各源回落默认）。
 */
function readIntervalMap(): RssIntervalMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw)
      return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return {}
    const out: RssIntervalMap = {}
    for (const [feedId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
        out[feedId] = value
    }
    return out
  }
  catch {
    // 存储不可用或内容损坏时按无记录处理（回落默认）
    return {}
  }
}

/**
 * @description 写入间隔映射；存储不可用时静默丢弃（本会话 store 状态仍生效）。
 */
function writeIntervalMap(map: RssIntervalMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  }
  catch {
    // 存储不可用时丢弃写入（内存态为准）
  }
}

/**
 * @description 取某源生效的自动刷新间隔（小时）：无记录回落 DEFAULT_REFRESH_HOURS，显式 0 表示关闭。
 * @param map 当前间隔映射。
 * @param feedId 源 id。
 */
export function intervalHoursOf(map: RssIntervalMap, feedId: string): number {
  const v = map[feedId]
  return typeof v === 'number' && Number.isFinite(v)
    ? v
    : DEFAULT_REFRESH_HOURS
}

interface RssRefreshPrefState {
  /** 各源间隔小时数（feedId → hours，0=关闭）；缺省视为默认 24 小时 */
  intervals: RssIntervalMap
  /** 设置某源间隔（小时，0=关闭），并回写 localStorage */
  setHours: (feedId: string, hours: number) => void
  /** 删除某源间隔记录（删源时清理），并回写 localStorage */
  removeFeed: (feedId: string) => void
}

/**
 * @description 订阅源自动刷新间隔偏好 store：初始化时从 localStorage 读入，写操作同步回写。
 * @remarks 同窗口内调度器与设置面板共用此实例；跨窗口不联动（仅主窗挂调度器）。
 */
export const useRssRefreshPref = create<RssRefreshPrefState>(set => ({
  intervals: readIntervalMap(),
  setHours: (feedId, hours) =>
    set((s) => {
      const next = { ...s.intervals, [feedId]: hours }
      writeIntervalMap(next)
      return { intervals: next }
    }),
  removeFeed: feedId =>
    set((s) => {
      if (!(feedId in s.intervals))
        return s
      const next = { ...s.intervals }
      delete next[feedId]
      writeIntervalMap(next)
      return { intervals: next }
    }),
}))
