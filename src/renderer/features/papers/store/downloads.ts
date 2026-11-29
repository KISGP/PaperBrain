import { create } from 'zustand'

export interface DownloadTask {
  status: 'downloading' | 'error'
  name: string
  received: number
  total: number
  // 瞬时速度（字节/秒，progress 事件指数平滑）
  speed: number
  // 最近一次 progress 时刻（performance.now 毫秒；速度增量计算用）
  lastTs?: number
  error?: string
}

interface DownloadsState {
  tasks: Record<string, DownloadTask>
  start: (paperId: string, name: string) => void
  progress: (paperId: string, received: number, total: number) => void
  fail: (paperId: string, error?: string) => void
  cancel: (paperId: string) => void
  clear: (paperId: string) => void
}

/**
 * @description 前端内存态的 PDF 下载任务表：paperId → 下载中/失败。仅本次运行有效。
 */
export const useDownloads = create<DownloadsState>(set => ({
  tasks: {},
  start: (paperId, name) =>
    set(s => ({
      tasks: {
        ...s.tasks,
        [paperId]: {
          status: 'downloading',
          name,
          received: 0,
          total: 0,
          speed: 0,
        },
      },
    })),
  progress: (paperId, received, total) =>
    set((s) => {
      const t = s.tasks[paperId]
      if (!t || t.status !== 'downloading')
        return s
      const now = performance.now()
      // 增量速度指数平滑：dt 过短（事件过密）时沿用上一次速度，防抖动
      const dt = t.lastTs !== undefined
        ? (now - t.lastTs) / 1000
        : Infinity
      const inst = dt > 0.1
        ? Math.max(0, received - t.received) / dt
        : t.speed
      const speed = t.lastTs !== undefined
        ? inst * 0.5 + t.speed * 0.5
        : inst
      return {
        tasks: {
          ...s.tasks,
          [paperId]: {
            ...t,
            received,
            total: total || t.total,
            speed,
            lastTs: now,
          },
        },
      }
    }),
  fail: (paperId, error) =>
    set((s) => {
      const t = s.tasks[paperId]
      if (!t)
        return s
      return {
        tasks: {
          ...s.tasks,
          [paperId]: { ...t, status: 'error', error },
        },
      }
    }),
  // 先乐观摘行再 invoke：主进程取消完成后的 cancelled 事件 clear 为 no-op
  cancel: (paperId) => {
    void window.api.cancelDownload(paperId)
    set((s) => {
      if (!s.tasks[paperId])
        return s
      const next = { ...s.tasks }
      delete next[paperId]
      return { tasks: next }
    })
  },
  clear: paperId =>
    set((s) => {
      if (!s.tasks[paperId])
        return s
      const next = { ...s.tasks }
      delete next[paperId]
      return { tasks: next }
    }),
}))
