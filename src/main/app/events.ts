/**
 * @description 事件通道：主进程 → 渲染层广播，与阅读窗壳手势命令（emit 通道复用）的就地拦截。
 */

import { type Deps } from '@main/app/backend'
import { recordItemAccess } from '@main/app/workflows/recordItemAccess'
import { listAttachments } from '@main/domains/attachments'
import { allReaderWebContents, attachmentMenuItems, buildAttachmentMenuTree, dragEnd, dragMove, dragStart, enterSplit, exitSplit, focusedPaperTab, focusTab, followAttachmentMove, getTabContextMenuState, markDocCloseReady, markLatexWorkspaceReady, moveTabsToNewWindow, readerPageReady, reloadTab, reorderTabs, requestCloseTab, requestCloseTabs, resolveEditorCloseRequest, sendToShell, setDocClosedHook, setFocusedSlot, setPaperReadHook, setSplitRatio, shells, splitPicker, splitTabs, swapSplit, syncTabOverlay, tabBarReady, tabOverlays, tabs } from '@main/tabs'
import { closeForDoc, markAttachReady } from '@main/windows/chatWindow'
import { getMainWindow } from '@main/windows/mainWindow'
import { syncWindowBackgrounds } from '@main/windows/theme'
import { type ThemeSweepFrame } from '@shared/events'
import { TABS_CHANGED_EVENT } from '@shared/readerTabs'
import { ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, ZOTERO_CONNECTOR_READY_EVENT } from '@shared/zotero'
import { BrowserWindow, clipboard, ipcMain, Menu, type WebContentsView } from 'electron'
import log from 'electron-log/main'

const pickerLog = log.scope('tab-attachments-picker')

/**
 * @description 在同一次布局快照中分发整窗坐标，预留首帧采集时间，晚就绪的视图按时间戳追帧。
 */
function broadcastThemeChange(payload: Record<string, unknown>): void {
  const startAt = Date.now() + 80
  const frames = new Map<number, ThemeSweepFrame>()
  const message = (frame?: ThemeSweepFrame) => ({
    event: 'theme-changed',
    payload: { setting: payload.setting, animated: payload.animated === true, frame },
  })
  const sendView = (view: WebContentsView, shellId: number) => {
    if (view.webContents.isDestroyed())
      return
    const frame = frames.get(shellId)
    view.webContents.send('event', message(frame && {
      ...frame,
      bounds: view.getBounds(),
    }))
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed())
      continue
    const id = win.webContents.id
    if (payload.animated === true && shells.has(id)) {
      const [width, height] = win.getContentSize()
      frames.set(id, {
        startAt,
        width,
        height,
        bounds: { x: 0, y: 0, width, height },
      })
    }
    win.webContents.send('event', message(frames.get(id)))
    const overlay = tabOverlays.get(id)
    if (overlay)
      sendView(overlay, id)
  }
  for (const tab of tabs.values())
    sendView(tab.view, tab.shellId)
}

type FileChangeHook = (paperId: string, fileNames?: string[]) => void
let fileChangeHook: FileChangeHook | null = null

/**
 * @description 接入附件内容变更通知。数据库变更由主库事务直接登记。
 */
export function setFileChangeHook(fn: FileChangeHook | null): void {
  fileChangeHook = fn
}

/**
 * @description 广播主进程业务事件，附件磁盘变化另行通知检索服务。
 */
export function broadcastBackendEvent(event: string, payload: unknown): void {
  if (event === 'attachments-changed') {
    const change = payload as { paperId?: string, fileNames?: string[], moves?: Array<{ from: string, to: string, id: string }> } | null
    if (change?.paperId && change.moves) {
      followAttachmentMove(change.paperId, change.moves)
    }
    if (change?.paperId)
      fileChangeHook?.(change.paperId, change.fileNames)
  }
  broadcast('event', { event, payload })
}

/**
 * @description 向全部窗口广播；阅读标签是 WebContentsView（不在 BrowserWindow 列表），单独遍历。
 */
export function broadcast(channel: string, payload: unknown, only?: BrowserWindow): void {
  const targets = only
    ? [only]
    : BrowserWindow.getAllWindows()
  for (const w of targets) {
    if (w.isDestroyed())
      continue
    w.webContents.send(channel, payload)
    const overlay = tabOverlays.get(w.webContents.id)
    if (overlay && !overlay.webContents.isDestroyed())
      overlay.webContents.send(channel, payload)
  }
  if (!only) {
    for (const wc of allReaderWebContents()) {
      wc.send(channel, payload)
    }
  }
}

/**
 * @description 安装 emit 事件通道：阅读窗壳手势命令（壳 → 主进程）就地拦截，其余事件转播全部窗口与阅读标签。
 * @param getDeps 后端依赖访问器（tab 关闭钩子需要 agent 会话弃置）。
 */
export function installEventChannel(getDeps: () => Deps | null): void {
  // 文档级关闭钩子注册进 tabs 域：closeTab（壳内关/关窗清壳/组关闭）统一触发，事件层不重复做
  setDocClosedHook((docKey) => {
    closeForDoc(docKey)
    getDeps()?.agent.handleDocClosed(docKey)
  })
  setPaperReadHook((paperId) => {
    const deps = getDeps()
    if (!deps)
      return
    recordItemAccess(deps, paperId)
  })
  ipcMain.on('emit', (_e, event: string, payload: unknown) => {
    const pl = (payload ?? {}) as Record<string, unknown>
    switch (event) {
      case TABS_CHANGED_EVENT:
        return
      case ZOTERO_CONNECTOR_READY_EVENT: {
        const win = getMainWindow()
        if (!win || win.isDestroyed() || win.webContents.id !== _e.sender.id)
          return
        const failure = getDeps()?.connector.getBindFailure()
        if (failure)
          broadcast('event', { event: ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, payload: failure }, win)
        return
      }
      case 'shell-ready': {
        // 壳 React 挂载完成（监听已就绪）→ 补推该壳的标签列表
        tabBarReady(_e.sender.id)
        return
      }
      case 'tab-focus':
        focusTab(String(pl.tabId))
        return
      case 'tab-close':
        void requestCloseTab(String(pl.tabId))
        return
      case 'latex-close-response':
        resolveEditorCloseRequest(
          String(pl.requestId ?? ''),
          _e.sender.id,
          pl.action === 'save' || pl.action === 'discard',
        )
        return
      case 'doc-close-response':
        resolveEditorCloseRequest(String(pl.requestId ?? ''), _e.sender.id, pl.saved === true)
        return
      case 'doc-close-ready':
        markDocCloseReady(_e.sender.id)
        return
      case 'latex-workspace-ready':
        markLatexWorkspaceReady(_e.sender.id)
        return
      case 'reader-page-ready':
        readerPageReady(_e.sender.id)
        return
      case 'chat-attach-ready':
        markAttachReady(String(pl.docKey ?? ''))
        return
      case 'tab-reorder': {
        // 壳内拖动重排松手提交：{ order: [tabId...] }
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        if (shellId != null)
          reorderTabs(shellId, (pl.order as string[]) ?? [])
        return
      }
      case 'tab-split-enter': {
        // 分屏：当前活动标签占左槽，指定标签进右槽 { rightTabId }
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        if (shellId != null)
          enterSplit(shellId, String(pl.rightTabId ?? ''))
        return
      }
      case 'tab-split-exit':
        // 退出分屏：焦点槽铺满
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            exitSplit(shellId)
        }
        return
      case 'tab-split-swap':
        // 交换左右两槽内容
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            swapSplit(shellId)
        }
        return
      case 'tab-split-focus':
        // 组页签上点标题半切换焦点槽 { slot: "left" | "right" }
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          const slot = String(pl.slot ?? '') as 'left' | 'right'
          if (shellId != null && (slot === 'left' || slot === 'right'))
            setFocusedSlot(shellId, slot)
        }
        return
      case 'tab-split-ratio':
        // 分隔条拖拽改比例 { ratio }
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            setSplitRatio(shellId, Number(pl.ratio))
        }
        return
      case 'tab-split-close': {
        // 关闭整个分屏组；任一工作区取消时保留该标签。
        void requestCloseTabs([
          String(pl.leftId ?? ''),
          String(pl.rightId ?? ''),
        ])
        return
      }
      case 'tab-split-picker': {
        // 分屏选择器：原生菜单（壳渲染层在 WebContentsView 之下，HTML 弹层伸进内容区必被遮挡）
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        const win = shellId != null
          ? shells.get(shellId)
          : undefined
        if (win == null)
          return
        const { split, candidates } = splitPicker(shellId!)
        const items: Electron.MenuItemConstructorOptions[] = []
        if (split) {
          items.push(
            {
              label: '退出分屏',
              click: () => exitSplit(shellId!),
            },
            { type: 'separator' },
          )
        }
        if (candidates.length === 0) {
          items.push({
            label: split ? '没有可替换的标签' : '再开一个标签即可分屏',
            enabled: false,
          })
        }
        else {
          items.push(
            {
              label: split ? '替换右槽' : '选择右槽标签',
              enabled: false,
            },
            ...candidates.map(c => ({
              label: c.title,
              click: () => enterSplit(shellId!, c.id),
            })),
          )
        }
        Menu.buildFromTemplate(items).popup({ window: win })
        return
      }
      case 'tab-attachments-picker': {
        // 附件选择器：原生菜单（壳渲染层在 WebContentsView 之下，HTML 弹层伸进内容区必被遮挡）。
        // 条目点击回发 tab-attachment-open，由壳渲染层按 opensInReader 分流打开并提示失败。
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        const win = shellId != null
          ? shells.get(shellId)
          : undefined
        const tab = shellId != null
          ? focusedPaperTab(shellId)
          : undefined
        const deps = getDeps()
        if (shellId == null || win == null || !tab || !deps)
          return
        let list: { files: Array<{ id: string, fileName: string }>, directories: string[] } = { files: [], directories: [] }
        let readFailed = false
        try {
          const result = listAttachments(deps.core, tab.paperId) as {
            files: Array<{ id: string, fileName: string }>
            directories?: string[]
          }
          list = { files: result.files ?? [], directories: result.directories ?? [] }
        }
        catch (e) {
          readFailed = true
          pickerLog.warn(`附件菜单列表读取失败: item=${tab.paperId}: ${String((e as Error)?.message ?? e)}`)
        }
        const open = (fileName: string) => {
          sendToShell(shellId, 'tab-attachment-open', {
            paperId: tab.paperId,
            fileName,
          })
        }
        const items = attachmentMenuItems(buildAttachmentMenuTree(list.files, list.directories), open)
        const menuItems = readFailed
          ? [
              { label: '附件读取失败', enabled: false },
            ]
          : items.length > 0
            ? items
            : [
                { label: '无附件', enabled: false },
              ]
        Menu.buildFromTemplate(menuItems).popup({
          window: win,
          x: Math.round(Number(pl.x) || 0),
          y: Math.round(Number(pl.y) || 0),
        })
        return
      }
      case 'tab-context-menu': {
        const win = BrowserWindow.fromWebContents(_e.sender)
        if (!win || win.isDestroyed())
          return
        const shellId = win.webContents.id
        if (!shells.has(shellId) || (_e.sender !== win.webContents && tabOverlays.get(shellId)?.webContents !== _e.sender))
          return
        const entryId = typeof pl.tabId === 'string'
          ? pl.tabId
          : ''
        if (!entryId)
          return
        const selectionText = typeof pl.selectionText === 'string'
          ? pl.selectionText
          : ''
        const bounds = win.getBounds()
        const screenX = typeof pl.screenX === 'number' && Number.isFinite(pl.screenX)
          ? pl.screenX
          : bounds.x + 120
        const screenY = typeof pl.screenY === 'number' && Number.isFinite(pl.screenY)
          ? pl.screenY
          : bounds.y + 16
        const state = getTabContextMenuState(shellId, entryId)
        if (!state)
          return
        const splitItems: Electron.MenuItemConstructorOptions[] = state.splitCandidates.length
          ? state.splitCandidates.map(candidate => ({
              label: candidate.title,
              click: () => {
                const current = getTabContextMenuState(shellId, entryId)
                if (!current || !current.splitCandidates.some(item => item.id === candidate.id))
                  return
                splitTabs(
                  shellId,
                  current.splitAnchorId,
                  candidate.id,
                  current.splitAnchorSlot,
                )
              },
            }))
          : [
              { label: '没有可分屏的标签', enabled: false },
            ]
        Menu.buildFromTemplate([
          {
            label: '复制',
            enabled: selectionText.trim().length > 0,
            click: () => void clipboard.writeText(selectionText),
          },
          {
            label: '刷新页面',
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (current)
                void reloadTab(shellId, current.splitAnchorId)
            },
          },
          { type: 'separator' },
          {
            label: '关闭所有标签',
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (current)
                void requestCloseTabs(current.closeAllTabIds)
            },
          },
          {
            label: '关闭右边标签',
            enabled: state.closeRightTabIds.length > 0,
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (current)
                void requestCloseTabs(current.closeRightTabIds)
            },
          },
          {
            label: '关闭其他标签',
            enabled: state.closeOtherTabIds.length > 0,
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (current)
                void requestCloseTabs(current.closeOtherTabIds)
            },
          },
          { label: '分屏', enabled: state.splitCandidates.length > 0, submenu: splitItems },
          {
            label: '移动到新窗口',
            enabled: state.canMove,
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (!current || !current.canMove)
                return
              moveTabsToNewWindow(shellId, current.targetTabIds, screenX, screenY)
            },
          },
          { type: 'separator' },
          {
            label: '文件资源管理中打开',
            enabled: state.revealTarget != null,
            click: () => {
              const current = getTabContextMenuState(shellId, entryId)
              if (!current?.revealTarget || win.isDestroyed())
                return
              win.webContents.send('event', {
                event: 'tab-reveal-request',
                payload: current.revealTarget,
              })
            },
          },
        ]).popup({ window: win })
        return
      }
      case 'tab-drag-start':
        // { tabId, group?: true, ghost: { titles, w, gx, gy } }：浮层元数据由 tabs 域归一化
        dragStart(String(pl.tabId), pl.group === true, pl.ghost)
        return
      case 'tab-drag-move':
        dragMove(Number(pl.sx), Number(pl.sy))
        return
      case 'tab-drag-end':
        dragEnd(Number(pl.sx), Number(pl.sy))
        return
      case 'open-settings': {
        // 阅读窗请求打开主窗设置（LaTeX 引擎未配置等）：聚焦主窗后定向转发，阅读窗不自带设置视图
        const win = getMainWindow()
        if (!win || win.isDestroyed())
          return
        if (win.isMinimized())
          win.restore()
        win.show()
        win.focus()
        win.webContents.send('event', { event, payload })
        return
      }
      case 'ui-style-changed':
        for (const win of shells.values())
          syncTabOverlay(win)
        break
      case 'theme-changed': {
        // 主题跨窗同步：转播给全部窗口/阅读标签，并同步原生窗口底色
        broadcastThemeChange(pl)
        syncWindowBackgrounds()
        return
      }
      case 'theme-scheme-changed': {
        // 配色方案跨窗同步：载荷携带新引用与自定义配对，优先于库读用于原生底色
        broadcast('event', { event, payload })
        syncWindowBackgrounds({ scheme: pl.scheme, pair: pl.pair })
        return
      }
    }
    broadcast('event', { event, payload })
  })
}
