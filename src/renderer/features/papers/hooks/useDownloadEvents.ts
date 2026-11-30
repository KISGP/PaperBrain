import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { invalidateAttachments } from '../store/attachments'
import { useDownloads } from '../store/downloads'

/**
 * @description 订阅 PDF 下载、附件复制与 LaTeX 文件复制事件，按独立任务标识更新状态并刷新受影响论文。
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
          invalidateAttachments(paperId)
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
        listen<{ itemId: string, batchId: string, fileName: string }>(
          'attach-copy-started',
          (e) => {
            const p = e.payload
            useDownloads.getState().startAttachmentCopy(p.batchId, p.itemId, p.fileName)
          },
        ),
      )
      unlistens.push(
        listen<{ itemId: string, batchId?: string, taskId?: string, fileName: string, received: number, total: number }>(
          'attach-copy-progress',
          (e) => {
            const p = e.payload
            const st = useDownloads.getState()
            if (p.batchId) {
              st.progressAttachmentCopy(p.batchId, p.itemId, p.fileName, p.received, p.total)
            }
            else if (p.taskId) {
              st.progressLatexCopy(p.taskId, p.itemId, p.fileName, p.received, p.total)
            }
          },
        ),
      )
      unlistens.push(
        listen<{ itemId: string, batchId?: string, taskId?: string, fileName: string, error?: string }>('attach-copy-failed', (e) => {
          const p = e.payload
          if (p.batchId) {
            useDownloads.getState().failAttachmentCopy(p.batchId, p.itemId, p.fileName, p.error || '复制失败')
          }
          else if (p.taskId) {
            useDownloads.getState().failLatexCopy(p.taskId, p.itemId, p.fileName, p.error || '复制失败')
          }
        }),
      )
      unlistens.push(
        listen<{ itemId: string, batchId?: string, taskId?: string }>('attach-copy-done', (e) => {
          const { itemId, batchId, taskId } = e.payload
          if (taskId) {
            useDownloads.getState().clearTask(`latex:${taskId}`)
            invalidateAttachments(itemId)
          }
          if (!batchId && !taskId)
            return
          void queryClient.invalidateQueries({
            queryKey: ['papers'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['paperDetail', itemId],
          })
        }),
      )
      const finishAttachmentCopy = (cancelled: boolean) => (e: { payload: { itemId: string, batchId: string } }): void => {
        const { itemId, batchId } = e.payload
        useDownloads.getState().finishAttachmentCopy(batchId, cancelled)
        invalidateAttachments(itemId)
        void queryClient.invalidateQueries({
          queryKey: ['papers'],
        })
        void queryClient.invalidateQueries({
          queryKey: ['paperDetail', itemId],
        })
      }
      unlistens.push(
        listen<{ itemId: string, batchId: string, failures: Array<{ fileName: string, error: string }> }>(
          'attach-copy-batch-done',
          finishAttachmentCopy(false),
        ),
      )
      unlistens.push(
        listen<{ itemId: string, batchId: string, failures: Array<{ fileName: string, error: string }> }>(
          'attach-copy-batch-cancelled',
          finishAttachmentCopy(true),
        ),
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
