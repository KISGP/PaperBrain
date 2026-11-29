// 窗口状态转播：frameless 自绘窗控的最大化/还原图标状态单点接线。
import type { BrowserWindow } from 'electron'
import { broadcast } from '../app/events'

/**
 * @description 挂接窗口最大化状态转播：maximize/unmaximize 时向本窗渲染层单发 "maximized"（自绘窗控据此切换图标）。
 * @param win 目标 frameless 窗口。
 * @remarks 各 frameless 窗（主窗/阅读窗壳/聊天窗）共用；只发给本窗不全局广播，渲染层挂载时另经 isMaximized 查询初始态。
 */
export function bindMaximizedBroadcast(win: BrowserWindow): void {
  win.on('maximize', () => broadcast('maximized', true, win))
  win.on('unmaximize', () => broadcast('maximized', false, win))
}
