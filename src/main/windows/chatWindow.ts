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
import { BrowserWindow } from 'electron'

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
      t.view.webContents.send('event', { event, payload })
      delivered = true
    }
  }
  return delivered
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
  const win = windows.get(docKey)
  if (event === 'agent-update') {
    const delivered = sendToReader(docKey, event, payload)
    if (!win || win.isDestroyed())
      return delivered
    win.webContents.send('event', { event, payload })
    return true
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send('event', { event, payload })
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
  win.once('close', () => {
    if (windows.get(docKey) === win)
      windows.delete(docKey)
    if (pendingSnapshots.has(docKey))
      pendingSnapshots.delete(docKey)
    attachReady.delete(docKey)
    pendingAttach.delete(docKey)
  })
  win.once('ready-to-show', () => {
    win.show()
  })
  void loadEntry(win, 'agent.html', { doc: docKey })
}

/**
 * @description 请求收回：向该文档的聊天窗发收回请求，由聊天窗出快照走 return 流程；窗口不存在则忽略。
 */
export function requestDock(docKey: string): void {
  const win = windows.get(docKey)
  if (!win || win.isDestroyed())
    return
  win.webContents.send('event', {
    event: 'agent-chat-dock-request',
    payload: { docKey },
  })
}

/**
 * @description 「添加到聊天」op 路由：该文档的聊天窗存在（undocked）则转发给它并返回 true，
 *   否则返回 false（生产端就地应用到停靠面板 store）。
 */
export function deliverAttach(docKey: string, op: unknown): boolean {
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
}

/**
 * @description 收回完成：把聊天窗导出的快照转发给承载该文档的阅读标签，然后关闭聊天窗。
 * @remarks 标签已全部关闭（转发无目标）时只关窗；该路径的会话弃置由标签关闭钩子负责。
 */
export function completeDock(docKey: string, snapshot: string[]): void {
  pendingSnapshots.delete(docKey)
  const id = randomUUID()
  snapshot.forEach((data, index) => {
    const part: ChatPart = {
      id,
      data,
      index,
      last: index === snapshot.length - 1,
    }
    sendToReader(docKey, 'agent-chat-return', { docKey, part })
  })
  const win = windows.get(docKey)
  if (win && !win.isDestroyed())
    win.close()
}

/**
 * @description 标签关闭跟随：该文档的阅读标签全部关闭时关掉聊天窗（不回传快照；会话弃置由标签关闭钩子负责）。
 */
export function closeForDoc(docKey: string): void {
  const win = windows.get(docKey)
  if (win && !win.isDestroyed())
    win.close()
}

/**
 * @description 关闭全部独立聊天窗（存储迁移前与阅读标签一并收拢）。
 */
export function closeAll(): void {
  for (const [key, win] of [...windows]) {
    if (!win.isDestroyed())
      win.close()
    windows.delete(key)
  }
}
