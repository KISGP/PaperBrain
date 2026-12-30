/**
 * @description PaperBrain Electron 主进程入口：日志 → 就绪 → 存储检查 →（就绪：后端+主界面；未就绪：主窗引导页）。
 */

import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { type Backend, type Deps, initBackend } from '@main/app/backend'
import { runIsolatedDatabaseSelfCheck } from '@main/app/dbCheck'
import { broadcast, broadcastBackendEvent, installEventChannel } from '@main/app/events'
import { invokeRoute } from '@main/app/ipc'
import { installPbimgProtocol } from '@main/app/protocol'
import { cleanupPreviousDir, inspectWelcomeStorage, type WelcomeStorage } from '@main/app/welcome'
import { startReadingTimer } from '@main/app/workflows/readingTime'
import { stopAnnotatedPdfExports, stopModelDownloads } from '@main/domains/extract'
import { cancelAllCompiles, cancelEngineInstall, cleanupEngineArtifacts, cleanupPreviews } from '@main/domains/latex'
import { AttachmentWatcher } from '@main/domains/papers'
import { getSettings } from '@main/domains/settings'
import { isConflictResolutionBlocked, startScheduler } from '@main/domains/sync'
import { scheduleStartupCheck, startUpdater } from '@main/domains/updater'
import { closeAllTabs, destroyAll, isPaperActivelyRead, setQuitting } from '@main/tabs'
import { resolveIcon } from '@main/windows/appIcon'
import { deliverAgentEvent } from '@main/windows/chatWindow'
import {
  allowMainWindowCloseForQuit,
  createMainWindow,
  getMainWindow,
  setMainWindowMinimizeToTrayOnClose,
  showMainWindow,
} from '@main/windows/mainWindow'
import {
  initThemeProvider,
  resolvedSchemePair,
  resolvedTheme,
  resolvedThemeScheme,
  resolvedUiStyle,
  syncWindowBackgrounds,
} from '@main/windows/theme'
import { setMaximizedBroadcast } from '@main/windows/windowState'
import { isCancelledError } from '@shared/cancelledError'
import { isChatDocKey } from '@shared/docKey'
import { ZOTERO_CONNECTOR_BIND_FAILURE_EVENT } from '@shared/zotero'
import { app, BrowserWindow, crashReporter, dialog, ipcMain, Menu, nativeTheme, protocol, Tray } from 'electron'
import log from 'electron-log/main'

app.setName('PaperBrain')
const rootLog = log.scope('main')
if (process.argv.includes('--db-check')) {
  log.transports.file.level = false
  try {
    app.exit(runIsolatedDatabaseSelfCheck()
      ? 0
      : 1)
  }
  catch (error) {
    rootLog.error('数据库自检无法完成', error)
    app.exit(1)
  }
}
else {
  crashReporter.start({ uploadToServer: false })
  log.initialize()
  log.errorHandler.startCatching({ showDialog: false })
  log.eventLogger.startLogging()
  log.transports.file.resolvePathFn = () => join(app.getPath('userData'), 'logs', 'main.log')
  log.transports.file.level = 'info'
  log.transports.file.maxSize = 1024 * 1024
  log.transports.console.level = app.isPackaged ? 'error' : 'info'
  rootLog.info(`crash dump directory=${app.getPath('crashDumps')}`)
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'pbimg',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
])

let backend: Backend | null = null
let startingBackend = false
let attachmentWatcher: AttachmentWatcher | null = null
let stopSyncScheduler: (() => void) | null = null
let stopReadingTimer: (() => void) | null = null
let quitPreparationStarted = false
let quitCanProceed = false
let appTray: Tray | null = null
let startupStatusOverride: { kind: 'directory-unavailable', path: string, error: string, configured: boolean } | null = null
const startupTimings: Record<string, number> = {}

/**
 * @description 裁决等待恢复时可查询同步状态或重试提交的命令。
 */
const CONFLICT_RECOVERY_COMMANDS = new Set([
  'open_logs',
  'sync_get_configuration',
  'sync_get_history',
  'sync_run',
  'sync_resolve_conflicts',
])

/**
 * @description 依赖句柄只读访问（装配完成前为 null）。
 * @returns 已装配的依赖；装配前返回 null。
 */
const getDeps = (): Deps | null => backend?.deps ?? null

/**
 * @description 托盘激活时显示主窗。
 */
function openMainWindow(): void {
  showMainWindow(backend ? 'app' : 'welcome')
}

/**
 * @description 创建用于恢复主窗和退出应用的系统托盘入口。
 * @returns 托盘图标已创建或已存在时返回 true。
 */
function createApplicationTray(): boolean {
  if (appTray)
    return true
  const icon = resolveIcon()
  if (!icon) {
    rootLog.error('系统托盘图标不可用')
    return false
  }
  appTray = new Tray(icon)
  appTray.setToolTip('PaperBrain')
  appTray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 PaperBrain', click: openMainWindow },
    { type: 'separator' },
    {
      label: '退出 PaperBrain',
      click: () => app.quit(),
    },
  ]))
  appTray.on('click', openMainWindow)
  return true
}

/**
 * @description 应用托盘可见性与主窗关闭行为同步到设置值。
 * @param enabled 是否在关闭主窗时驻留系统托盘。
 */
function applyMinimizeToTraySetting(enabled: boolean): void {
  if (enabled) {
    setMainWindowMinimizeToTrayOnClose(createApplicationTray())
    return
  }
  appTray?.destroy()
  appTray = null
  setMainWindowMinimizeToTrayOnClose(false)
}

/**
 * @description 初始化后端；主窗不存在时创建。
 * @param storage 通过存储检查的根目录。
 * @returns 初始化成功时返回 true；失败时置启动状态覆盖并返回 false。
 */
async function startApplication(storage: WelcomeStorage): Promise<boolean> {
  if (backend)
    return true
  const backendStartedAt = performance.now()
  const dataDir = storage.dataDir
  let prepared: Backend
  try {
    startingBackend = true
    prepared = await initBackend(
      dataDir,
      (event, payload) => {
        if (event === ZOTERO_CONNECTOR_BIND_FAILURE_EVENT) {
          const win = getMainWindow()
          if (win)
            broadcast('event', { event, payload }, win)
          return
        }
        if (event === 'agent-update' || event === 'agent-permission-request' || event === 'agent-permission-resolved') {
          const docKey = String((payload as { docKey?: unknown } | null)?.docKey ?? '')
          if (isChatDocKey(docKey)) {
            const win = getMainWindow()
            if (win && !win.isDestroyed())
              win.webContents.send('event', { event, payload })
            return
          }
          if (docKey && deliverAgentEvent(docKey, event, payload))
            return
          if (event === 'agent-update')
            return
        }
        broadcastBackendEvent(event, payload)
      },
      {
        showFontPicker: () =>
          dialog.showOpenDialog({
            title: '选择字体文件',
            filters: [
              {
                name: '字体文件',
                extensions: ['ttf', 'otf', 'ttc'],
              },
            ],
            properties: ['openFile', 'multiSelections'],
          }),
        showPickDir: () =>
          dialog.showOpenDialog({
            title: '选择文件夹',
            properties: ['openDirectory'],
          }),
        showPickZoteroDir: () =>
          dialog.showOpenDialog({
            title: '选择 Zotero 数据目录',
            properties: ['openDirectory'],
          }),
      },
      isPaperActivelyRead,
      storage.previousDir,
      (phase, durationMs) => {
        startupTimings[phase] = durationMs
      },
    )
  }
  catch (err) {
    const message = err instanceof Error
      ? err.message
      : String(err)
    startupStatusOverride = {
      kind: 'directory-unavailable',
      path: dataDir,
      error: message,
      configured: true,
    }
    rootLog.error(`backend startup failed dataDir=${dataDir}: ${message}`)
    return false
  }

  finally {
    startingBackend = false
  }
  if (quitPreparationStarted) {
    prepared.close()
    return false
  }
  backend = prepared
  startupStatusOverride = null
  const { deps: currentDeps } = prepared
  prepared.start()
  try {
    const settings = getSettings(currentDeps.core)
    applyMinimizeToTraySetting(settings.minimizeToTrayOnClose === true)
    cleanupPreviews(settings.latexPreviewRetentionDays)
    if (settings.zoteroConnectorEnabled !== false) {
      void currentDeps.connector.setEnabled(true).catch((error: unknown) => {
        rootLog.error('Zotero Connector 启动失败', error)
      })
    }
  }
  catch (error) {
    rootLog.error('应用后台服务设置初始化失败', error)
  }
  cleanupEngineArtifacts(currentDeps.core)
  try {
    attachmentWatcher = new AttachmentWatcher(currentDeps.core, currentDeps.emit)
  }
  catch (error) {
    rootLog.error('附件监听启动失败', error)
  }

  stopSyncScheduler = startScheduler(currentDeps.core, currentDeps.emit)
  stopReadingTimer = startReadingTimer(currentDeps)
  startUpdater(currentDeps.emit)
  scheduleStartupCheck()
  startupTimings.backend = performance.now() - backendStartedAt
  rootLog.info(`backend ready dataDir=${dataDir}`)
  void cleanupPreviousDir(storage)

  const mainWindowStartedAt = performance.now()
  const mainWindow = getMainWindow() ?? createMainWindow()
  mainWindow.once('ready-to-show', () => {
    const phaseTiming = (phase: string): string =>
      `${startupTimings[phase]?.toFixed(1) ?? 'n/a'}ms`
    rootLog.info(
      [
        'startup timing',
        `storage=${phaseTiming('storage')}`,
        `backend=${phaseTiming('backend')}`,
        `sqliteSchema=${phaseTiming('sqliteSchema')}`,
        `backendAssembly=${phaseTiming('backendAssembly')}`,
        `attachmentRepair=${phaseTiming('attachmentRepair')}`,
        `chatReconciliation=${phaseTiming('chatReconciliation')}`,
        `extractionRepair=${phaseTiming('extractionRepair')}`,
        `windowReady=${(performance.now() - mainWindowStartedAt).toFixed(1)}ms`,
        `total=${(process.uptime() * 1000).toFixed(1)}ms`,
      ].join(' '),
    )
  })
  return true
}

app.whenReady().then(async () => {
  initThemeProvider(() => {
    const current = getDeps()
    return current
      ? getSettings(current.core)
      : undefined
  })
  nativeTheme.on('updated', () => syncWindowBackgrounds())
  installPbimgProtocol(getDeps)
  installEventChannel(getDeps)
  setMaximizedBroadcast(broadcast)
  ipcMain.on('theme_boot', (event) => {
    event.returnValue = {
      theme: resolvedTheme(),
      uiStyle: resolvedUiStyle(),
      scheme: resolvedThemeScheme(),
      pair: resolvedSchemePair(),
    }
  })
  ipcMain.handle('invoke', async (event, cmd: string, args: Record<string, unknown>) => {
    try {
      if (cmd === 'welcome_use_dir' && (startingBackend || quitPreparationStarted))
        throw new Error('文库正在启动或关闭，请稍后重试。')
      if (cmd === 'welcome_get' && startupStatusOverride)
        return startupStatusOverride
      const deps = getDeps()
      const draftRecovery = (cmd === 'document_state' && args?.state === 'release')
        || (cmd === 'recover_document' && args?.copy === true)
      if (deps && !CONFLICT_RECOVERY_COMMANDS.has(cmd) && !draftRecovery && isConflictResolutionBlocked(deps.core))
        throw new Error('同步裁决尚待恢复，请重试同步后再访问文库')
      const result = await invokeRoute(getDeps, cmd, args ?? {}, event.sender)
      if (cmd === 'config_save') {
        const settingsPatch = args?.settings
        if (settingsPatch && typeof settingsPatch === 'object' && !Array.isArray(settingsPatch)) {
          const enabled = (settingsPatch as Record<string, unknown>).minimizeToTrayOnClose
          if (typeof enabled === 'boolean')
            applyMinimizeToTraySetting(enabled)
        }
      }
      if (
        cmd === 'welcome_get'
        && result && typeof result === 'object' && 'kind' in result
        && (result).kind === 'ready'
        && 'storage' in result
      ) {
        const storage = (result as { storage: WelcomeStorage }).storage
        return { kind: 'directory-ready', path: storage.dataDir }
      }
      if (
        cmd === 'welcome_use_dir'
        && result && typeof result === 'object' && 'kind' in result
        && (result).kind === 'ready'
        && 'storage' in result
      ) {
        const storage = (result as { storage: WelcomeStorage }).storage
        if (backend) {
          // 设置页换库：配置已落盘，后端仍连着旧库，延时自动重启切换（对齐迁移的延时重启）
          rootLog.info(`storage switch requested dataDir=${storage.dataDir} relaunch scheduled`)
          setTimeout(() => {
            app.relaunch()
            app.quit()
          }, 1200)
          return { kind: 'starting', dataDir: storage.dataDir }
        }
        if (await startApplication(storage)) {
          return { kind: 'starting', dataDir: storage.dataDir }
        }
        return startupStatusOverride
      }
      return result
    }
    catch (err) {
      if (isCancelledError(err)) {
        return {
          invokeError: { message: err.message, code: err.code },
        }
      }
      const message = err instanceof Error
        ? err.message
        : String(err)
      rootLog.error(`invoke ${cmd} 失败: ${message}`)
      return { invokeError: message }
    }
  })
  ipcMain.handle('isMaximized', event =>
    BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false)
  ipcMain.on('win', (event, action: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win)
      return
    if (action === 'minimize') {
      win.minimize()
    }
    else if (action === 'toggleMaximize') {
      if (win.isMaximized())
        win.unmaximize()
      else win.maximize()
    }
    else if (action === 'close') {
      win.close()
    }
  })
  const storageStartedAt = performance.now()
  const result = inspectWelcomeStorage()
  startupTimings.storage = performance.now() - storageStartedAt
  if (result.kind === 'ready') {
    if (!await startApplication(result.storage) && !quitPreparationStarted)
      createMainWindow('welcome')
    return
  }
  startupTimings.storage = performance.now() - storageStartedAt
  rootLog.info(
    `startup timing outcome=storage-recovery-required storage=${startupTimings.storage.toFixed(1)}ms total=${(process.uptime() * 1000).toFixed(1)}ms`,
  )
  createMainWindow('welcome')
}).catch((error: unknown) => {
  rootLog.error(`应用启动失败: ${String((error as Error)?.message ?? error)}`)
  app.quit()
})

app.on('before-quit', (event) => {
  if (quitCanProceed)
    return
  event.preventDefault()
  if (quitPreparationStarted)
    return
  quitPreparationStarted = true
  void (async () => {
    try {
      const closedDocs = await closeAllTabs()
      if (!closedDocs) {
        rootLog.warn('阅读标签关闭确认未通过（用户取消或渲染层无响应），退出已中止')
        quitPreparationStarted = false
        return
      }
      setQuitting(true)
      cancelAllCompiles()
      cancelEngineInstall()
      stopSyncScheduler?.()
      stopSyncScheduler = null
      stopReadingTimer?.()
      stopReadingTimer = null
      destroyAll()
      const deps = getDeps()
      deps?.agent.dispose()
      deps?.translatorServer.dispose()
      const watcher = attachmentWatcher
      attachmentWatcher = null
      const results = await Promise.allSettled([
        watcher?.close(),
        deps?.connector.dispose(),
        stopModelDownloads(),
        stopAnnotatedPdfExports(),
      ])
      for (const result of results) {
        if (result.status === 'rejected')
          rootLog.error(`应用后台服务关闭失败: ${String((result.reason as Error)?.message ?? result.reason)}`)
      }
      quitCanProceed = true
      allowMainWindowCloseForQuit()
      app.quit()
    }
    catch (error) {
      quitPreparationStarted = false
      rootLog.error(`应用退出准备失败: ${String((error as Error)?.message ?? error)}`)
    }
  })()
})

app.once('will-quit', () => {
  appTray?.destroy()
  appTray = null
  const current = backend
  backend = null
  current?.close()
})
