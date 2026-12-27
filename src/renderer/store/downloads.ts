import { logger } from '@renderer/lib/logger'
import { create } from 'zustand'

/**
 * @description 后台任务类别。
 */
export type DownloadTaskKind = 'pdf' | 'attachment-copy' | 'latex-copy'

/**
 * @description 类别→界面名词唯一事实源（进度行、状态行、取消文案同读此表）。
 */
export const DOWNLOAD_KIND_NOUNS: Record<DownloadTaskKind, string> = {
  'pdf': '下载',
  'attachment-copy': '复制',
  'latex-copy': '导入',
}

/**
 * @description 列表中显示的单个 PDF 下载或文件复制任务。
 */
export interface DownloadTask {
  id: string
  paperId: string
  kind: DownloadTaskKind
  batchId?: string
  status: 'queued' | 'downloading' | 'copying' | 'cancelling' | 'error'
  name: string
  received: number
  total: number
  speed: number
  lastTs?: number
  error?: string
  failures?: Array<{ fileName: string, error: string }>
}

/**
 * @description 列表后台任务状态与操作。
 */
interface DownloadsState {
  tasks: Record<string, DownloadTask>
  start: (paperId: string, name: string) => void
  progress: (paperId: string, received: number, total: number) => void
  fail: (paperId: string, error?: string) => void
  cancel: (paperId: string) => void
  clear: (paperId: string) => void
  startAttachmentCopy: (batchId: string, paperId: string, fileName: string) => void
  progressAttachmentCopy: (batchId: string, paperId: string, fileName: string, received: number, total: number) => void
  failAttachmentCopy: (batchId: string, paperId: string, fileName: string, error: string) => void
  finishAttachmentCopy: (batchId: string, cancelled: boolean) => void
  cancelAttachmentCopy: (batchId: string) => Promise<void>
  progressLatexCopy: (taskId: string, paperId: string, fileName: string, received: number, total: number) => void
  failLatexCopy: (taskId: string, paperId: string, fileName: string, error: string) => void
  clearTask: (taskId: string) => void
}

/**
 * @description PDF 下载任务 id（任务表键）。
 */
export function pdfTaskId(paperId: string): string {
  return `pdf:${paperId}`
}

function copyTaskId(batchId: string): string {
  return `copy:${batchId}`
}

function latexTaskId(taskId: string): string {
  return `latex:${taskId}`
}

function updatedProgress(
  task: DownloadTask,
  name: string,
  received: number,
  total: number,
  status: DownloadTask['status'],
): DownloadTask {
  const newFile = name !== task.name
  const nextReceived = newFile
    ? received
    : Math.max(task.received, received)
  const now = performance.now()
  const dt = task.lastTs !== undefined
    ? (now - task.lastTs) / 1000
    : Infinity
  const instant = dt > 0.1
    ? Math.max(0, nextReceived - (newFile ? 0 : task.received)) / dt
    : task.speed
  return {
    ...task,
    name,
    status: task.status === 'cancelling'
      ? 'cancelling'
      : status,
    received: nextReceived,
    total: newFile
      ? total
      : total || task.total,
    speed: newFile
      ? 0
      : task.lastTs !== undefined
        ? instant * 0.5 + task.speed * 0.5
        : instant,
    lastTs: now,
  }
}

/**
 * @description 按论文索引进度任务，供虚拟列表构建每篇论文的任务行。
 * @param tasks 以唯一任务标识为键的进度任务表。
 * @returns 论文 id 到任务数组的映射。
 */
export function tasksByPaper(tasks: Readonly<Record<string, DownloadTask>>): Record<string, DownloadTask[]> {
  const result: Record<string, DownloadTask[]> = {}
  for (const task of Object.values(tasks)) {
    const paperTasks = result[task.paperId] ?? []
    paperTasks.push(task)
    result[task.paperId] = paperTasks
  }
  return result
}

/**
 * @description 前端内存态的后台任务表：PDF 下载、附件复制批次与 LaTeX 单文件导入各自使用唯一任务标识。
 */
export const useDownloads = create<DownloadsState>((set, get) => ({
  tasks: {},
  start: (paperId, name) => {
    const id = pdfTaskId(paperId)
    set(s => ({
      tasks: {
        ...s.tasks,
        [id]: {
          id,
          paperId,
          kind: 'pdf',
          status: 'downloading',
          name,
          received: 0,
          total: 0,
          speed: 0,
        },
      },
    }))
  },
  progress: (paperId, received, total) =>
    set((s) => {
      const id = pdfTaskId(paperId)
      const task = s.tasks[id]
      if (!task || task.status !== 'downloading')
        return s
      const updated = updatedProgress(task, task.name, received, total, 'downloading')
      return {
        tasks: { ...s.tasks, [id]: updated },
      }
    }),
  fail: (paperId, error) =>
    set((s) => {
      const id = pdfTaskId(paperId)
      const task = s.tasks[id]
      if (!task)
        return s
      return {
        tasks: {
          ...s.tasks,
          [id]: { ...task, status: 'error', error },
        },
      }
    }),
  cancel: (paperId) => {
    const id = pdfTaskId(paperId)
    const task = get().tasks[id]
    if (task?.status !== 'downloading')
      return
    const pending: DownloadTask = { ...task, status: 'cancelling' }
    set(s => ({
      tasks: { ...s.tasks, [id]: pending },
    }))
    void window.api.cancelDownload(paperId).catch((error: unknown) => {
      logger().error('取消 PDF 下载失败', error)
      set(s => s.tasks[id] === pending
        ? {
            tasks: { ...s.tasks, [id]: task },
          }
        : s)
    })
  },
  clear: paperId =>
    set((s) => {
      const next = { ...s.tasks }
      delete next[pdfTaskId(paperId)]
      return { tasks: next }
    }),
  startAttachmentCopy: (batchId, paperId, fileName) =>
    set((s) => {
      const id = copyTaskId(batchId)
      if (s.tasks[id])
        return s
      return {
        tasks: {
          ...s.tasks,
          [id]: {
            id,
            paperId,
            batchId,
            kind: 'attachment-copy',
            status: 'queued',
            name: fileName,
            received: 0,
            total: 0,
            speed: 0,
            failures: [],
          },
        },
      }
    }),
  progressAttachmentCopy: (batchId, paperId, fileName, received, total) =>
    set((s) => {
      const id = copyTaskId(batchId)
      const task = s.tasks[id] ?? {
        id,
        paperId,
        batchId,
        kind: 'attachment-copy' as const,
        status: 'queued' as const,
        name: fileName,
        received: 0,
        total: 0,
        speed: 0,
        failures: [],
      }
      if (task.status === 'cancelling' || task.status === 'error')
        return s
      return {
        tasks: {
          ...s.tasks,
          [id]: updatedProgress(task, fileName, received, total, 'copying'),
        },
      }
    }),
  failAttachmentCopy: (batchId, paperId, fileName, error) =>
    set((s) => {
      const id = copyTaskId(batchId)
      const task = s.tasks[id] ?? {
        id,
        paperId,
        batchId,
        kind: 'attachment-copy' as const,
        status: 'copying' as const,
        name: fileName,
        received: 0,
        total: 0,
        speed: 0,
        failures: [],
      }
      return {
        tasks: {
          ...s.tasks,
          [id]: {
            ...task,
            failures: [
              ...(task.failures ?? []),
              { fileName, error },
            ],
          },
        },
      }
    }),
  finishAttachmentCopy: (batchId, cancelled) =>
    set((s) => {
      const id = copyTaskId(batchId)
      const task = s.tasks[id]
      if (!task)
        return s
      if (!task.failures?.length) {
        const next = { ...s.tasks }
        delete next[id]
        return { tasks: next }
      }
      const failures = task.failures
      return {
        tasks: {
          ...s.tasks,
          [id]: {
            ...task,
            status: 'error',
            name: failures.at(-1)?.fileName ?? task.name,
            error: `${cancelled ? '复制已取消，' : ''}${failures.length} 个文件复制失败：\n${failures.map(failure => `${failure.fileName}：${failure.error}`).join('\n')}`,
          },
        },
      }
    }),
  cancelAttachmentCopy: async (batchId) => {
    const id = copyTaskId(batchId)
    set((s) => {
      const task = s.tasks[id]
      if (!task || task.status === 'error')
        return s
      return {
        tasks: {
          ...s.tasks,
          [id]: { ...task, status: 'cancelling' },
        },
      }
    })
    try {
      await window.api.cancelAttachmentCopy(batchId)
    }
    catch (error) {
      set((s) => {
        const task = s.tasks[id]
        if (!task || task.status !== 'cancelling')
          return s
        return {
          tasks: {
            ...s.tasks,
            [id]: { ...task, status: 'copying' },
          },
        }
      })
      throw error
    }
  },
  progressLatexCopy: (taskId, paperId, fileName, received, total) =>
    set((s) => {
      const id = latexTaskId(taskId)
      const task = s.tasks[id] ?? {
        id,
        paperId,
        kind: 'latex-copy' as const,
        status: 'copying' as const,
        name: fileName,
        received: 0,
        total: 0,
        speed: 0,
      }
      if (task.status === 'error')
        return s
      return {
        tasks: {
          ...s.tasks,
          [id]: updatedProgress(task, fileName, received, total, 'copying'),
        },
      }
    }),
  failLatexCopy: (taskId, paperId, fileName, error) =>
    set((s) => {
      const id = latexTaskId(taskId)
      const task = s.tasks[id] ?? {
        id,
        paperId,
        kind: 'latex-copy' as const,
        status: 'copying' as const,
        name: fileName,
        received: 0,
        total: 0,
        speed: 0,
      }
      return {
        tasks: {
          ...s.tasks,
          [id]: { ...task, status: 'error', error },
        },
      }
    }),
  clearTask: taskId =>
    set((s) => {
      const next = { ...s.tasks }
      delete next[taskId]
      return { tasks: next }
    }),
}))
