import { bumpPaperWindow } from '@renderer/features/papers/store/windowRev'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

/**
 * @description 库级变更事件桥：`server-changed` 的唯一订阅点，失效库载荷、论文详情与订阅查询。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；注册失败时释放已注册项并记录日志。
 */
export function useServerEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      // 库级字典/论文变更：字典与计数重取、窗口按纪重置，详情缓存一并失效；订阅条目入库态与未读需重判
      unlistens.push(
        listen('server-changed', () => {
          void queryClient.invalidateQueries({
            queryKey: ['dict'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['graph'],
          })
          bumpPaperWindow()
          void queryClient.invalidateQueries({
            queryKey: ['paperDetail'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['rss-feeds'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['rss-items'],
          })
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，库级变更后的查询失效整体缺失
      release()
      logger().error(
        '[app] 服务端变更事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [queryClient])
}
