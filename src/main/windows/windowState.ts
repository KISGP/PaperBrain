/**
 * @description 窗口状态转播：frameless 自绘窗控的最大化/还原图标状态单点接线。
 */

import type { BrowserWindow } from 'electron'

/**
 * @description 事件广播端口：由装配层注入 broadcast 实现，windows 层不反向依赖 app 装配层。
 */
let broadcastFn: ((channel: string, payload: unknown, only?: BrowserWindow) => void) | null = null

/**
 * @description 接线事件广播端口。
 * @param fn 广播实现，传入 null 解除接线。
 */
export function setMaximizedBroadcast(fn: ((channel: string, payload: unknown, only?: BrowserWindow) => void) | null): void {
  broadcastFn = fn
}

/**
 * @description 挂接窗口最大化状态转播：maximize/unmaximize 时向本窗渲染层单发 "maximized"（自绘窗控据此切换图标）。
 * @param win 目标 frameless 窗口。
 * @remarks 各 frameless 窗（主窗/阅读窗壳/聊天窗）共用；只发给本窗不全局广播，渲染层挂载时另经 isMaximized 查询初始态。
 */
export function bindMaximizedBroadcast(win: BrowserWindow): void {
  win.on('maximize', () => broadcastFn?.('maximized', true, win))
  win.on('unmaximize', () => broadcastFn?.('maximized', false, win))
}
