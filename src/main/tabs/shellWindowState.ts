import type { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'
import { readFileSync, renameSync, writeFileSync } from 'fs-extra'

/**
 * @description 本机最近关闭的阅读窗状态，尺寸取自还原状态。
 */
interface ShellWindowState {
  width: number
  height: number
  maximized: boolean
}

/**
 * @description 定位阅读窗的本机状态文件。
 */
function statePath(): string {
  return join(app.getPath('userData'), 'reader-window-state.json')
}

/**
 * @description 读取最近关闭的阅读窗状态，文件缺失或损坏时回退默认窗口。
 */
export function readShellWindowState(): ShellWindowState | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(statePath(), 'utf8'))
    if (value && typeof value === 'object'
      && 'width' in value && typeof value.width === 'number' && Number.isSafeInteger(value.width) && value.width > 0
      && 'height' in value && typeof value.height === 'number' && Number.isSafeInteger(value.height) && value.height > 0
      && 'maximized' in value && typeof value.maximized === 'boolean') {
      return { width: value.width, height: value.height, maximized: value.maximized }
    }
    log.warn('阅读窗状态无效，使用默认窗口。')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      log.warn('读取阅读窗状态失败。', error)
  }
}

/**
 * @description 持久化阅读窗的还原尺寸和最大化状态。
 */
export function saveShellWindowState(win: BrowserWindow): void {
  try {
    const { width, height } = win.getNormalBounds()
    const state: ShellWindowState = {
      width,
      height,
      maximized: win.isMaximized(),
    }
    const file = statePath()
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(state), 'utf8')
    renameSync(temporary, file)
  }
  catch (error) {
    log.warn('保存阅读窗状态失败。', error)
  }
}
