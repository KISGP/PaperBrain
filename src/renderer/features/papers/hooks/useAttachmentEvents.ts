import { clearMemoryCovers, invalidatePreview, watchCoverChanges } from '@renderer/features/papers/components/PaperCover'
import { invalidateAttachments } from '@renderer/features/papers/store/attachments'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useEffect } from 'react'

/**
 * @description 订阅附件目录变更事件，按论文重读附件清单。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；注册失败时释放已注册项并记录日志。
 */
export function useAttachmentEvents(): void {
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      unlistens.push(watchCoverChanges())
      unlistens.push(
        listen('cover-cache-cleared', () => clearMemoryCovers()),
        listen('latex-preview-changed', ({ payload }) => invalidatePreview(payload.paperId)),
        listen('papers-changed', ({ payload }) => clearMemoryCovers(payload.deleted)),
        listen('attachments-changed', (e) => {
          const paperId = e.payload?.paperId
          if (typeof paperId === 'string')
            invalidateAttachments(paperId)
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，附件清单不会随目录变更自动刷新
      release()
      logger().error(
        '[papers] 附件事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [])
}
