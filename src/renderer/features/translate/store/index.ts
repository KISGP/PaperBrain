// 前端内存态的翻译任务表：attachmentId → 翻译中/失败。事件源 translate-progress /
// translate-done / translate-failed / translate-cancelled（useTranslateEvents 订阅转喂）；Rail 进度区消费。
import { create } from 'zustand'

export type TranslateStage = 'detect' | 'terms' | 'translate' | 'fill'

export interface TranslateTask {
  paperId: string
  status: 'running' | 'error'
  name: string
  stage: TranslateStage
  current: number
  total: number
  error?: string
}

/**
 * @description 翻译任务当前阶段的展示文案（失败态优先）。
 */
export function stageLabel(t: TranslateTask): string {
  if (t.status === 'error')
    return '失败'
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

interface TranslationsState {
  tasks: Record<string, TranslateTask>
  start: (attachmentId: string, paperId: string, name: string) => void
  progress: (attachmentId: string, stage: TranslateStage, current: number, total: number) => void
  fail: (attachmentId: string, error?: string) => void
  cancelled: (attachmentId: string) => void
  done: (attachmentId: string) => void
  /** 乐观摘行 + invoke 主进程取消（主进程完成后 cancelled 事件 clear 为 no-op） */
  cancel: (attachmentId: string) => void
  clear: (attachmentId: string) => void
}

/**
 * @description 翻译任务进度状态（按附件聚合的进行中任务与阶段进度）。
 */
export const useTranslations = create<TranslationsState>(set => ({
  tasks: {},
  start: (attachmentId, paperId, name) =>
    set(s => ({
      tasks: {
        ...s.tasks,
        [attachmentId]: {
          paperId,
          status: 'running',
          name,
          stage: 'detect',
          current: 0,
          total: 0,
        },
      },
    })),
  progress: (attachmentId, stage, current, total) =>
    set((s) => {
      const t = s.tasks[attachmentId]
      if (!t || t.status !== 'running')
        return s
      return {
        tasks: {
          ...s.tasks,
          [attachmentId]: { ...t, stage, current, total },
        },
      }
    }),
  fail: (attachmentId, error) =>
    set((s) => {
      const t = s.tasks[attachmentId]
      if (!t)
        return s
      return {
        tasks: {
          ...s.tasks,
          [attachmentId]: { ...t, status: 'error', error },
        },
      }
    }),
  cancelled: (attachmentId) => {
    set((s) => {
      if (!s.tasks[attachmentId])
        return s
      const next = { ...s.tasks }
      delete next[attachmentId]
      return { tasks: next }
    })
  },
  done: (attachmentId) => {
    set((s) => {
      if (!s.tasks[attachmentId])
        return s
      const next = { ...s.tasks }
      delete next[attachmentId]
      return { tasks: next }
    })
  },
  cancel: (attachmentId) => {
    void window.api.cancelTranslation(attachmentId)
    set((s) => {
      if (!s.tasks[attachmentId])
        return s
      const next = { ...s.tasks }
      delete next[attachmentId]
      return { tasks: next }
    })
  },
  clear: (attachmentId) => {
    set((s) => {
      if (!s.tasks[attachmentId])
        return s
      const next = { ...s.tasks }
      delete next[attachmentId]
      return { tasks: next }
    })
  },
}))
