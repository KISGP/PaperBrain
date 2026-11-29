import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useDownloads } from '../store/downloads'

/**
 * @description 订阅 PDF 下载与附件复制的进度、失败和终态事件，写入任务表并刷新受影响的论文查询。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；任一注册失败时释放已注册项并记录日志。
 */
export function useDownloadEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      unlistens.push(
        listen<{ paperId: string, received: number, total: number }>('pdf-download-progress', (e) => {
          const p = e.payload
          useDownloads.getState().progress(p.paperId, p.received, p.total)
        }),
      )
      unlistens.push(
        listen<{ paperId: string, error?: string }>('pdf-download-error', (e) => {
          const p = e.payload
          useDownloads.getState().fail(p.paperId, p.error)
        }),
      )
      unlistens.push(
        listen<{ paperId: string }>('pdf-download-done', (e) => {
          const { paperId } = e.payload
          useDownloads.getState().clear(paperId)
          // 登记行已换：详情载荷（附件挂载）随事件刷新
          void queryClient.invalidateQueries({
            queryKey: ['paperDetail', paperId],
          })
        }),
      )
      unlistens.push(
        listen<{ paperId: string }>('pdf-download-cancelled', (e) => {
          useDownloads.getState().clear(e.payload.paperId)
        }),
      )
      // 附件复制进度：形态同下载（itemId + fileName + received/total）
      unlistens.push(
        listen<{ itemId: string, fileName: string, received: number, total: number }>(
          'attach-copy-progress',
          (e) => {
            const p = e.payload
            const st = useDownloads.getState()
            if (!st.tasks[p.itemId])
              st.start(p.itemId, p.fileName)
            st.progress(p.itemId, p.received, p.total)
          },
        ),
      )
      unlistens.push(
        listen<{ itemId: string, fileName: string, error?: string }>('attach-copy-failed', (e) => {
          const p = e.payload
          useDownloads.getState().fail(p.itemId, p.error || '复制失败')
        }),
      )
      unlistens.push(
        listen<{ itemId: string }>('attach-copy-done', (e) => {
          const { itemId } = e.payload
          useDownloads.getState().clear(itemId)
          void queryClient.invalidateQueries({
            queryKey: ['papers'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['paperDetail', itemId],
          })
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，后续进度事件会整体缺失
      release()
      logger().error(
        '[papers] 下载事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [queryClient])
}
