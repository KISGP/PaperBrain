import { logger } from '@renderer/lib/logger'
import { type TranslateProgress, type TranslateRun, type TranslateStage } from '@shared/types'
import toast from 'react-hot-toast'
import { create } from 'zustand'

/**
 * @description Rail 展示的单次翻译状态。
 */
export interface TranslateTask {
  runId: string
  paperId: string
  status: 'running' | 'cancelling' | 'error'
  name: string
  stage: TranslateStage
  current: number
  total: number
  error?: string
}

/**
 * @description 翻译任务当前状态或阶段的展示文案。
 */
export function stageLabel(t: TranslateTask): string {
  if (t.status === 'error')
    return '失败'
  if (t.status === 'cancelling')
    return '取消中'
  switch (t.stage) {
    case 'detect':
      return '检测中'
    case 'terms':
      return '术语表'
    case 'translate':
      return t.total > 0
        ? `翻译 ${t.current}/${t.total}`
        : '翻译中'
    case 'fill':
      return '回填中'
  }
}

/**
 * @description 由主进程事件驱动的附件翻译状态。
 */
interface TranslationsState {
  tasks: Record<string, TranslateTask>
  start: (run: TranslateRun) => void
  progress: (progress: TranslateProgress) => void
  fail: (attachmentId: string, runId: string, error: string) => void
  cancel: (attachmentId: string, runId: string) => Promise<void>
  clear: (attachmentId: string, runId: string) => void
}

/**
 * @description 翻译任务进度状态（按附件聚合的进行中任务与阶段进度）。
 */
export const useTranslations = create<TranslationsState>((set, get) => ({
  tasks: {},
  start: ({ attachmentId, runId, paperId, fileName }) =>
    set(s => ({
      tasks: {
        ...s.tasks,
        [attachmentId]: {
          runId,
          paperId,
          status: 'running',
          name: fileName,
          stage: 'detect',
          current: 0,
          total: 0,
        },
      },
    })),
  progress: ({ attachmentId, runId, stage, current, total }) =>
    set((s) => {
      const t = s.tasks[attachmentId]
      if (t?.runId !== runId || t.status !== 'running')
        return s
      return {
        tasks: {
          ...s.tasks,
          [attachmentId]: { ...t, stage, current, total },
        },
      }
    }),
  fail: (attachmentId, runId, error) =>
    set((s) => {
      const t = s.tasks[attachmentId]
      if (t?.runId !== runId)
        return s
      return {
        tasks: {
          ...s.tasks,
          [attachmentId]: { ...t, status: 'error', error },
        },
      }
    }),
  cancel: async (attachmentId, runId) => {
    const task = get().tasks[attachmentId]
    if (task?.runId !== runId || task.status !== 'running')
      return
    set(s => ({
      tasks: {
        ...s.tasks,
        [attachmentId]: { ...task, status: 'cancelling' },
      },
    }))
    try {
      await window.api.cancelTranslation(attachmentId, runId)
      get().clear(attachmentId, runId)
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error('取消翻译失败', message)
      const current = get().tasks[attachmentId]
      if (current?.runId === runId && current.status === 'cancelling') {
        set(s => ({
          tasks: {
            ...s.tasks,
            [attachmentId]: { ...current, status: 'running' },
          },
        }))
        toast.error(message)
      }
    }
  },
  clear: (attachmentId, runId) => {
    set((s) => {
      if (s.tasks[attachmentId]?.runId !== runId)
        return s
      const next = { ...s.tasks }
      delete next[attachmentId]
      return { tasks: next }
    })
  },
}))
