import type { MouseInputEvent, WebContents } from 'electron'
import type { GhostMeta } from './ghost'
import type { ReaderTab } from './registry'
import { join } from 'node:path'
// 拖出/拖入手势状态机：越出标签条进入预览态（浮层+缩略图跟手、预热承载壳，松手才成窗）、
// 拖入 ghost 预览、跨 view 的 before-mouse-event 鼠标感知；
// 分屏组条目整体拖拽（isGroup）复用同一手势链路但永不构成拖出；
// 单页签窗的页签是壳层原生窗口拖动区，不进入本手势链路。
import { BrowserWindow } from 'electron'
import { resolveIcon } from '../windows/appIcon'
import { themeBackgroundColor } from '../windows/theme'
import { hideGhost, moveGhost, setGhostPreview } from './ghost'
import { closeShellTabs } from './index'
import {
  activeTab,
  orderAdd,
  orderRemove,
  pushTabs,
  quitState,

  sendToShell,
  shells,
  splitState,
  TABBAR_H,
  tabIconOf,
  tabs,
} from './registry'
import { attachView, focusTab, layoutShell, loadEntry, pushSplit, retireShell } from './shell'
import { attachMergeWatch } from './windowMerge'

/* ---------- 拖出 / 拖入 ---------- */

/**
 * @description 光标是否落在某窗壳的标签条区域（screen 坐标）。
 */
function shellAtPoint(sx: number, sy: number, excludeShellId?: number): BrowserWindow | null {
  for (const [id, win] of shells) {
    if (id === excludeShellId || !win.isVisible())
      continue
    const b = win.getBounds()
    if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + TABBAR_H)
      return win
  }
  return null
}

/**
 * @description 拖出 / 拖入（Firefox 语义）：光标**越过标签条边界外扩的缓冲带**进入预览态。
 *  （浮层+缩略图跟手、后台预热承载壳，不创建不跟手任何窗口）；拖回条内回到重排态；
 *  松手 = 条内落位 / 并入目标壳标签条 / 在松手位置成窗。
 */
interface DragState {
  tabId: string
  fromShellId: number
  /** 分屏组条目整体拖拽：不构成拖出，仅维持鼠标感知与结束转发 */
  isGroup: boolean
  /** 拖拽浮层元数据（叠加上层窗口绘制，可浮出阅读器窗口） */
  ghost: GhostMeta
  fromBounds: { x: number, y: number, width: number, height: number }
  /** 光标已越出标签条缓冲带（预览态：松手才成窗） */
  detached: boolean
  /** 预览态预热的承载壳（松手成窗时直接复用；未用上则销毁） */
  carrier: BrowserWindow | null
  /** 当前悬停（显示拖入预览）的目标壳 */
  hoverShellId: number | null
  /** 上次推给浮层的坐标（壳层 pointermove 与 before-mouse-event 双源喂点，去重防抖动） */
  sentX: number
  sentY: number
}
let drag: DragState | null = null

/**
 * @description 拆窗缓冲带（px）：光标须越过标签条边界外扩该距离才进入预览态，条内拖动不误触。
 */
const TEAR_MARGIN = 24

/* ---------- 手势看门狗 ---------- */

/**
 * @description 输入流静默超时（ms）：拖动中事件彻底断流（指针捕获被静默吞掉）时按最后位置结算。
 */
const WATCHDOG_MS = 6000
let watchdog: ReturnType<typeof setInterval> | null = null
let lastActivity = 0

/**
 * @description 武装看门狗（每次拖动开始调用；周期检查输入流是否静默超时）。
 */
function armWatchdog(): void {
  lastActivity = Date.now()
  if (watchdog)
    return
  watchdog = setInterval(() => {
    if (!drag) {
      if (watchdog)
        clearInterval(watchdog)
      watchdog = null
      return
    }
    if (Date.now() - lastActivity < WATCHDOG_MS)
      return
    const sx = Number.isFinite(drag.sentX)
      ? drag.sentX
      : 0
    const sy = Number.isFinite(drag.sentY)
      ? drag.sentY
      : 0
    dragEnd(sx, sy)
  }, 1000)
}

/**
 * @description 解除看门狗。
 */
function disarmWatchdog(): void {
  if (watchdog)
    clearInterval(watchdog)
  watchdog = null
}

/* ---------- 拖动期鼠标感知（跨 view 区域） ---------- */

/**
 * @description 拖动期鼠标事件监听器（屏幕坐标驱动）。
 */
type DragMouseListener = (event: { preventDefault: () => void }, mouse: MouseInputEvent) => void
const dragMouseTrackers: Array<{ wc: WebContents, fn: DragMouseListener }> = []

/**
 * @description 给各 reader webContents 挂 before-mouse-event 继续驱动拖动。pointer capture 跨不过 WebContentsView——拖动中鼠标进入 PDF view（另一个 webContents）时壳渲染层的 pointermove 被切断，向下拖永远到不了「越界」判定，故用屏幕坐标驱动同一套 dragMove/dragEnd。
 */
function attachDragMouseTracking(): void {
  detachDragMouseTracking()
  for (const t of tabs.values()) {
    const wc = t.view.webContents
    const fn: DragMouseListener = (event, m) => {
      if (!drag)
        return
      // 拖动期间页面不接收鼠标事件（避免误选/滚动）
      event.preventDefault()
      let sx = m.globalX
      let sy = m.globalY
      if (sx == null || sy == null) {
        const win = shells.get(t.shellId)
        if (!win)
          return
        const cb = win.getContentBounds()
        sx = cb.x + m.x
        sy = cb.y + TABBAR_H + m.y
      }
      if (m.type === 'mouseMove')
        dragMove(sx, sy)
      else if (m.type === 'mouseUp' && m.button === 'left')
        dragEnd(sx, sy)
    }
    wc.on('before-mouse-event', fn)
    dragMouseTrackers.push({ wc, fn })
  }
}

/**
 * @description 解除拖出/拖入手势的鼠标感知（移除 before-mouse-event 监听并清空跟踪表）。
 */
function detachDragMouseTracking(): void {
  for (const { wc, fn } of dragMouseTrackers) {
    try {
      wc.removeListener('before-mouse-event', fn)
    }
    catch {
      /* ignore */
    }
  }
  dragMouseTrackers.length = 0
}

/**
 * @description 归一化壳层传来的浮层元数据（跨进程入口按不可信输入收敛）；页签图标由主进程推导，不在此收敛。
 * @param raw 原始载荷。
 * @param fallback 缺省标题（页签标题）。
 * @returns 收敛后的浮层元数据（图标字段除外）。
 */
function normGhost(raw: unknown, fallback: string): Omit<GhostMeta, 'icons'> {
  const g = (raw ?? {}) as Record<string, unknown>
  const w = Number(g.w)
  const gx = Number(g.gx)
  const gy = Number(g.gy)
  const titles = Array.isArray(g.titles)
    ? g.titles.slice(0, 2).map(x => String(x ?? ''))
    : []
  return {
    titles: titles.length
      ? titles
      : [fallback],
    w: Number.isFinite(w)
      ? Math.min(400, Math.max(56, w))
      : 180,
    gx: Number.isFinite(gx)
      ? Math.min(800, Math.max(0, gx))
      : 0,
    gy: Number.isFinite(gy)
      ? Math.min(200, Math.max(0, gy))
      : 16,
  }
}

/**
 * @description 拖动开始：仅记录状态（不建壳不动 view——窗内拖动不是拖出）。
 * @param tabId 开始拖动的标签标识。
 * @param isGroup 分屏组条目整体拖拽标记：true 时不构成拖出，仅维持手势。
 * @param rawGhost 浮层元数据（壳层提供标题/宽度/抓取偏移，此处归一化）。
 */
export function dragStart(tabId: string, isGroup = false, rawGhost?: unknown): void {
  const t = tabs.get(tabId)
  if (!t)
    return
  const fromShell = shells.get(t.shellId)
  if (!fromShell)
    return
  // 上一个手势未正常收尾（壳重载/事件断流在 watchdog 兜底前又开新手势）：先清场，
  // 防旧 carrier 窗与 hover 预览被覆盖引用后成孤儿
  if (drag)
    resetDrag()
  const fromBounds = fromShell.getBounds()
  // 图标与标题逐条对齐：分屏组取左右两枚，右槽标签缺失时按单条处理
  const split = isGroup
    ? splitState.get(t.shellId)
    : undefined
  const other = split
    ? tabs.get(split.leftId === t.id
        ? split.rightId
        : split.leftId)
    : undefined
  const icons = [
    tabIconOf(t),
  ]
  if (other)
    icons.push(tabIconOf(other))
  drag = {
    tabId,
    fromShellId: t.shellId,
    isGroup,
    ghost: {
      ...normGhost(rawGhost, t.title),
      icons,
    },
    fromBounds,
    detached: false,
    carrier: null,
    hoverShellId: null,
    sentX: Number.NaN,
    sentY: Number.NaN,
  }
  attachDragMouseTracking()
  armWatchdog()
}

/**
 * @description 该窗壳是否为当前拖拽手势预热的承载壳：拖拽预览期间 openTab 不得把它当
 * 待命空壳接管（getOrCreateShell 用），否则无关标签会被卷进拖出成的新窗。
 */
export function isDragCarrier(shellId: number): boolean {
  return !!drag && !!drag.carrier && drag.carrier.webContents.id === shellId
}

/**
 * @description 创建承载壳窗口（隐藏）：监听/加载/空列表就绪，view 迁移由调用方在落定时执行。
 * @param fb 原窗 bounds（新窗尺寸与其一致）。
 * @returns 新建的壳窗。
 */
function createCarrierWindow(fb: { x: number, y: number, width: number, height: number }): BrowserWindow {
  const win = new BrowserWindow({
    width: fb.width,
    height: fb.height,
    frame: false,
    show: false,
    backgroundColor: themeBackgroundColor(),
    icon: resolveIcon() || undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  const shellId = win.webContents.id
  shells.set(shellId, win)
  attachMergeWatch(win, { attachView, retireShell })
  const relayout = () => {
    // 壳内按当前布局（分屏双槽/单视图）重排
    layoutShell(win, shellId)
  }
  win.on('resize', relayout)
  win.on('maximize', relayout)
  win.on('close', (e) => {
    if (!quitState.quitting) {
      e.preventDefault()
      void closeShellTabs(shellId)
    }
  })
  void loadEntry(win, 'tabs.html')
  void win.webContents.once('did-finish-load', () => pushTabs(shellId))
  return win
}

/**
 * @description 预热承载壳（预览态第一次触发；已有则跳过）：只建隐藏窗，不迁移 view。
 */
function warmCarrier(d: DragState): void {
  if (d.carrier && !d.carrier.isDestroyed())
    return
  d.carrier = createCarrierWindow(d.fromBounds)
}

/**
 * @description 截取被拖页签的一帧作为预览卡缩略图（resize 到 360 宽，失败则仅胶囊预览）。
 *  capturePage 可能以空帧结算（合成器未出帧/绘制节流），短延重试至多 3 次；
 *  后台 view 已脱离合成树、空帧是结构性结果（electron #44590/#31992），重试无法救回。
 * @param d 手势状态。
 */
function captureThumb(d: DragState): void {
  const t = tabs.get(d.tabId)
  if (!t || t.view.webContents.isDestroyed())
    return
  const attempt = (left: number): void => {
    try {
      if (t.view.webContents.isDestroyed())
        return
      void t.view.webContents
        .capturePage()
        .then((img) => {
          if (drag !== d || !d.detached)
            return
          if (img.isEmpty()) {
            if (left > 0) {
              setTimeout(() => {
                if (drag !== d || !d.detached)
                  return
                attempt(left - 1)
              }, 120)
            }
            return
          }
          setGhostPreview(img.resize({ width: 360 }).toDataURL())
        })
        .catch(() => {
          /* 截图失败：仅胶囊预览 */
        })
    }
    catch {

    }
  }
  attempt(3)
}

/**
 * @description 从源壳卸下 view：分屏槽退出（另一槽铺满）/ 活动标签补位 / 从 contentView 移除。
 * @param t 被拖走的标签。
 * @param shellId 源壳 id。
 */
function detachViewFromSource(t: ReaderTab, shellId: number): void {
  const win = shells.get(shellId)
  if (!win)
    return
  const split = splitState.get(shellId)
  if (split && (split.leftId === t.id || split.rightId === t.id)) {
    // 槽空即退：另一槽铺满原窗，分屏解除
    const keepId = split.leftId === t.id
      ? split.rightId
      : split.leftId
    if (win.contentView.children.includes(t.view))
      win.contentView.removeChildView(t.view)
    splitState.delete(shellId)
    const keep = tabs.get(keepId) ?? null
    if (keep && win.contentView.children.includes(keep.view))
      win.contentView.removeChildView(keep.view)
    if (keep)
      win.contentView.addChildView(keep.view)
    activeTab.set(shellId, keepId)
    if (keep) {
      const [w, h] = win.getContentSize()
      keep.view.setBounds({
        x: 0,
        y: TABBAR_H,
        width: w,
        height: Math.max(1, h - TABBAR_H),
      })
      win.setTitle(`${keep.title} - PaperBrain`)
    }
    pushSplit(shellId)
    return
  }
  if (win.contentView.children.includes(t.view))
    win.contentView.removeChildView(t.view)
  if (activeTab.get(shellId) === t.id) {
    activeTab.set(shellId, '')
    const rest = [
      ...tabs.values(),
    ].filter(x => x.shellId === shellId && x.id !== t.id)
    if (rest.length)
      attachView(shellId, rest[rest.length - 1])
  }
}

/**
 * @description 松手成窗：预热壳（或现建）定位到松手处，view 迁入并显示。
 * @param d 手势快照。
 * @param t 被拖标签。
 * @param sx 松手 screen x（DIP）。
 * @param sy 松手 screen y（DIP）。
 */
function dropToNewWindow(d: DragState, t: ReaderTab, sx: number, sy: number): void {
  const fromShell = shells.get(d.fromShellId)
  if (!fromShell)
    return
  const win = d.carrier && !d.carrier.isDestroyed()
    ? d.carrier
    : createCarrierWindow(d.fromBounds)
  const shellId = win.webContents.id
  detachViewFromSource(t, d.fromShellId)
  t.shellId = shellId
  orderRemove(d.fromShellId, t.id)
  orderAdd(shellId, t.id)
  // 光标固定落在新窗页签条内：120 = 默认页签宽 240 之半，16 在 44px 标签条高度内
  win.setBounds({
    x: Math.round(sx - 120),
    y: Math.round(sy - 16),
    width: d.fromBounds.width,
    height: d.fromBounds.height,
  })
  attachView(shellId, t)
  win.show()
  win.focus()
  pushTabs(shellId)
  pushTabs(d.fromShellId)
  retireShell(d.fromShellId)
}

/**
 * @description 将标签栏条目迁入新窗口；分屏组作为两标签整体搬迁。
 * @param shellId 源壳 id。
 * @param tabIds 条目包含的标签 id。
 * @param sx 右键位置的 screen x（DIP）。
 * @param sy 右键位置的 screen y（DIP）。
 */
export function moveTabsToNewWindow(shellId: number, tabIds: string[], sx: number, sy: number): void {
  const fromShell = shells.get(shellId)
  if (!fromShell || fromShell.isDestroyed() || !Number.isFinite(sx) || !Number.isFinite(sy))
    return
  const uniqueIds = [
    ...new Set(tabIds),
  ]
  const targets = uniqueIds.map(id => tabs.get(id))
  if (uniqueIds.length === 0 || targets.some(tab => !tab || tab.shellId !== shellId))
    return
  const movingTabs = targets.filter((tab): tab is ReaderTab => tab !== undefined)
  const split = splitState.get(shellId)
  const movingSplit
    = uniqueIds.length === 2 && split != null
      && uniqueIds.includes(split.leftId) && uniqueIds.includes(split.rightId)
  if (uniqueIds.length > 1 && !movingSplit)
    return
  if (split && !movingSplit && uniqueIds.some(id => id === split.leftId || id === split.rightId))
    return
  if (drag)
    resetDrag()

  const fromBounds = fromShell.getBounds()
  const win = createCarrierWindow(fromBounds)
  const targetShellId = win.webContents.id
  const movingIds = new Set(uniqueIds)
  for (const tab of movingTabs) {
    if (fromShell.contentView.children.includes(tab.view))
      fromShell.contentView.removeChildView(tab.view)
  }
  if (movingSplit && split) {
    splitState.delete(shellId)
    activeTab.delete(shellId)
    pushSplit(shellId)
  }
  else if (movingIds.has(activeTab.get(shellId) ?? '')) {
    activeTab.set(shellId, '')
  }
  for (const tab of movingTabs) {
    orderRemove(shellId, tab.id)
    tab.shellId = targetShellId
    orderAdd(targetShellId, tab.id)
  }

  if (movingSplit && split) {
    splitState.set(targetShellId, { ...split })
    const focusedId = split.focusedSlot === 'left'
      ? split.leftId
      : split.rightId
    activeTab.set(targetShellId, focusedId)
    for (const id of [split.leftId, split.rightId]) {
      const tab = tabs.get(id)
      if (tab && !win.contentView.children.includes(tab.view))
        win.contentView.addChildView(tab.view)
    }
    layoutShell(win, targetShellId)
    const focused = tabs.get(focusedId)
    if (focused)
      win.setTitle(`${focused.title} - PaperBrain`)
    pushSplit(targetShellId)
  }
  else {
    activeTab.set(targetShellId, '')
    attachView(targetShellId, movingTabs[0])
  }

  const remaining = [
    ...tabs.values(),
  ].filter(tab => tab.shellId === shellId)
  if (remaining.length > 0 && !activeTab.get(shellId)) {
    attachView(shellId, remaining[remaining.length - 1])
  }
  win.setBounds({
    x: Math.round(sx - 120),
    y: Math.round(sy - 16),
    width: fromBounds.width,
    height: fromBounds.height,
  })
  win.show()
  win.focus()
  if (movingSplit && split) {
    const focusedId = split.focusedSlot === 'left'
      ? split.leftId
      : split.rightId
    tabs.get(focusedId)?.view.webContents.focus()
  }
  pushTabs(targetShellId)
  if (remaining.length > 0)
    pushTabs(shellId)
  else retireShell(shellId)
}

/**
 * @description 拖动跟随：浮层逐帧跟手（叠加上层窗口绘制，不受阅读器窗口裁切）；
 *  光标越过标签条边界外扩 TEAR_MARGIN 的缓冲带 → 进入预览态（预热承载壳 + 截缩略图，
 *  此时不创建任何跟手窗口）；拖回条内 → 回到重排态；预览态下每次移动更新拖入预览
 *  （悬停目标壳显示 ghost 页签）。组条目整体拖拽不构成拖出，此处直接返回。
 */
export function dragMove(sx: number, sy: number): void {
  if (!drag)
    return
  lastActivity = Date.now()
  if (drag.sentX !== sx || drag.sentY !== sy) {
    drag.sentX = sx
    drag.sentY = sy
    moveGhost(drag.ghost, sx, sy)
  }
  if (drag.isGroup)
    return
  const b = drag.fromBounds
  const inside
    = sx >= b.x - TEAR_MARGIN && sx <= b.x + b.width + TEAR_MARGIN
      && sy >= b.y - TEAR_MARGIN && sy <= b.y + TABBAR_H + TEAR_MARGIN
  if (!drag.detached) {
    if (inside)
      return // 标签条缓冲带内：重排态
    drag.detached = true
    warmCarrier(drag)
    captureThumb(drag)
  }
  else if (inside) {
    // 拖回条内：回到重排态，预览卡退场
    drag.detached = false
    setGhostPreview(null)
    if (drag.hoverShellId != null) {
      sendToShell(drag.hoverShellId, 'tab-attach-preview', { active: false })
      drag.hoverShellId = null
    }
    return
  }
  // 拖入预览：悬停目标壳变化时通知 ghost 页签显示/清除
  const hoverWin = shellAtPoint(sx, sy)
  const hoverId = hoverWin ? hoverWin.webContents.id : null
  if (hoverId !== drag.hoverShellId) {
    if (drag.hoverShellId != null) {
      sendToShell(drag.hoverShellId, 'tab-attach-preview', { active: false })
    }
    if (hoverId != null) {
      const t = tabs.get(drag.tabId)
      sendToShell(hoverId, 'tab-attach-preview', {
        active: true,
        title: t?.title ?? '',
        icon: t
          ? tabIconOf(t)
          : undefined,
      })
    }
    drag.hoverShellId = hoverId
  }
}

/**
 * @description 拖动结束（松手分派）：
 *  - 条内手势 → 仅聚焦弹回（预热壳回收）；
 *  - 预览态：落在原壳标签条 → 回原位；落在其他壳标签条 → view 并入该壳；
 *    其余位置 → 在松手处成窗（复用预热壳）。落定后统一处置空壳（销毁）。
 */
export function dragEnd(sx: number, sy: number): void {
  if (!drag)
    return
  disarmWatchdog()
  const d = drag
  drag = null
  detachDragMouseTracking()
  hideGhost()
  // 通知源壳结束本地手势（光标越过 PDF 区域时壳收不到 pointerup，ghost 会残留）
  sendToShell(d.fromShellId, 'tab-drag-finish', { tabId: d.tabId, detached: d.detached })
  if (d.hoverShellId != null) {
    sendToShell(d.hoverShellId, 'tab-attach-preview', { active: false })
    d.hoverShellId = null
  }
  const t = tabs.get(d.tabId)
  const disposeCarrier = (): void => {
    if (d.carrier && !d.carrier.isDestroyed())
      retireShell(d.carrier.webContents.id)
    d.carrier = null
  }
  if (d.isGroup || !t) {
    disposeCarrier()
    return
  }
  if (!d.detached) {
    // 条内手势结束：弹回聚焦
    disposeCarrier()
    focusTab(d.tabId)
    return
  }
  const target = shellAtPoint(sx, sy)
  if (target && target.webContents.id === d.fromShellId) {
    // 放回原壳标签条：view 未离开过，仅聚焦
    disposeCarrier()
    focusTab(d.tabId)
    return
  }
  if (target) {
    // 并入目标壳
    detachViewFromSource(t, d.fromShellId)
    t.shellId = target.webContents.id
    orderRemove(d.fromShellId, t.id)
    orderAdd(t.shellId, t.id)
    attachView(t.shellId, t)
    target.show()
    target.focus()
    pushTabs(t.shellId)
    pushTabs(d.fromShellId)
    retireShell(d.fromShellId)
    disposeCarrier()
    return
  }
  dropToNewWindow(d, t, sx, sy)
}

/**
 * @description 清空拖拽状态并解除鼠标感知（应用退出/销毁前调用）。
 */
export function resetDrag(): void {
  const carrier = drag?.carrier ?? null
  drag = null
  disarmWatchdog()
  detachDragMouseTracking()
  hideGhost()
  if (carrier && !carrier.isDestroyed())
    retireShell(carrier.webContents.id)
}
