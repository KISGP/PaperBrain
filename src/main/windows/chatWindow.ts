/**
 * @description agent 独立聊天窗：停靠面板的弹出承载（frameless 自绘窗控，关闭语义 = 收回停靠面板）。
 * 会话在主进程按文档绑定，流式更新同步到对应阅读标签和独立聊天窗；
 * 消息流快照在弹出/收回时于两个渲染层间迁移，活跃承载方出快照。
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { activeTab, loadEntry, tabs as tabRegistry } from '@main/tabs'
import { resolveIcon } from '@main/windows/appIcon'
import { themeBackgroundColor } from '@main/windows/theme'
import { bindMaximizedBroadcast } from '@main/windows/windowState'
import { type ChatPart } from '@shared/chatSnapshot'
import { paperDocKey } from '@shared/docKey'
import { BrowserWindow, type WebContents } from 'electron'
import log from 'electron-log/main'

const chatLog = log.scope('agent-window')
// 无进度时恢复事件投递，避免失联的渲染窗永久阻塞收回。
const DOCK_IDLE_MS = 30_000

interface DockTransfer {
  id: string
  openPanel: boolean
  sent: boolean
  events: Array<{ event: string, payload: unknown }>
  timer: ReturnType<typeof setTimeout>
}

const transfers = new Map<string, DockTransfer>()
const closingWindows = new WeakSet<BrowserWindow>()

/**
 * @description docKey → 聊天窗（同一文档同时至多一个独立聊天窗）。
 */
const windows = new Map<string, BrowserWindow>()

/**
 * @description docKey → 待接管快照（undock 时写入，弹出窗经 IPC 拉取；窗关闭/收回完成即清理）。
 */
const pendingSnapshots = new Map<string, string[]>()

/**
 * @description 「添加到聊天」在窗未就绪时的待投递队列（渲染层挂载后经 ready 事件触发 flush）。
 */
const pendingAttach = new Map<string, unknown[]>()
/** 已确认监听器挂载完成的聊天窗 docKey。 */
const attachReady = new Set<string>()

/**
 * @description 取该文档的待接管快照（弹出聊天窗挂载时拉取；拉取式规避「订阅晚于事件到达」的时序竞态）。
 */
export function peekSnapshot(docKey: string, index: number): ChatPart | null {
  const parts = pendingSnapshots.get(docKey)
  if (!parts || !Number.isSafeInteger(index) || index < 0 || index >= parts.length)
    return null
  // 允许挂载期间并发读取，接管后释放主进程副本。
  if (index === parts.length - 1) {
    setTimeout(() => {
      if (pendingSnapshots.get(docKey) === parts)
        pendingSnapshots.delete(docKey)
    }, 5000).unref()
  }
  return {
    id: docKey,
    index,
    data: parts[index],
    last: index === parts.length - 1,
  }
}

/**
 * @description 向承载该文档的阅读标签定向发事件（广播通道 "event" 与 preload 解析格式一致）。
 */
function sendToReader(docKey: string, event: string, payload: unknown): boolean {
  let delivered = false
  for (const t of tabRegistry.values()) {
    if (t.kind !== 'paper' || paperDocKey(t.paperId, t.fileName) !== docKey)
      continue
    if (!t.view.webContents.isDestroyed()) {
      try {
        t.view.webContents.send('event', { event, payload })
        delivered = true
      }
      catch (error) {
        chatLog.warn('阅读页事件发送失败', error)
      }
    }
  }
  return delivered
}

/**
 * @description 向独立窗投递事件，渲染进程失效时允许调用方回退。
 */
function sendToChat(win: BrowserWindow, event: string, payload: unknown): boolean {
  if (win.isDestroyed() || win.webContents.isDestroyed())
    return false
  try {
    win.webContents.send('event', { event, payload })
    return true
  }
  catch (error) {
    chatLog.warn('独立窗事件发送失败', error)
    return false
  }
}

/**
 * @description 结束交接后按原顺序恢复交付，快照须先于后续事件到达阅读页。
 */
function releaseTransfer(docKey: string, toReader: boolean): void {
  const transfer = transfers.get(docKey)
  if (!transfer)
    return
  clearTimeout(transfer.timer)
  transfers.delete(docKey)
  for (const { event, payload } of transfer.events) {
    if (toReader)
      sendToReader(docKey, event, payload)
    else if (event === 'chat-attach-deliver')
      deliverAttach(docKey, (payload as { op: unknown }).op)
    else
      deliverAgentEvent(docKey, event, payload)
  }
}

/**
 * @description 交接期间独立窗仍可用时恢复投递并允许用户重试。
 * @param docKey 文档绑定键。
 * @param id 本次交接标识。
 */
export function failDock(docKey: string, id: string): void {
  const transfer = transfers.get(docKey)
  if (!transfer || transfer.id !== id)
    return
  releaseTransfer(docKey, false)
  const win = windows.get(docKey)
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    try {
      win.webContents.send('event', {
        event: 'agent-chat-dock-failed',
        payload: { docKey, id },
      })
    }
    catch (error) {
      chatLog.warn('收回失败通知发送失败', error)
    }
  }
}

/**
 * @description 校验快照来自当前独立窗，并在每片到达时延长交接有效期。
 * @param docKey 文档绑定键。
 * @param id 本次交接标识。
 * @param sender 发起快照上传的窗口。
 * @returns 请求仍有效时为 true。
 */
export function acceptDockPart(docKey: string, id: string, sender: WebContents): boolean {
  const transfer = transfers.get(docKey)
  const win = windows.get(docKey)
  if (!transfer || transfer.id !== id || !win || win.isDestroyed() || closingWindows.has(win) || win.webContents !== sender)
    return false
  transfer.timer.refresh()
  return true
}

/**
 * @description 独立窗就绪后发起请求，保证此前发送的事件先于快照导出。
 */
function sendDockRequest(docKey: string): void {
  const transfer = transfers.get(docKey)
  const win = windows.get(docKey)
  if (!transfer || transfer.sent || !attachReady.has(docKey) || !win || win.isDestroyed())
    return
  try {
    win.webContents.send('event', {
      event: 'agent-chat-dock-request',
      payload: { docKey, id: transfer.id },
    })
    transfer.sent = true
  }
  catch (error) {
    chatLog.warn('收回请求发送失败', error)
    failDock(docKey, transfer.id)
  }
}

/**
 * @description 该文档的聊天当前是否弹在独立窗。
 */
export function isUndocked(docKey: string): boolean {
  const win = windows.get(docKey)
  return !!win && !win.isDestroyed()
}

/**
 * @description 流式更新同步到同一文档的所有视图，权限请求仅交给当前聊天承载窗。
 * @param docKey 会话绑定键。
 * @param event 事件名称。
 * @param payload 事件载荷。
 * @returns 至少向一个承载窗发送事件时为 true。
 */
export function deliverAgentEvent(docKey: string, event: string, payload: unknown): boolean {
  const transfer = transfers.get(docKey)
  if (transfer) {
    transfer.events.push({ event, payload })
    return true
  }
  const win = windows.get(docKey)
  if (event === 'agent-update') {
    const delivered = sendToReader(docKey, event, payload)
    return (win && sendToChat(win, event, payload)) || delivered
  }
  if (win && sendToChat(win, event, payload)) {
    if (event === 'agent-permission-resolved')
      sendToReader(docKey, event, payload)
    return true
  }
  const matchingTabs = [
    ...tabRegistry.values(),
  ].filter(t => t.kind === 'paper' && paperDocKey(t.paperId, t.fileName) === docKey)
  const tab = matchingTabs.find(item => activeTab.get(item.shellId) === item.id) ?? matchingTabs[0]
  if (!tab || tab.view.webContents.isDestroyed())
    return false
  tab.view.webContents.send('event', { event, payload })
  return true
}

/**
 * @description 弹出聊天窗（已有则聚焦），窗口就绪后推送迁移快照。
 * @param docKey 文档键 `paperId::fileName`。
 * @param title 标题栏文案（附件文件名去扩展名）。
 * @param snapshot 停靠面板导出的会话快照（conv + 全文锚点页文本）。
 */
export function undock(docKey: string, title: string, snapshot: string[]): void {
  const existing = windows.get(docKey)
  if (existing && !existing.isDestroyed()) {
    if (!existing.isVisible())
      existing.show()
    existing.focus()
    return
  }
  const win = new BrowserWindow({
    title: `Agent · ${title}`,
    width: 420,
    height: 640,
    minWidth: 320,
    minHeight: 400,
    frame: false,
    show: false,
    backgroundColor: themeBackgroundColor(),
    icon: resolveIcon() || undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  windows.set(docKey, win)
  pendingSnapshots.set(docKey, snapshot)
  attachReady.delete(docKey)
  pendingAttach.delete(docKey)
  bindMaximizedBroadcast(win)
  win.on('close', (event) => {
    if (closingWindows.has(win))
      return
    // 标题栏关闭直接触发 Electron close，必须先取回渲染窗持有的会话。
    event.preventDefault()
    requestDock(docKey, false)
  })
  win.once('closed', () => {
    if (windows.get(docKey) !== win)
      return
    windows.delete(docKey)
    pendingSnapshots.delete(docKey)
    attachReady.delete(docKey)
    pendingAttach.delete(docKey)
    if (!closingWindows.has(win)) {
      sendToReader(docKey, 'agent-chat-closed', { docKey, interrupted: true })
      releaseTransfer(docKey, true)
    }
    else {
      clearTimeout(transfers.get(docKey)?.timer)
      transfers.delete(docKey)
    }
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    chatLog.warn('独立聊天窗渲染进程退出', details.reason)
    if (!win.isDestroyed())
      win.destroy()
  })
  win.once('ready-to-show', () => {
    win.show()
  })
  void loadEntry(win, 'agent.html', { doc: docKey })
}

/**
 * @description 请求收回聊天窗，交接期间暂存事件以保证快照和流式更新的顺序。
 * @param docKey 文档绑定键。
 * @param openPanel 收回后是否展开侧栏。
 * @returns 独立窗存在时为 true。
 */
export function requestDock(docKey: string, openPanel = true): boolean {
  const win = windows.get(docKey)
  if (!win || win.isDestroyed()) {
    sendToReader(docKey, 'agent-chat-closed', { docKey })
    return false
  }
  const existing = transfers.get(docKey)
  if (existing) {
    existing.openPanel = openPanel
    return true
  }
  const id = randomUUID()
  const timer = setTimeout(() => {
    chatLog.warn('收回聊天窗超时', docKey)
    failDock(docKey, id)
  }, DOCK_IDLE_MS)
  timer.unref()
  transfers.set(docKey, {
    id,
    openPanel,
    sent: false,
    events: [],
    timer,
  })
  sendDockRequest(docKey)
  return true
}

/**
 * @description 「添加到聊天」op 路由：该文档的聊天窗存在（undocked）则转发给它并返回 true，
 *   否则返回 false（生产端就地应用到停靠面板 store）。
 */
export function deliverAttach(docKey: string, op: unknown): boolean {
  const transfer = transfers.get(docKey)
  if (transfer) {
    transfer.events.push({
      event: 'chat-attach-deliver',
      payload: { docKey, op },
    })
    return true
  }
  const win = windows.get(docKey)
  if (!win || win.isDestroyed())
    return false
  if (!attachReady.has(docKey)) {
    const queue = pendingAttach.get(docKey) ?? []
    queue.push(op)
    pendingAttach.set(docKey, queue)
    return true
  }
  try {
    win.webContents.send('event', {
      event: 'chat-attach-deliver',
      payload: { docKey, op },
    })
  }
  catch {
    // 发送失败（导航中/崩溃）：转待投递，等 ready 事件重放
    attachReady.delete(docKey)
    const queue = pendingAttach.get(docKey) ?? []
    queue.push(op)
    pendingAttach.set(docKey, queue)
  }
  return true
}

/**
 * @description 聊天窗渲染层确认已挂载 attach 监听器：标记就绪并补发未就绪期间暂存的 op。
 * @param docKey 会话绑定键。
 */
export function markAttachReady(docKey: string): void {
  const win = windows.get(docKey)
  if (!win || win.isDestroyed())
    return
  attachReady.add(docKey)
  const queue = pendingAttach.get(docKey)
  pendingAttach.delete(docKey)
  for (const op of queue ?? []) {
    try {
      win.webContents.send('event', {
        event: 'chat-attach-deliver',
        payload: { docKey, op },
      })
    }
    catch {
      // 仍不可达：保留在队列，等待下一次 ready
      const rest = pendingAttach.get(docKey) ?? []
      rest.push(op)
      pendingAttach.set(docKey, rest)
    }
  }
  sendDockRequest(docKey)
}

/**
 * @description 收回完成：把聊天窗导出的快照转发给承载该文档的阅读标签，然后关闭聊天窗。
 * @remarks 标签已全部关闭（转发无目标）时只关窗；该路径的会话弃置由标签关闭钩子负责。
 */
export function completeDock(docKey: string, snapshot: string[], id: string): void {
  const transfer = transfers.get(docKey)
  if (!transfer || transfer.id !== id)
    throw new Error('收回请求已失效')
  if (!snapshot.length) {
    failDock(docKey, id)
    throw new Error('聊天快照为空')
  }
  pendingSnapshots.delete(docKey)
  for (const [index, data] of snapshot.entries()) {
    const part: ChatPart = {
      id,
      data,
      index,
      last: index === snapshot.length - 1,
    }
    if (!sendToReader(docKey, 'agent-chat-return', { docKey, part, openPanel: transfer.openPanel })) {
      failDock(docKey, id)
      throw new Error('聊天快照无法发送到阅读页')
    }
  }
  releaseTransfer(docKey, true)
  const win = windows.get(docKey)
  if (win && !win.isDestroyed()) {
    closingWindows.add(win)
    win.close()
  }
}

/**
 * @description 标签关闭跟随：该文档的阅读标签全部关闭时关掉聊天窗（不回传快照；会话弃置由标签关闭钩子负责）。
 */
export function closeForDoc(docKey: string): void {
  const win = windows.get(docKey)
  if (win && !win.isDestroyed()) {
    closingWindows.add(win)
    win.close()
  }
}

/**
 * @description 关闭全部独立聊天窗（存储迁移前与阅读标签一并收拢）。
 */
export function closeAll(): void {
  for (const win of windows.values()) {
    if (!win.isDestroyed()) {
      closingWindows.add(win)
      win.close()
    }
  }
}
