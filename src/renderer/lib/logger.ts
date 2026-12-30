/**
 * @description 渲染层日志收敛：electron-log/renderer 经主进程 IPC 写入同一日志文件；
 * 另挂 window.onerror / unhandledrejection 兜底。scope 按入口域。
 */

import log from 'electron-log/renderer'

export type LogScope = 'main-ui' | 'tabs-shell' | 'reader' | 'agent-chat'

let scoped = log.scope('main-ui')

/**
 * @description 初始化入口域 logger 并挂 window.onerror / unhandledrejection 兜底；返回该域 logger。
 * @param scope 当前窗口的日志域。
 * @param getResizeContext 在浏览器报告尺寸通知循环时补充当前布局信息。
 */
export function initLogger(scope: LogScope, getResizeContext?: () => string): typeof scoped {
  scoped = log.scope(scope)
  window.addEventListener('error', (e) => {
    const context = getResizeContext && e.message === 'ResizeObserver loop completed with undelivered notifications.'
      ? ` ${getResizeContext()}`
      : ''
    scoped.error(
      `[window.onerror] ${e.message} @ ${e.filename}:${e.lineno}:${e.colno}${context}`,
      e.error instanceof Error
        ? e.error.stack
        : '',
    )
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r: unknown = e.reason
    scoped.error('[unhandledrejection]', r instanceof Error
      ? r.stack
      : String(r))
  })
  return scoped
}

/**
 * @description 当前入口域的 logger（未 init 前默认 main-ui）。
 */
export function logger(): typeof scoped {
  return scoped
}
