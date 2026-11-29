import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useFigureJobs } from '../store/figureJobs'

/**
 * @description 订阅图表提取的进度与终态事件，写入提取任务表并刷新图表查询。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；任一注册失败时释放已注册项并记录日志。
 */
export function useFigureEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      unlistens.push(
        listen<{ paperId: string }>('figures-extracted', (e) => {
          void queryClient.invalidateQueries({
            queryKey: ['figures', e.payload.paperId],
          })
        }),
      )
      unlistens.push(
        listen<{
          paperId: string
          pdfName: string
          page: number
          totalPages: number
          figures: number
        }>('figures-progress', (e) => {
          useFigureJobs.getState().setProgress(e.payload)
        }),
      )
      unlistens.push(
        listen<{ paperId: string, pdfName: string }>('figures-failed', (e) => {
          useFigureJobs.getState().markFailed(e.payload)
        }),
      )
      unlistens.push(
        listen<{ paperId: string }>('figures-idle', (e) => {
          useFigureJobs.getState().setIdle(e.payload.paperId)
        }),
      )
      unlistens.push(
        listen<{ paperId: string }>('figures-removed', (e) => {
          void queryClient.invalidateQueries({
            queryKey: ['figures', e.payload.paperId],
          })
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，后续进度事件会整体缺失
      release()
      logger().error(
        '[figures] 提取事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [queryClient])
}
