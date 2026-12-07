/**
 * @description 渲染层日志收敛：electron-log/renderer 经主进程 IPC 写入同一日志文件；
 * 另挂 window.onerror / unhandledrejection 兜底。scope 按入口域。
 */

import log from 'electron-log/renderer'

export type LogScope = 'main-ui' | 'tabs-shell' | 'reader' | 'agent-chat'

let scoped = log.scope('main-ui')

/**
 * @description 初始化入口域 logger 并挂 window.onerror / unhandledrejection 兜底；返回该域 logger。
 */
export function initLogger(scope: LogScope): typeof scoped {
  scoped = log.scope(scope)
  window.addEventListener('error', (e) => {
    scoped.error(
      `[window.onerror] ${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`,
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
