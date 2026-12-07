/**
 * @description 单页签壳窗的原生拖动合并：窗口拖动期间按光标几何位置在目标壳标签条上显示并入预览，
 * 松手把该窗唯一页签并入目标窗（原生窗口拖动不经壳手势链路，will-move/move/moved 是唯一观测面）。
 */

import type { ReaderTab } from '@main/tabs/registry'
import type { BrowserWindow } from 'electron'
import {
  orderAdd,
  orderRemove,
  pushTabs,

  sendToShell,
  shells,
  TABBAR_H,
  tabs,
} from '@main/tabs/registry'
import { screen } from 'electron'

/**
 * @description 合并动作所需的壳层能力（由窗壳创建点注入，避免与 shell 模块循环依赖）。
 */
interface MergeHelpers {
  attachView: (shellId: number, tab: ReaderTab) => void
  retireShell: (shellId: number) => void
}

/**
 * @description 光标是否落在某壳窗的标签条带内（screen 坐标；排除自身壳）。
 */
function shellAtBarPoint(sx: number, sy: number, excludeShellId: number): BrowserWindow | null {
  for (const [id, win] of shells) {
    if (id === excludeShellId || win.isDestroyed() || !win.isVisible())
      continue
    const b = win.getBounds()
    if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + TABBAR_H)
      return win
  }
  return null
}

/**
 * @description 该壳窗的唯一页签（多页签窗不参与合并，返回 null）。
 */
function singleTabOf(shellId: number): ReaderTab | null {
  let found: ReaderTab | null = null
  for (const t of tabs.values()) {
    if (t.shellId !== shellId)
      continue
    if (found)
      return null
    found = t
  }
  return found
}

/**
 * @description 给壳窗挂拖动合并监听：用户拖动该窗期间，光标落在其他壳标签条带内 → 目标壳显示
 *  并入预览；松手把该窗唯一页签并入目标壳并销毁本窗。will-move 只在用户拖动时触发
 *  （setBounds 等程序性移动不触发），move 提供拖动中的连续位置更新，moved 结算。
 * @param win 壳窗。
 * @param helpers 壳层合并能力（attachView/retireShell）。
 */
export function attachMergeWatch(win: BrowserWindow, helpers: MergeHelpers): void {
  const shellId = win.webContents.id
  /** 用户拖动中（will-move 置位，moved 结算） */
  let dragging = false
  /** 当前悬停的并入目标壳 */
  let hoverId: number | null = null

  /** 切换并入预览目标（目标壳标签条尾部展示虚线页签） */
  const setHover = (nextId: number | null): void => {
    if (nextId === hoverId)
      return
    if (hoverId != null)
      sendToShell(hoverId, 'tab-attach-preview', { active: false })
    if (nextId != null) {
      const t = singleTabOf(shellId)
      if (t)
        sendToShell(nextId, 'tab-attach-preview', { active: true, title: t.title })
    }
    hoverId = nextId
  }

  /** 按当前光标位置重算并入目标（仅单页签窗参与） */
  const updateHover = (): void => {
    if (!singleTabOf(shellId)) {
      setHover(null)
      return
    }
    const p = screen.getCursorScreenPoint()
    const target = shellAtBarPoint(p.x, p.y, shellId)
    setHover(target ? target.webContents.id : null)
  }

  win.on('will-move', () => {
    dragging = true
  })
  win.on('move', () => {
    if (dragging)
      updateHover()
  })
  win.on('moved', () => {
    if (!dragging)
      return
    dragging = false
    updateHover() // 以松手时的几何位置结算
    const targetId = hoverId
    setHover(null)
    const t = singleTabOf(shellId)
    if (targetId == null || !t)
      return
    // 延后到事件派发之外做窗口迁移与销毁；延迟间隙复核标签仍存活（唯一标签可能恰好被关闭）
    setImmediate(() => {
      if (!tabs.has(t.id) || t.view.webContents.isDestroyed())
        return
      const targetWin = shells.get(targetId)
      const fromWin = shells.get(shellId)
      if (!targetWin || !fromWin)
        return
      if (fromWin.contentView.children.includes(t.view))
        fromWin.contentView.removeChildView(t.view)
      t.shellId = targetId
      orderRemove(shellId, t.id)
      orderAdd(targetId, t.id)
      helpers.attachView(targetId, t)
      targetWin.show()
      targetWin.focus()
      helpers.retireShell(shellId)
      pushTabs(targetId)
    })
  })
}
