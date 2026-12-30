import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useProjectProgress } from '@renderer/store/projectProgress'
import { useEffect } from 'react'

/**
 * @description 常驻接收同步和标题翻译进度，挂载时补齐活动任务快照。
 * @remarks 配置快照晚于同步事件返回时不覆盖事件状态。
 */
export function useProjectProgressEvents(): void {
  useEffect(() => {
    let acceptSnapshot = true
    const stop = listen('title-batch-progress', ({ payload }) => {
      acceptSnapshot = false
      useProjectProgress.setState({ titleBatch: payload })
    })
    void window.api.titleBatch('status').then((titleBatch) => {
      if (acceptSnapshot)
        useProjectProgress.setState({ titleBatch })
    }).catch(error => logger().warn('[translate] 获取标题翻译进度失败', error))
    return () => {
      acceptSnapshot = false
      stop()
    }
  }, [])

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
