/**
 * @description RSS 手动刷新/后台导入的跨页面状态：页面卸载后仍保留，切回时据此判断「刷新中」与进度。
 */

import { create } from 'zustand'

/**
 * @description 单个源的导入进度快照。
 */
export interface RssImportJob {
  /** 已读字节数 */
  loaded: number
  /** 总字节数（源未给 Content-Length 时为 null） */
  total: number | null
  /** 是否结束（成功或失败） */
  done: boolean
  /** 失败信息 */
  error?: string
}

interface RssImportState {
  /** 各源最近一次导入/刷新进度（feedId → 快照） */
  jobs: Record<string, RssImportJob>
  /** 当前手动刷新作用域（"all" 或 源 id）；null 表示没有进行中的手动刷新 */
  refreshScope: string | null
  /** 标记手动刷新开始 */
  beginRefresh: (scope: string) => void
  /** 标记手动刷新结束 */
  endRefresh: () => void
  /** 写入某源的导入进度 */
  applyProgress: (feedId: string, job: RssImportJob) => void
}

/**
 * @description RSS 刷新/导入的跨组件状态：手动刷新作用域与各源导入进度。
 * @remarks 仅本次运行内存有效；不随页面卸载重置，保证切换页面后仍可判断是否刷新中。
 */
export const useRssImportStore = create<RssImportState>(set => ({
  jobs: {},
  refreshScope: null,
  beginRefresh: scope => set({ refreshScope: scope }),
  endRefresh: () => set({ refreshScope: null }),
  applyProgress: (feedId, job) =>
    set(s => ({
      jobs: { ...s.jobs, [feedId]: job },
    })),
}))
