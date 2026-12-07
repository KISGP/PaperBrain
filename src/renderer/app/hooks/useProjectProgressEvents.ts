import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useProjectProgress } from '@renderer/store/projectProgress'
import { useEffect } from 'react'

/**
 * @description 常驻接收同步进度，并用当前配置补齐挂载时的活动任务快照。
 * @remarks 配置快照晚于同步事件返回时不覆盖事件状态。
 */
export function useProjectProgressEvents(): void {
  useEffect(() => {
    let disposed = false
    let receivedEvent = false
    const stop = listen('sync-progress', ({ payload }) => {
      receivedEvent = true
      useProjectProgress.getState().setSyncProgress(payload)
    })
    void window.api.syncGetConfiguration()
      .then(({ activeSync }) => {
        if (!disposed && !receivedEvent)
          useProjectProgress.getState().setSyncSnapshot(activeSync)
      })
      .catch((error: unknown) => {
        logger().warn('[sync] 获取活动进度失败', error instanceof Error
          ? error.message
          : String(error))
      })
    return () => {
      disposed = true
      stop()
    }
  }, [])
}
