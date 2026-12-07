import { logger } from '@renderer/lib/logger'
import { create } from 'zustand'

/**
 * @description Tectonic 引擎下载任务的当前进度。
 */
export interface LatexEngineDownloadTask {
  /** 已接收字节数。 */
  received: number
  /** 文件总字节数；服务器未提供时为 0。 */
  total: number
}

/**
 * @description Tectonic 下载任务的状态操作。
 */
interface LatexEngineDownloadState {
  task: LatexEngineDownloadTask | null
  start: () => void
  progress: (received: number, total: number) => void
  clear: () => void
  cancel: () => void
}

/**
 * @description Tectonic 下载任务状态，供应用 Rail 与设置页共享。
 */
export const useLatexEngineDownload = create<LatexEngineDownloadState>(set => ({
  task: null,
  start: () => set({
    task: { received: 0, total: 0 },
  }),
  progress: (received, total) =>
    set(state => ({
      task: { received, total: total || state.task?.total || 0 },
    })),
  clear: () => set({ task: null }),
  cancel: () => {
    void window.api
      .latexEngineCancel()
      .then(() => set({ task: null }))
      .catch((error: unknown) => {
        logger().error('[latex] 取消 Tectonic 安装失败', String((error as Error)?.message ?? error))
      })
  },
}))
