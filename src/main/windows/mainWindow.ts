import { join } from 'node:path'
import { resolveIcon } from '@main/windows/appIcon'
import { themeBackgroundColor } from '@main/windows/theme'
import { bindMaximizedBroadcast } from '@main/windows/windowState'
import { app, BrowserWindow, shell } from 'electron'

let mainWin: BrowserWindow | null = null
let mainWindowReady = false
let showMainWindowWhenReady = true
let allowMainWindowClose = false
let minimizeToTrayOnClose = false

const isDev = !app.isPackaged

/**
 * @description dev server 源（含端口）：dev 下应用自身以 http 加载，其页面导航不属于外链。
 */
const devOrigin
  = isDev && process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).origin
    : null

/**
 * @description 判定 URL 是否为 dev server 地址（will-navigate 同源放行判定用）。
 */
function isDevServerUrl(url: string): boolean {
  if (!devOrigin)
    return false
  try {
    return new URL(url).origin === devOrigin
  }
  catch {
    return false
  }
}

/**
 * @description 创建主窗并持有实例。
 * @param mode 启动模式：welcome 时加载引导页（存储未就绪或后端启动失败），默认加载主界面。
 * @returns 已创建的主窗实例。
 */
export function createMainWindow(mode: 'app' | 'welcome' = 'app'): BrowserWindow {
  const win = createWindow()
  mainWin = win
  mainWindowReady = false
  showMainWindowWhenReady = true
  win.once('ready-to-show', () => {
    if (mainWin !== win)
      return
    mainWindowReady = true
    if (showMainWindowWhenReady) {
      win.show()
      win.focus()
    }
  })
  win.on('close', (event) => {
    if (allowMainWindowClose)
      return
    event.preventDefault()
    if (minimizeToTrayOnClose) {
      showMainWindowWhenReady = false
      win.hide()
    }
    else {
      app.quit()
    }
  })
  win.once('closed', () => {
    if (mainWin === win) {
      mainWin = null
      mainWindowReady = false
    }
  })
  void loadPage(win, mode)
  return win
}

/**
 * @description 显示主窗；实例尚未创建时按当前启动状态创建。
 * @param mode 新建主窗时使用的启动模式。
 * @returns 已显示或正在加载的主窗。
 */
export function showMainWindow(mode: 'app' | 'welcome' = 'app'): BrowserWindow {
  const win = mainWin && !mainWin.isDestroyed()
    ? mainWin
    : createMainWindow(mode)
  showMainWindowWhenReady = true
  if (mainWindowReady) {
    if (win.isMinimized())
      win.restore()
    else
      win.show()
    win.focus()
  }
  return win
}

/**
 * @description 允许应用退出流程关闭主窗，而不是将其隐藏到托盘。
 */
export function allowMainWindowCloseForQuit(): void {
  allowMainWindowClose = true
}

/**
 * @description 设置主窗关闭时是否隐藏到系统托盘。
 * @param enabled 启用时隐藏主窗；关闭时发起应用退出。
 */
export function setMainWindowMinimizeToTrayOnClose(enabled: boolean): void {
  minimizeToTrayOnClose = enabled
}

/**
 * @description 创建共用外链守卫与窗口行为的无边框窗口。
 * @returns 已创建的窗口实例。
 */
function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: 'PaperBrain',
    width: 1400,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    center: true,
    frame: false,
    backgroundColor: themeBackgroundColor(),
    show: false,
    icon: resolveIcon() || undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  // 外链一律走系统浏览器，不允许原地导航；dev 下应用自身页面（整页重载/页内跳转）
  // 与 dev server 同源，放行给渲染层处理
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!isDevServerUrl(url) && /^https?:\/\//i.test(url))
      void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (isDevServerUrl(url))
      return
    if (/^https?:\/\//i.test(url)) {
      e.preventDefault()
      void shell.openExternal(url)
    }
  })
  bindMaximizedBroadcast(win)
  return win
}

/**
 * @description 在窗口中加载渲染入口；welcome 模式带 boot 查询参数，渲染层据此进引导页。
 * @param win 目标主窗。
 * @param mode 启动模式。
 */
function loadPage(win: BrowserWindow, mode: 'app' | 'welcome'): Promise<void> {
  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL.endsWith('/')
      ? process.env.ELECTRON_RENDERER_URL
      : `${process.env.ELECTRON_RENDERER_URL}/`
    const url = new URL('index.html', base)
    if (mode === 'welcome')
      url.searchParams.set('boot', 'welcome')
    return win.loadURL(url.href)
  }
  return win.loadFile(
    join(__dirname, '../renderer/index.html'),
    mode === 'welcome'
      ? {
          query: { boot: 'welcome' },
        }
      : undefined,
  )
}

/**
 * @description 主窗实例访问器（预览子视图等需要宿主窗口的模块用）。
 */
export function getMainWindow(): BrowserWindow | null {
  return mainWin
}
