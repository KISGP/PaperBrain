import { bumpPaperWindow, refreshPaperWindow } from '@renderer/features/papers/store/windowRev'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

/**
 * @description 库级变更事件桥，协调字典、图谱、论文窗口、详情和订阅查询的失效。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；注册失败时释放已注册项并记录日志。
 */
export function useServerEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    // 只失效给定论文的详情查询，其余论文的详情缓存不动
    const invalidateDetails = (paperIds: string[]): void => {
      const affected = new Set(paperIds)
      void queryClient.invalidateQueries({
        queryKey: ['paperDetail'],
        predicate: ({ queryKey }) => affected.has(String(queryKey[1])),
      })
    }
    try {
      // 期刊指标批量刷新的增量写入：详情即时生效；字典、图谱与论文窗口留给批次结束的 paper-tags-changed
      unlistens.push(
        listen('paper-tags-updated', ({ payload }) => {
          invalidateDetails(payload.paperIds)
        }),
        listen('tag-dictionary-changed', () => {
          void queryClient.invalidateQueries({
            queryKey: ['dict'],
          })
        }),
        listen('paper-tags-changed', ({ payload }) => {
          void queryClient.invalidateQueries({
            queryKey: ['dict'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['graph'],
          })
          invalidateDetails(payload.paperIds)
          // 结束上个版本在途取数，避免把新排序下的页写进当前显示版本。
          void queryClient.cancelQueries({
            queryKey: ['paperPage'],
          })
          refreshPaperWindow()
        }),
        listen('server-changed', () => {
          void queryClient.invalidateQueries({
            queryKey: ['easyScholar', 'venue'],
          })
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
