/**
 * @description 窗壳生命周期与 view 几何：创建/复用/销毁空壳、view 挂载卸下、单视图铺满与分屏双槽布局。
 */

import { join } from 'node:path'
import { isDragCarrier } from '@main/tabs/drag'
import { activeTab, DEFAULT_SPLIT_RATIO, DIVIDER_W, pushTabs, quitState, type ReaderTab, sendToShell, shellOrder, shells, type SplitSlot, splitState, TABBAR_H, tabs } from '@main/tabs/registry'
import { closeShellTabs } from '@main/tabs/service'
import { readShellWindowState, saveShellWindowState } from '@main/tabs/shellWindowState'
import { attachMergeWatch } from '@main/tabs/windowMerge'
import { resolveIcon } from '@main/windows/appIcon'
import { themeBackgroundColor } from '@main/windows/theme'
import { bindMaximizedBroadcast } from '@main/windows/windowState'
import { app, BrowserWindow, screen } from 'electron'
import log from 'electron-log/main'

const isDev = !app.isPackaged
let paperReadHook: ((paperId: string) => void) | null = null

/**
 * @description 注册论文阅读标签激活钩子，避免标签域依赖文库数据库。
 * @param hook 论文阅读标签激活时调用的记录函数。
 */
export function setPaperReadHook(hook: (paperId: string) => void): void {
  paperReadHook = hook
}

/**
 * @description 记录当前活动论文阅读标签的激活时间。
 * @param shellId 阅读窗壳标识。
 */
function reportActivePaperRead(shellId: number): void {
  const tabId = activeTab.get(shellId)
  const tab = tabId != null
    ? tabs.get(tabId)
    : undefined
  if (tab?.kind !== 'paper' || tab.latexWorkspace !== undefined)
    return
  try {
    paperReadHook?.(tab.paperId)
  }
  catch (error) {
    log.warn('记录论文最后阅读时间失败', error)
  }
}

/**
 * @description 壳/文档页加载地址：dev 走 vite dev server（热更新），生产加载构建产物。
 */
export function loadEntry(
  target: { loadURL: (u: string) => Promise<void>, loadFile: (p: string, o?: { query: Record<string, string> }) => Promise<void> },
  page: 'tabs.html' | 'reader.html' | 'agent.html' | 'ghost.html',
  query?: Record<string, string>,
): Promise<void> {
  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(`${process.env.ELECTRON_RENDERER_URL}/${page}`)
    if (query) {
      for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
    }
    return target.loadURL(u.toString())
  }
  return target.loadFile(join(__dirname, '../renderer/', page), query
    ? {
        query: JSON.parse(JSON.stringify(query)) as Record<string, string>,
      }
    : undefined)
}

/**
 * @description 槽位 view 的 bounds（分屏布局：左右两份，中间留分隔缝；ratio = 左槽份额）。
 */
function slotBounds(win: BrowserWindow, slot: SplitSlot, ratio: number): { x: number, y: number, width: number, height: number } {
  const [w, h] = win.getContentSize()
  const usable = Math.max(0, w - DIVIDER_W)
  const leftW = Math.round(usable * Math.min(0.9, Math.max(0.1, ratio)))
  const y = TABBAR_H
  const height = Math.max(1, h - TABBAR_H)
  if (slot === 'left') {
    return {
      x: 0,
      y,
      width: Math.max(1, leftW),
      height,
    }
  }
  return {
    x: Math.min(w - 1, leftW + DIVIDER_W),
    y,
    width: Math.max(1, w - leftW - DIVIDER_W),
    height,
  }
}

/**
 * @description 壳内容区布局：分屏 = 左右两 view 按比例 + 中缝；未分屏 = 活动 view 铺满。
 * @param win 壳窗。
 * @param shellId 壳 id（win.webContents.id）。
 */
export function layoutShell(win: BrowserWindow, shellId: number): void {
  const split = splitState.get(shellId)
  if (!split) {
    const curId = activeTab.get(shellId)
    const cur = curId
      ? tabs.get(curId)
      : null
    if (!cur)
      return
    const [w, h] = win.getContentSize()
    cur.view.setBounds({
      x: 0,
      y: TABBAR_H,
      width: w,
      height: Math.max(1, h - TABBAR_H),
    })
    return
  }
  const left = tabs.get(split.leftId)
  const right = tabs.get(split.rightId)
  if (left)
    left.view.setBounds(slotBounds(win, 'left', split.ratio))
  if (right)
    right.view.setBounds(slotBounds(win, 'right', split.ratio))
}

/**
 * @description 把 view 挂到焦点槽（未分屏 = 唯一显示位；分屏 = 替换焦点槽当前 view，另一槽保持不动）。
 */
export function attachView(shellId: number, tab: ReaderTab): void {
  const win = shells.get(shellId)
  if (!win)
    return
  const split = splitState.get(shellId)
  if (!split) {
    const curId = activeTab.get(shellId)
    if (curId === tab.id) {
      const [w, h] = win.getContentSize()
      tab.view.setBounds({
        x: 0,
        y: TABBAR_H,
        width: w,
        height: Math.max(1, h - TABBAR_H),
      })
      tab.view.webContents.focus()
      return
    }
    const cur = curId
      ? tabs.get(curId)
      : null
    if (cur)
      win.contentView.removeChildView(cur.view)
    win.contentView.addChildView(tab.view)
    const [w2, h2] = win.getContentSize()
    tab.view.setBounds({
      x: 0,
      y: TABBAR_H,
      width: w2,
      height: Math.max(1, h2 - TABBAR_H),
    })
    activeTab.set(shellId, tab.id)
    reportActivePaperRead(shellId)
    const title = `${tab.title} - PaperBrain`
    if (win.getTitle() !== title)
      win.setTitle(title)
    tab.view.webContents.focus()
    return
  }
  const slot = split.focusedSlot
  const slotId = slot === 'left'
    ? split.leftId
    : split.rightId
  if (slotId === tab.id) {
    // 已是焦点槽内容：仅确保 bounds 正确并聚焦，绝不重复挂载同一 view
    tab.view.setBounds(slotBounds(win, slot, split.ratio))
    tab.view.webContents.focus()
    return
  }
  const cur = tabs.get(slotId) ?? null
  if (cur)
    win.contentView.removeChildView(cur.view)
  if (slot === 'left')
    split.leftId = tab.id
  else split.rightId = tab.id
  win.contentView.addChildView(tab.view)
  tab.view.setBounds(slotBounds(win, slot, split.ratio))
  activeTab.set(shellId, tab.id)
  reportActivePaperRead(shellId)
  const title = `${tab.title} - PaperBrain`
  if (win.getTitle() !== title)
    win.setTitle(title)
  tab.view.webContents.focus()
  pushTabs(shellId)
}

/**
 * @description 壳变空后的处置：一律销毁（空壳不留后台；下次开标签按需新建）。
 * @param shellId 阅读窗标识。
 * @param rememberWindow 关闭最后一个标签时保存窗口尺寸和最大化状态。
 */
export function retireShell(shellId: number, rememberWindow = false): void {
  const win = shells.get(shellId)
  if (!win)
    return
  const hasTabs = [
    ...tabs.values(),
  ].some(t => t.shellId === shellId)
  if (hasTabs)
    return
  activeTab.delete(shellId)
  shellOrder.delete(shellId)
  splitState.delete(shellId)
  shells.delete(shellId)
  if (rememberWindow && !win.isDestroyed())
    saveShellWindowState(win)
  try {
    win.destroy()
  }
  catch {
    /* ignore */
  }
}

/**
 * @description 新标签的目标窗壳：焦点窗壳优先 → 任一可见窗壳 → 待命空壳 → 新建；
 * 拖拽手势预热的隐藏承载壳不算待命空壳（防无关标签被卷进拖出成的新窗）。
 */
export function getOrCreateShell(): BrowserWindow {
  const focused = BrowserWindow.getAllWindows().find(
    w => w.isFocused() && shells.has(w.webContents.id),
  )
  if (focused)
    return focused
  const visible = [
    ...shells.entries(),
  ].find(([id, w]) => {
    const hasTabs = [
      ...tabs.values(),
    ].some(t => t.shellId === id)
    return w.isVisible() && hasTabs
  })
  if (visible)
    return visible[1]
  for (const [id, win] of shells) {
    const hasTabs = [
      ...tabs.values(),
    ].some(t => t.shellId === id)
    if (!hasTabs && !win.isVisible() && !isDragCarrier(id))
      return win
  }
  return createShell()
}

/**
 * @description 创建全新窗壳。
 */
function createShell(): BrowserWindow {
  const saved = readShellWindowState()
  const minWidth = 520
  const minHeight = 640
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const win = new BrowserWindow({
    title: 'PaperBrain · 阅读',
    width: Math.max(minWidth, Math.min(saved?.width ?? 900, workArea.width)),
    height: Math.max(minHeight, Math.min(saved?.height ?? 1000, workArea.height)),
    minWidth,
    minHeight,
    frame: false,
    show: false,
    backgroundColor: themeBackgroundColor(),
    icon: resolveIcon() || undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  shells.set(win.webContents.id, win)
  activeTab.set(win.webContents.id, '')
  // 原生窗口拖动合并：单页签壳拖到其他壳标签条上松手即并入
  attachMergeWatch(win, { attachView, retireShell })
  bindMaximizedBroadcast(win)
  // 尺寸变化 → 分屏双槽 / 单视图按当前布局重排
  const relayout = () => layoutShell(win, win.webContents.id)
  win.on('resize', relayout)
  win.on('maximize', relayout)
  win.on('unmaximize', relayout)
  if (saved?.maximized)
    win.once('show', () => win.maximize())
  // 关闭：关掉本壳全部标签（浏览器语义；壳随空销毁。退出流程由 app before-quit 放行直关）
  win.on('close', (e) => {
    if (!quitState.quitting) {
      e.preventDefault()
      void closeShellTabs(win.webContents.id)
    }
  })
  void loadEntry(win, 'tabs.html').catch((error: unknown) => {
    if (!win.isDestroyed())
      log.warn('加载阅读窗标签栏失败', error)
  })
  void win.webContents.once('did-finish-load', () => pushTabs(win.webContents.id))
  return win
}

/**
 * @description 切换焦点槽（不搬动 view）：槽内标签点击只改焦点，activeTab 与窗标题随焦点槽走。
 * @param shellId 壳 id。
 * @param slot 目标槽位。
 */
export function setFocusedSlot(shellId: number, slot: SplitSlot): void {
  const split = splitState.get(shellId)
  if (!split || split.focusedSlot === slot)
    return
  split.focusedSlot = slot
  const cur = tabs.get(slot === 'left'
    ? split.leftId
    : split.rightId)
  activeTab.set(shellId, cur?.id ?? '')
  if (cur?.id !== undefined)
    reportActivePaperRead(shellId)
  const win = shells.get(shellId)
  if (cur && win && !win.isDestroyed())
    win.setTitle(`${cur.title} - PaperBrain`)
  pushTabs(shellId)
}

/**
 * @description 切换标签（壳页签点击）：分屏时槽内页签只切焦点槽（view 与槽绑定，绝不搬动）；后台标签进焦点槽替换；未分屏瞬时替换唯一视图。
 */
export function focusTab(tabId: string): void {
  const t = tabs.get(tabId)
  if (!t)
    return
  const shellId = t.shellId
  const split = splitState.get(shellId)
  if (split) {
    const slot = split.leftId === tabId
      ? 'left'
      : split.rightId === tabId
        ? 'right'
        : null
    if (slot) {
      const previous = activeTab.get(shellId)
      setFocusedSlot(shellId, slot)
      if (activeTab.get(shellId) === previous)
        reportActivePaperRead(shellId)
      return
    }
  }
  if (activeTab.get(shellId) === tabId && !split) {
    reportActivePaperRead(shellId)
    pushTabs(shellId)
    return
  }
  attachView(shellId, t)
  pushTabs(shellId)
}

/**
 * @description 分屏状态推送给壳渲染层（分隔条渲染与拖拽比例基准）。
 */
export function pushSplit(shellId: number): void {
  const split = splitState.get(shellId)
  sendToShell(shellId, 'split-changed', {
    active: split != null,
    ratio: split ? split.ratio : DEFAULT_SPLIT_RATIO,
    focusedSlot: split ? split.focusedSlot : 'left',
  })
}
