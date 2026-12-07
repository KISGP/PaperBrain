import { logger } from '@renderer/lib/logger'
import { type ExtractModelDownload, type ExtractModelDownloadEvent, type ExtractModelId } from '@shared/extractModels'
import { create } from 'zustand'

interface ModelDownloadState {
  tasks: Partial<Record<ExtractModelId, ExtractModelDownload>>
  update: (event: ExtractModelDownloadEvent) => void
  start: (id: ExtractModelId) => void
  clear: (id: ExtractModelId) => void
  cancel: (id: ExtractModelId) => void
}

/**
 * @description 模型下载状态，供设置页和 Rail 共用。
 */
export const useModelDownloads = create<ModelDownloadState>(set => ({
  tasks: {},
  update: ({ id, download }) => set(state => ({
    tasks: download
      ? { ...state.tasks, [id]: download }
      : Object.fromEntries(
          Object.entries(state.tasks).filter(([key]) => key !== id),
        ),
  })),
  start: id => set(state => ({
    tasks: {
      ...state.tasks,
      [id]: { received: 0, total: 0 },
    },
  })),
  clear: id => set(state => ({
    tasks: Object.fromEntries(Object.entries(state.tasks).filter(([key]) => key !== id)),
  })),
  cancel: (id) => {
    void window.api.extractModelCancelDownload(id).catch((error: unknown) => {
      logger().error(`[extract] 取消模型下载失败 ${id}`, String((error as Error)?.message ?? error))
    })
  },
}))
