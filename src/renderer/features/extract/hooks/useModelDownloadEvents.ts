import type { ExtractModelDownloadEvent } from '@shared/extractModels'
import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useModelDownloads } from '../store/modelDownloads'

/**
 * @description 订阅模型下载事件并更新设置页与 Rail 共用的下载状态。
 */
export function useModelDownloadEvents(): void {
  useEffect(() => {
    try {
      return listen<ExtractModelDownloadEvent>('extract-model-download', ({ payload }) => {
        useModelDownloads.getState().update(payload)
      })
    }
    catch (error) {
      logger().error('模型下载事件桥注册失败', error instanceof Error
        ? error.message
        : String(error))
      return undefined
    }
  }, [])
}
