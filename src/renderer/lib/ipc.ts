/**
 * @description 渲染层 IPC 薄封装：事件订阅/广播 + 原生文件拖入合成。
 * window.api 由 preload contextBridge 暴露（契约：src/shared/api.d.ts）。
 */

import { type ReaderTabEventPayload } from '@shared/readerTabs'
import { type AttachmentDropSources, type AttachmentSource } from '@shared/types'

type UnlistenFn = () => void

/**
 * @description 订阅主进程/其他窗口事件（返回退订函数）；不显式给出载荷类型时按事件名从
 *   BackendEventPayload 表推断，未登记的事件名回落 unknown。
 * @param event 事件名。
 * @param handler 事件回调；载荷类型由事件名或显式泛型决定。
 * @returns 退订函数。
 */
export function listen<Event extends string>(
  event: Event,
  handler: (e: { payload: ReaderTabEventPayload<Event> }) => void,
): () => void
/**
 * @description 订阅主进程/其他窗口事件（载荷类型由调用方显式声明，用于未进事件表的名字）。
 * @param event 事件名。
 * @param handler 事件回调。
 * @returns 退订函数。
 */
export function listen<T>(
  event: string,
  handler: (e: { payload: T }) => void,
): () => void
export function listen<T = unknown>(
  event: string,
  handler: (e: { payload: T }) => void,
): () => void {
  return window.api.on(event, e => handler({ payload: e.payload as T }))
}

/**
 * @description 广播事件到全部窗口（阅读窗/主窗同步用）。
 */
export function emit(event: string, payload?: unknown): void {
  window.api.emit(event, payload)
}

/**
 * @description 主窗口原生文件拖放事件及待解析的附件来源。
 */
export type DragDropEvent
  = | { type: 'enter', position: { x: number, y: number } }
    | { type: 'over', position: { x: number, y: number } }
    | { type: 'drop', sources: Promise<AttachmentDropSources>, targetId: string | null }
    | { type: 'leave' }

/**
 * @description 把文件磁盘路径转换为附件入库来源，默认放在附件根目录。
 * @param paths 外部文件的磁盘绝对路径。
 * @returns 以原文件名为目标相对路径的来源清单。
 */
export function attachmentSourcesFromPaths(paths: string[]): AttachmentSource[] {
  return paths.map(sourcePath => ({
    sourcePath,
    relativePath: sourcePath.split(/[\\/]/).pop() ?? '',
  }))
}

/**
 * @description 从系统拖放数据递归读取文件，并保留被拖入目录的名称与层级。
 * @param dataTransfer 系统提供的拖放载荷。
 * @returns 文件来源与目录相对路径清单。
 * @remarks 目录读取失败或 Electron 无法解析磁盘路径时抛错。
 */
export async function attachmentSourcesFromDataTransfer(dataTransfer: DataTransfer): Promise<AttachmentDropSources> {
  const files: AttachmentSource[] = []
  const directories: string[] = []
  const readEntries = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
    new Promise((resolve, reject) => {
      const entries: FileSystemEntry[] = []
      const read = (): void => {
        reader.readEntries((batch) => {
          if (!batch.length) {
            resolve(entries)
            return
          }
          entries.push(...batch)
          read()
        }, reject)
      }
      read()
    })
  const visit = async (entry: FileSystemEntry, parent: string[]): Promise<void> => {
    if (entry.name.startsWith('.'))
      return
    const parts = [...parent, entry.name]
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => {
        (entry as FileSystemFileEntry).file(resolve, reject)
      })
      const sourcePath = window.api.pathForFile(file)
      if (!sourcePath)
        throw new Error(`无法读取拖入文件的磁盘路径：${entry.name}`)
      files.push({
        sourcePath,
        relativePath: parts.join('/'),
      })
      return
    }
    if (entry.isDirectory) {
      directories.push(parts.join('/'))
      const children = await readEntries((entry as FileSystemDirectoryEntry).createReader())
      for (const child of children)
        await visit(child, parts)
    }
  }

  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== 'file')
      continue
    const entry = item.webkitGetAsEntry()
    if (entry) {
      await visit(entry, [])
      continue
    }
    const file = item.getAsFile()
    if (!file || file.name.startsWith('.'))
      continue
    const sourcePath = window.api.pathForFile(file)
    if (!sourcePath)
      throw new Error(`无法读取拖入文件的磁盘路径：${file.name}`)
    files.push({ sourcePath, relativePath: file.name })
  }

  if (files.length || directories.length) {
    const directorySet = new Set(directories)
    const uniqueDirectories = Array.from(directorySet)
    return {
      files,
      directories: uniqueDirectories,
    }
  }
  return {
    files: Array.from(dataTransfer.files)
      .filter(file => !file.name.startsWith('.'))
      .map((file) => {
        const sourcePath = window.api.pathForFile(file)
        if (!sourcePath)
          throw new Error(`无法读取拖入文件的磁盘路径：${file.name}`)
        return { sourcePath, relativePath: file.name }
      }),
    directories: [],
  }
}

/**
 * @description 订阅主窗口原生文件拖放事件，并在放下时同步解析目标。
 * @param handler 接收拖放事件的处理函数。
 * @param resolveDropTarget 根据放下坐标解析目标论文 id。
 * @returns 移除窗口级拖放监听器的函数。
 */
export function onDragDropEvent(
  handler: (e: { payload: DragDropEvent }) => void,
  resolveDropTarget: (position: { x: number, y: number }) => string | null,
): UnlistenFn {
  const win = window
  let inside = false
  const hasExternalFiles = (e: DragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const pos = (e: DragEvent) => ({ x: e.clientX, y: e.clientY })
  const onDragEnter = (e: DragEvent) => {
    if (!hasExternalFiles(e))
      return
    e.preventDefault()
    inside = true
    handler({
      payload: {
        type: 'enter',
        position: pos(e),
      },
    })
  }
  const onDragOver = (e: DragEvent) => {
    if (!hasExternalFiles(e))
      return
    e.preventDefault()
    if (!inside)
      return
    handler({
      payload: {
        type: 'over',
        position: pos(e),
      },
    })
  }
  const onDrop = (e: DragEvent) => {
    if (!hasExternalFiles(e))
      return
    e.preventDefault()
    inside = false
    const position = pos(e)
    const targetId = resolveDropTarget(position)
    const sources = attachmentSourcesFromDataTransfer(e.dataTransfer!)
    handler({
      payload: {
        type: 'drop',
        sources,
        targetId,
      },
    })
  }
  const onDragLeave = (e: DragEvent) => {
    if (e.relatedTarget)
      return // 仅离开窗口边界才算 leave
    if (!inside)
      return
    inside = false
    handler({
      payload: { type: 'leave' },
    })
  }

  win.addEventListener('dragenter', onDragEnter)
  win.addEventListener('dragover', onDragOver)
  win.addEventListener('drop', onDrop)
  win.addEventListener('dragleave', onDragLeave)
  return () => {
    win.removeEventListener('dragenter', onDragEnter)
    win.removeEventListener('dragover', onDragOver)
    win.removeEventListener('drop', onDrop)
    win.removeEventListener('dragleave', onDragLeave)
  }
}
