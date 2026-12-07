/**
 * @description updater 域服务：electron-updater 状态机封装——启动延迟检查一次、发现新版后台自动下载、
 * 用户点击后静默安装。托管源为 GitHub Releases（provider 由 electron-builder 打包时写入 app-update.yml）。
 */

import type { Emitter } from '@main/infra/core'
import type { UpdaterSnapshot } from '@shared/updater'
import { join } from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'
import { autoUpdater } from 'electron-updater'
import { existsSync } from 'fs-extra'

const AUTO_CHECK_DELAY_MS = 30_000

const updaterLog = log.scope('updater')

let emit: Emitter | null = null
let autoCheckTimer: NodeJS.Timeout | null = null
let state: UpdaterSnapshot = {
  appVersion: app.getVersion(),
  phase: 'idle',
  version: null,
  received: 0,
  total: 0,
  error: null,
}

/**
 * @description 合并状态快照并向渲染层广播 updater-state 事件。
 */
function setState(patch: Partial<UpdaterSnapshot>): void {
  state = {
    ...state,
    ...patch,
  }
  emit?.('updater-state', state)
}

/**
 * @description dev 手动检查是否可用：项目根存在 dev-app-update.yml 即激活 electron-updater 的开发模式更新配置。
 */
function devCheckAvailable(): boolean {
  return existsSync(join(app.getAppPath(), 'dev-app-update.yml'))
}

/**
 * @description 接线 autoUpdater 事件并广播状态；重复装配时先清旧监听。
 * @param emitRef 事件广播引用。
 * @remarks allowPrerelease 不显式设置：默认值即「当前版本为正式版时只收正式版、测试版继续收测试版」。
 *  dev（未打包）下设 forceDevUpdateConfig 走项目根 dev-app-update.yml，供手动预览完整更新链。
 */
export function startUpdater(emitRef: Emitter): void {
  emit = emitRef
  autoUpdater.logger = updaterLog
  // 发现新版即后台静默下载，安装时机留给用户（设置页点击或退出应用时）
  autoUpdater.autoDownload = true
  if (!app.isPackaged)
    autoUpdater.forceDevUpdateConfig = true
  autoUpdater.removeAllListeners()
  autoUpdater.on('checking-for-update', () => {
    setState({
      phase: 'checking',
      version: null,
      received: 0,
      total: 0,
      error: null,
    })
  })
  autoUpdater.on('update-available', (info) => {
    setState({ phase: 'downloading', version: info.version, error: null })
  })
  autoUpdater.on('update-not-available', () => {
    setState({
      phase: 'idle',
      version: null,
      received: 0,
      total: 0,
      error: null,
    })
  })
  autoUpdater.on('download-progress', (progress) => {
    setState({ phase: 'downloading', received: progress.transferred, total: progress.total })
  })
  autoUpdater.on('update-downloaded', (info) => {
    setState({ phase: 'downloaded', version: info.version, error: null })
  })
  autoUpdater.on('error', (error) => {
    updaterLog.error(`更新流程失败: ${error.message}`)
    setState({ phase: 'idle', error: error.message })
  })
}

/**
 * @description 应用启动后安排一次自动检查；仅打包版生效，重复调用不重排。
 */
export function scheduleStartupCheck(): void {
  if (!app.isPackaged || autoCheckTimer)
    return
  autoCheckTimer = setTimeout(() => {
    autoCheckTimer = null
    void checkForUpdates().catch(() => {
      // 状态机已置错误并记日志；启动检查失败静默，不打扰用户
    })
  }, AUTO_CHECK_DELAY_MS)
}

/**
 * @description 读取当前更新状态快照。
 */
export function getUpdaterStatus(): UpdaterSnapshot {
  return state
}

/**
 * @description 检查更新；发现新版后自动进入后台下载（状态经事件推送）。
 * @returns 检查完成后的状态快照。
 * @remarks dev（未打包）无 dev-app-update.yml 时抛错；已有检查/下载/待装任务时直接返回当前快照不重查。
 *  失败时状态机回落 idle 并携带 error，同时向调用方抛出（手动检查显示、启动检查静默）。
 */
export async function checkForUpdates(): Promise<UpdaterSnapshot> {
  if (!app.isPackaged && !devCheckAvailable())
    throw new Error('开发模式不支持自动更新')
  if (state.phase !== 'idle')
    return state
  setState({
    phase: 'checking',
    version: null,
    received: 0,
    total: 0,
    error: null,
  })
  try {
    await autoUpdater.checkForUpdates()
  }
  catch (error) {
    setState({
      phase: 'idle',
      error: error instanceof Error
        ? error.message
        : String(error),
    })
    throw error
  }
  return state
}

/**
 * @description 退出应用并静默安装已下载的更新，装完自动重启。
 * @throws 更新包尚未就绪时抛错。
 */
export function installUpdate(): void {
  if (state.phase !== 'downloaded')
    throw new Error('更新包尚未就绪')
  autoUpdater.quitAndInstall(true, true)
}
