import type { TranslateStage } from '../store/index'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import toast from 'react-hot-toast'
import { invalidateAttachments } from '@/features/papers/store/attachments'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useTranslations } from '../store/index'

/**
 * @description 订阅翻译管线的进度与终态事件，写入翻译任务表并刷新译文附件所在论文的附件清单与详情。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；任一注册失败时释放已注册项并记录日志。
 */
export function useTranslateEvents(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      unlistens.push(
        listen<{
          paperId: string
          attachmentId: string
          fileName: string
          stage: TranslateStage
          current: number
          total: number
        }>('translate-progress', (e) => {
          const p = e.payload
          const st = useTranslations.getState()
          if (!st.tasks[p.attachmentId])
            st.start(p.attachmentId, p.paperId, p.fileName)
          st.progress(p.attachmentId, p.stage, p.current, p.total)
        }),
      )
      unlistens.push(
        listen<{ paperId: string, attachmentId: string, failedPages?: number }>(
          'translate-done',
          (e) => {
            const p = e.payload
            useTranslations.getState().done(p.attachmentId)
            invalidateAttachments(p.paperId)
            if (p.failedPages)
              toast(`${p.failedPages} 页翻译失败，对应页保留原文`, { icon: '⚠️' })
            // 译文 PDF 已登记附件行：详情载荷（附件挂载）随事件刷新
            void queryClient.invalidateQueries({
              queryKey: ['paperDetail', p.paperId],
            })
          },
        ),
      )
      unlistens.push(
        listen<{ paperId: string, attachmentId: string, error?: string }>('translate-failed', (e) => {
          const p = e.payload
          useTranslations.getState().fail(p.attachmentId, p.error || '翻译失败')
        }),
      )
      unlistens.push(
        listen<{ attachmentId: string }>('translate-cancelled', (e) => {
          useTranslations.getState().clear(e.payload.attachmentId)
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，后续进度事件会整体缺失
      release()
      logger().error(
        '[translate] 翻译事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [queryClient])
}
