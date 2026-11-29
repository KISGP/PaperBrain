import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useRssImportStore } from '../store'

/**
 * @description 订阅订阅源拉取完成与导入进度事件，刷新订阅查询并维护跨页面导入状态。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；任一注册失败时释放已注册项并记录日志。
 */
export function useRssEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    const invalidateFeeds = (): void => {
      void queryClient.invalidateQueries({
        queryKey: ['rss-feeds'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['rss-items'],
      })
    }
    try {
      // RSS 拉取完成 → 订阅列表与未读角标失效重取
      unlistens.push(listen('rss-updated', invalidateFeeds))
      // RSS 导入/刷新进度 → 跨页面状态（切页后仍能反映「刷新中 / 导入进度」）
      unlistens.push(
        listen<{
          feedId?: string
          loaded: number
          total: number | null
          done: boolean
          error?: string
        }>('rss-import-progress', (e) => {
          const p = e.payload
          if (!p?.feedId)
            return
          useRssImportStore
            .getState()
            .applyProgress(p.feedId, {
              loaded: p.loaded,
              total: p.total,
              done: p.done,
              error: p.error,
            })
          if (p.done)
            invalidateFeeds()
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，订阅进度与失效刷新整体缺失
      release()
      logger().error(
        '[rss] 订阅事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [queryClient])
}
