/**
 * @description 订阅源自动刷新调度器：单定时器按最近到期时刻睡眠，挂载于主窗 App。到期源串行刷新，刷新后失效重取以顺延周期。
 */

import { intervalHoursOf, useRssRefreshPref } from '@renderer/features/rss/refreshPref'
import { type Feed } from '@shared/types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

const HOUR_MS = 3_600_000

/**
 * @description 判断某源在给定时间点是否到期：无有效 lastFetchedAt 视为到期。
 * @param feed 订阅源。
 * @param hours 生效间隔（>0）。
 * @param now 当前时间戳（毫秒）。
 */
function isDue(feed: Feed, hours: number, now: number): boolean {
  if (!feed.lastFetchedAt)
    return true
  const last = Number(feed.lastFetchedAt)
  if (!Number.isFinite(last))
    return true
  return now - last >= hours * HOUR_MS
}

/**
 * @description 计算某源下次到期时间戳；无有效 lastFetchedAt 时返回回退时间（立即到期）。
 * @param feed 订阅源。
 * @param hours 生效间隔（>0）。
 * @param fallback 缺失基准时的回退时间戳（毫秒）。
 */
function nextDueAt(feed: Feed, hours: number, fallback: number): number {
  if (!feed.lastFetchedAt)
    return fallback
  const last = Number(feed.lastFetchedAt)
  if (!Number.isFinite(last))
    return fallback
  return last + hours * HOUR_MS
}

/**
 * @description 挂载订阅源自动刷新调度：仅用一个 setTimeout 睡到最近到期源，到点串行刷新到期源，完成后失效 ["rss-feeds"] 以按新的 lastFetchedAt 重排。
 * @remarks 重算触发点：源数据变化、间隔设置变化、窗口 focus/visibilitychange。启动与聚焦即为逾期补刷时机。间隔为 0（关闭）的源不参与。
 */
export function useRssAutoRefresh(): void {
  const qc = useQueryClient()
  const feedsQuery = useQuery({
    queryKey: ['rss-feeds'],
    queryFn: () => window.api.rssListFeeds(),
  })
  const intervals = useRssRefreshPref(s => s.intervals)
  const [tick, setTick] = useState(0)
  const inflightRef = useRef<Set<string>>(new Set())

  // 窗口重新聚焦/可见时重算：捕捉后台期间被节流的计时与已逾期源
  useEffect(() => {
    const bump = () => setTick(n => n + 1)
    const onVisible = () => {
      if (document.visibilityState === 'visible')
        bump()
    }
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', bump)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const feeds = feedsQuery.data?.feeds

  useEffect(() => {
    if (!feeds)
      return
    const now = Date.now()
    const eligible = feeds
      .filter(f => f.enabled)
      .map(f => ({
        feed: f,
        hours: intervalHoursOf(intervals, f.id),
      }))
      .filter(x => x.hours > 0)
    if (eligible.length === 0)
      return

    const due = eligible.filter(x => isDue(x.feed, x.hours, now))
    if (due.length > 0) {
      let cancelled = false
      void (async () => {
        for (const { feed } of due) {
          if (cancelled)
            return
          if (inflightRef.current.has(feed.id))
            continue
          inflightRef.current.add(feed.id)
          try {
            await window.api.rssRefreshFeed(feed.id)
          }
          catch (e) {
            console.error(`[rss] 自动刷新失败 ${feed.id}`, e)
          }
          finally {
            inflightRef.current.delete(feed.id)
          }
        }
        if (!cancelled) {
          void qc.invalidateQueries({
            queryKey: ['rss-feeds'],
          })
        }
      })()
      return () => {
        cancelled = true
      }
    }

    const next = Math.min(...eligible.map(x => nextDueAt(x.feed, x.hours, now)))
    const timer = window.setTimeout(() => setTick(n => n + 1), Math.max(0, next - Date.now()))
    return () => window.clearTimeout(timer)
  }, [feeds, intervals, tick, qc])
}
