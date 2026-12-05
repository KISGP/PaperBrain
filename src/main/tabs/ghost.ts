// 拖拽浮层的置顶透明叠加层：页签 pill 绘制在独立窗口内，可浮出阅读器窗口之外而不被裁剪；
// 单击穿透、不抢焦点、不进任务栏，仅拖拽期间显示（懒创建单例复用）。
import type { ReaderTabIcon } from '@shared/readerTabs'
import { join } from 'node:path'
import { BrowserWindow, screen } from 'electron'
import { markTransparentWindow } from '../windows/theme'
import { loadEntry } from './shell'

/**
 * @description 浮层元数据：标题（分屏组两条）、与标题逐条对齐的页签图标、pill 宽度、光标相对 pill 左上角的抓取偏移（DIP）。
 */
export interface GhostMeta { titles: string[], icons: ReaderTabIcon[], w: number, gx: number, gy: number }

/** 叠加层单例（首次拖动时懒创建） */
let ghostWin: BrowserWindow | null = null
/** 当前绑定的显示器 id（跨屏拖动时切换） */
let displayId: number | null = null
/** 叠加层窗口原点（screen 坐标，换算 pill 窗口内坐标用） */
let origin = { x: 0, y: 0 }
/** 当前是否已显示 */
let shown = false
/** 最近一次预览卡缩略图：叠加层页面晚于事件就绪时在 did-finish-load 补发（预览是一次性事件，胶囊是连续流可自愈） */
let previewImg: string | null = null

/**
 * @description 创建/复用叠加层窗口：透明无边框、置顶、穿透、不可交互。
 */
function ensureGhost(): BrowserWindow | null {
  if (ghostWin && !ghostWin.isDestroyed())
    return ghostWin
  const win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  markTransparentWindow(win)
  void loadEntry(win, 'ghost.html')
  void win.webContents.once('did-finish-load', () => {
    if (shown && previewImg && !win.isDestroyed()) {
      win.webContents.send('event', {
        event: 'ghost-preview',
        payload: { img: previewImg },
      })
    }
  })
  ghostWin = win
  return win
}

/**
 * @description 绑定光标所在显示器：叠加层铺满该屏并记录原点（跨屏时切一次）。
 */
function bindDisplay(win: BrowserWindow, sx: number, sy: number): void {
  const d = screen.getDisplayNearestPoint({
    x: Math.round(sx),
    y: Math.round(sy),
  })
  if (displayId === d.id)
    return
  displayId = d.id
  origin = { x: d.bounds.x, y: d.bounds.y }
  win.setBounds(d.bounds)
}

/**
 * @description 显示/移动浮层（screen 坐标）：跨屏先切换绑定显示器，再换算成窗口内坐标推给浮层页。
 * @param meta 浮层元数据（标题/宽度/抓取偏移）。
 * @param sx 光标 screen x（DIP）。
 * @param sy 光标 screen y（DIP）。
 */
export function moveGhost(meta: GhostMeta, sx: number, sy: number): void {
  const win = ensureGhost()
  if (!win)
    return
  bindDisplay(win, sx, sy)
  if (!shown) {
    shown = true
    // hide/show 循环后 Electron 可能丢掉点击穿透，显示前重申
    win.setIgnoreMouseEvents(true)
    // 主题底色同步会给透明窗刷上不透明色，显示前重设透明底
    win.setBackgroundColor('#00000000')
    win.showInactive()
  }
  win.webContents.send('event', {
    event: 'ghost-pill',
    payload: {
      titles: meta.titles,
      icons: meta.icons,
      w: meta.w,
      x: Math.round(sx - origin.x - meta.gx),
      y: Math.round(sy - origin.y - meta.gy),
    },
  })
}

/**
 * @description 预览卡缩略图（拖出预览态）：img 为 dataURL，null = 隐藏预览卡。
 * @param img 页面截图 dataURL 或 null。
 */
export function setGhostPreview(img: string | null): void {
  previewImg = img
  if (!ghostWin || ghostWin.isDestroyed() || !shown)
    return
  ghostWin.webContents.send('event', {
    event: 'ghost-preview',
    payload: { img },
  })
}

/**
 * @description 隐藏浮层（拖拽结束/拆窗接管/应用退出时调用；幂等）。
 */
export function hideGhost(): void {
  if (!shown)
    return
  shown = false
  previewImg = null
  if (ghostWin && !ghostWin.isDestroyed()) {
    ghostWin.webContents.send('event', { event: 'ghost-pill', payload: null })
    ghostWin.hide()
  }
}

/**
 * @description 销毁叠加层（应用退出时调用）。
 */
export function destroyGhost(): void {
  shown = false
  displayId = null
  if (ghostWin && !ghostWin.isDestroyed()) {
    try {
      ghostWin.destroy()
    }
    catch {
      /* ignore */
    }
  }
  ghostWin = null
}
