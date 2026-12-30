import { type SyncProgress } from '@shared/sync'
import { type TitleBatchStatus } from '@shared/types'
import { create } from 'zustand'

/**
 * @description Zotero 导入在主窗口中的跨页面进度。
 */
export interface ZoteroImportProgress {
  /** 已处理的论文数。 */
  completed: number
  /** 本次选择的论文数。 */
  total: number
  /** 当前论文标题。 */
  title: string
}

/**
 * @description 主窗口跨页面进度状态。
 */
interface ProjectProgressState {
  titleBatch: TitleBatchStatus | null
  syncProgress: SyncProgress | null
  syncProgressKnown: boolean
  zoteroImport: ZoteroImportProgress | null
  setSyncProgress: (progress: SyncProgress | null) => void
  setSyncSnapshot: (progress: SyncProgress | null) => void
  startZoteroImport: (total: number) => void
  setZoteroImportProgress: (progress: ZoteroImportProgress) => void
  clearZoteroImport: () => void
}

/**
 * @description 汇总少数尚未由跨页面任务 store 持有的主窗口进度。
 */
export const useProjectProgress = create<ProjectProgressState>(set => ({
  titleBatch: null,
  syncProgress: null,
  syncProgressKnown: false,
  zoteroImport: null,
  setSyncProgress: syncProgress => set({ syncProgress, syncProgressKnown: true }),
  setSyncSnapshot: syncProgress =>
    set(state => state.syncProgressKnown
      ? state
      : { syncProgress, syncProgressKnown: true }),
  startZoteroImport: total => set({
    zoteroImport: { completed: 0, total, title: '' },
  }),
  setZoteroImportProgress: zoteroImport => set({ zoteroImport }),
  clearZoteroImport: () => set({ zoteroImport: null }),
}))
