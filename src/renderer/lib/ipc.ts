// 渲染层 IPC 薄封装：事件订阅/广播 + 原生文件拖入合成。
// window.api 由 preload contextBridge 暴露（契约：src/shared/api.d.ts）。

type UnlistenFn = () => void

/**
 * @description 订阅主进程/其他窗口事件（返回退订函数）。
 */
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

export type DragDropEvent
  = | { type: 'enter', paths: string[], position: { x: number, y: number } }
    | { type: 'over', position: { x: number, y: number } }
    | { type: 'drop', paths: string[], position: { x: number, y: number } }
    | { type: 'leave' }

/**
 * @description 原生文件拖入：窗口级 HTML5 拖放事件合成（paths 经 pathForFile 换磁盘绝对路径）。
 */
export function onDragDropEvent(handler: (e: { payload: DragDropEvent }) => void): UnlistenFn {
  const win = window
  let inside = false
  const hasExternalFiles = (e: DragEvent): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const pos = (e: DragEvent) => ({ x: e.clientX, y: e.clientY })
  const pathsOf = (e: DragEvent): string[] =>
    Array.from(e.dataTransfer?.files ?? [])
      .map(f => window.api.pathForFile(f))
      .filter(p => p)

  const onDragEnter = (e: DragEvent) => {
    if (!hasExternalFiles(e))
      return
    e.preventDefault()
    inside = true
    handler({
      payload: {
        type: 'enter',
        paths: pathsOf(e),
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
    handler({
      payload: {
        type: 'drop',
        paths: pathsOf(e),
        position: pos(e),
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
