import type { BrowserWindow } from 'electron'
// 预览子视图：主窗内悬浮 WebContentsView，承载 http(s) 链接的原地预览。
import { app, shell, WebContentsView } from 'electron'
import log from 'electron-log/main'
import { attachPreviewContextMenu } from '../app/contextMenu'
import { getMainWindow } from './mainWindow'

let previewView: WebContentsView | null = null
let previewLoadRequest = 0

/**
 * @description 打开或复用预览子视图，仅接受 http/https 链接。
 * @returns 网页完成加载的 Promise；失败时以导航错误拒绝。
 */
export async function openPreview(url: string, x: number, y: number, w: number, h: number): Promise<void> {
  if (!/^https?:\/\//i.test(url))
    throw new Error('仅支持 http/https 链接')
  const mainWin: BrowserWindow | null = getMainWindow()
  if (!mainWin)
    throw new Error('main window not found')
  const bounds = {
    x,
    y,
    width: Math.max(1, w),
    height: Math.max(1, h),
  }
  let view: WebContentsView
  if (previewView && mainWin.contentView.children.includes(previewView)) {
    view = previewView
    view.setBorderRadius(0)
  }
  else {
    view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true },
    })
    previewView = view
    // 外部网页无 preload（自定义菜单装不上），挂原生菜单（destroyed 自清理）
    attachPreviewContextMenu(view)
    view.setBackgroundColor('#faf9f7')
    view.setBorderRadius(0)
    view.webContents.setWindowOpenHandler(({ url: u }) => {
      if (/^https?:\/\//i.test(u))
        void shell.openExternal(u)
      return { action: 'deny' }
    })
    view.setVisible(false)
    mainWin.contentView.addChildView(view)
  }

  view.setVisible(false)
  view.setBounds(bounds)
  const request = ++previewLoadRequest
  if (!app.isPackaged)
    log.info('[search-preview] 主进程开始导航', { request, url, bounds })
  try {
    await view.webContents.loadURL(url)
    if (request === previewLoadRequest && previewView === view) {
      view.setVisible(true)
      if (!app.isPackaged)
        log.info('[search-preview] 主进程导航完成', { request })
    }
  }
  catch (error) {
    if (
      request === previewLoadRequest
      && previewView === view
      && !view.webContents.isDestroyed()
    ) {
      view.setVisible(false)
    }
    if (!app.isPackaged)
      console.error('[search-preview] 主进程导航失败', { request, url, error })
    throw error
  }
}

/**
 * @description 更新预览子视图位置与尺寸。
 */
export function resizePreview(x: number, y: number, w: number, h: number): void {
  previewView?.setBounds({
    x,
    y,
    width: Math.max(1, w),
    height: Math.max(1, h),
  })
}

/**
 * @description 关闭并移除预览子视图：销毁 webContents 并清引用——只摘除会让复用判定
 * 失效（children.includes 恒 false），旧视图进程既不销毁也不可复用，反复预览即累积进程。
 */
export function closePreview(): void {
  previewLoadRequest += 1
  const mainWin = getMainWindow()
  if (previewView && mainWin && mainWin.contentView.children.includes(previewView)) {
    mainWin.contentView.removeChildView(previewView)
  }
  if (previewView && !previewView.webContents.isDestroyed()) {
    previewView.webContents.close()
  }
  previewView = null
}
