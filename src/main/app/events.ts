import type { Deps } from './backend'
// 事件通道：主进程 → 渲染层广播，与阅读窗壳手势命令（emit 通道复用）的就地拦截。
import { TABS_CHANGED_EVENT } from '@shared/readerTabs'
import { ZOTERO_CONNECTOR_BIND_FAILURE_EVENT, ZOTERO_CONNECTOR_READY_EVENT } from '@shared/zotero'
import { BrowserWindow, clipboard, ipcMain, Menu } from 'electron'
import log from 'electron-log/main'
import { listAttachments } from '../domains/attachments'
import * as readerTabs from '../tabs'
import * as chatWindow from '../windows/chatWindow'
import { getMainWindow } from '../windows/mainWindow'
import { syncWindowBackgrounds } from '../windows/theme'

const pickerLog = log.scope('tab-attachments-picker')

/**
 * @description 附件菜单树节点：目录节点递归含子目录与直属文件。
 */
interface AttachmentMenuNode {
  // 目录名（根节点为空串）。
  name: string
  // 直属文件；path 为附件根相对完整路径，name 为本层显示用的叶名。
  files: Array<{ id: string, name: string, path: string }>
  // 子目录节点。
  dirs: AttachmentMenuNode[]
}

// Windows 原生菜单把 label 里的 & 当助记符前缀，名称含 & 时须转义才按字面显示。
function menuLabel(name: string): string {
  return name.replaceAll('&', '&&')
}

/**
 * @description 按附件根相对路径建目录树：目录递归补链（文件父目录不在清单时防御性建链），组内按名称排序。
 */
function buildAttachmentMenuTree(
  files: Array<{ id: string, fileName: string }>,
  directories: string[],
): AttachmentMenuNode {
  const root: AttachmentMenuNode = { name: '', files: [], dirs: [] }
  const nodeByPath = new Map<string, AttachmentMenuNode>([
    ['', root],
  ])
  const ensureDir = (path: string): AttachmentMenuNode => {
    const existing = nodeByPath.get(path)
    if (existing)
      return existing
    const parts = path.split('/')
    const name = parts.pop() ?? path
    const parent = ensureDir(parts.join('/'))
    const node: AttachmentMenuNode = { name, files: [], dirs: [] }
    parent.dirs.push(node)
    nodeByPath.set(path, node)
    return node
  }
  for (const directory of directories) ensureDir(directory)
  for (const file of files) {
    const parts = file.fileName.split('/')
    const name = parts.pop() ?? file.fileName
    ensureDir(parts.join('/')).files.push({ id: file.id, name, path: file.fileName })
  }
  const sortNode = (node: AttachmentMenuNode): void => {
    node.files.sort((a, b) => a.name.localeCompare(b.name))
    node.dirs.sort((a, b) => a.name.localeCompare(b.name))
    for (const dir of node.dirs) sortNode(dir)
  }
  sortNode(root)
  return root
}

/**
 * @description 附件菜单树转原生菜单条目：文件点击回发打开载荷；目录为纯导航子菜单，
 *  空目录显示禁用的「（空）」占位；文件组与目录组之间加分隔线。
 */
function attachmentMenuItems(
  node: AttachmentMenuNode,
  open: (fileName: string) => void,
): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = node.files.map(file => ({
    label: menuLabel(file.name),
    click: () => open(file.path),
  }))
  for (const dir of node.dirs) {
    const children = attachmentMenuItems(dir, open)
    items.push({
      label: menuLabel(dir.name),
      submenu: children.length > 0
        ? children
        : [
            { label: '（空）', enabled: false },
          ],
    })
  }
  if (node.files.length > 0 && node.dirs.length > 0)
    items.splice(node.files.length, 0, { type: 'separator' })
  return items
}

/**
 * @description 库变更事件 → 本地文库置脏的单点钩子（后端装配时接 Deps 置脏端口）。
 */
let libraryDirtyHook: ((paperIds?: string[]) => void) | null = null

/**
 * @description 接线本地文库置脏钩子。
 * @param fn 置脏实现，传入 null 解除接线。
 */
export function setLibraryDirtyHook(fn: ((paperIds?: string[]) => void) | null): void {
  libraryDirtyHook = fn
}

/**
 * @description 广播主进程业务事件，并将文库变更交给本地全文索引处理。
 */
export function broadcastBackendEvent(event: string, payload: unknown): void {
  if (event === 'server-changed') {
    libraryDirtyHook?.()
  }
  else if (event === 'attachments-changed') {
    const id = (payload as { paperId?: unknown } | null)?.paperId
    libraryDirtyHook?.(typeof id === 'string' && id
      ? [id]
      : undefined)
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
    if (!w.isDestroyed())
      w.webContents.send(channel, payload)
  }
  if (!only) {
    for (const wc of readerTabs.allReaderWebContents()) {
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
  readerTabs.setDocClosedHook((docKey) => {
    chatWindow.closeForDoc(docKey)
    getDeps()?.agent.handleDocClosed(docKey)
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
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        if (shellId != null)
          readerTabs.pushTabsFor(shellId)
        return
      }
      case 'tab-focus':
        readerTabs.focusTab(String(pl.tabId))
        return
      case 'tab-close':
        void readerTabs.requestCloseTab(String(pl.tabId))
        return
      case 'latex-close-response':
        readerTabs.resolveLatexCloseRequest(
          String(pl.requestId ?? ''),
          _e.sender.id,
          String(pl.action ?? ''),
        )
        return
      case 'latex-workspace-ready':
        readerTabs.markLatexWorkspaceReady(_e.sender.id)
        return
      case 'reader-page-ready':
        readerTabs.readerPageReady(_e.sender.id)
        return
      case 'chat-attach-ready':
        chatWindow.markAttachReady(String(pl.docKey ?? ''))
        return
      case 'tab-reorder': {
        // 壳内拖动重排松手提交：{ order: [tabId...] }
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        if (shellId != null)
          readerTabs.reorderTabs(shellId, (pl.order as string[]) ?? [])
        return
      }
      case 'tab-split-enter': {
        // 分屏：当前活动标签占左槽，指定标签进右槽 { rightTabId }
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        if (shellId != null)
          readerTabs.enterSplit(shellId, String(pl.rightTabId ?? ''))
        return
      }
      case 'tab-split-exit':
        // 退出分屏：焦点槽铺满
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            readerTabs.exitSplit(shellId)
        }
        return
      case 'tab-split-swap':
        // 交换左右两槽内容
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            readerTabs.swapSplit(shellId)
        }
        return
      case 'tab-split-focus':
        // 组页签上点标题半切换焦点槽 { slot: "left" | "right" }
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          const slot = String(pl.slot ?? '') as 'left' | 'right'
          if (shellId != null && (slot === 'left' || slot === 'right'))
            readerTabs.setFocusedSlot(shellId, slot)
        }
        return
      case 'tab-split-ratio':
        // 分隔条拖拽改比例 { ratio }
        {
          const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
          if (shellId != null)
            readerTabs.setSplitRatio(shellId, Number(pl.ratio))
        }
        return
      case 'tab-split-close': {
        // 关闭整个分屏组；任一工作区取消时保留该标签。
        void readerTabs.requestCloseTabs([
          String(pl.leftId ?? ''),
          String(pl.rightId ?? ''),
        ])
        return
      }
      case 'tab-split-picker': {
        // 分屏选择器：原生菜单（壳渲染层在 WebContentsView 之下，HTML 弹层伸进内容区必被遮挡）
        const shellId = BrowserWindow.fromWebContents(_e.sender)?.webContents.id
        const win = shellId != null
          ? readerTabs.shells.get(shellId)
          : undefined
        if (win == null)
          return
        const { split, candidates } = readerTabs.splitPicker(shellId!)
        const items: Electron.MenuItemConstructorOptions[] = []
        if (split) {
          items.push(
            {
              label: '退出分屏',
              click: () => readerTabs.exitSplit(shellId!),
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
              click: () => readerTabs.enterSplit(shellId!, c.id),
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
          ? readerTabs.shells.get(shellId)
          : undefined
        const tab = shellId != null
          ? readerTabs.focusedPaperTab(shellId)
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
          readerTabs.sendToShell(shellId, 'tab-attachment-open', {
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
        const win = readerTabs.shells.get(_e.sender.id)
        if (win == null || win.isDestroyed())
          return
        const shellId = _e.sender.id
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
        const state = readerTabs.getTabContextMenuState(shellId, entryId)
        if (!state)
          return
        const splitItems: Electron.MenuItemConstructorOptions[] = state.splitCandidates.length
          ? state.splitCandidates.map(candidate => ({
              label: candidate.title,
              click: () => {
                const current = readerTabs.getTabContextMenuState(shellId, entryId)
                if (!current || !current.splitCandidates.some(item => item.id === candidate.id))
                  return
                readerTabs.splitTabs(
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
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
              if (current)
                readerTabs.reloadTab(shellId, current.splitAnchorId)
            },
          },
          { type: 'separator' },
          {
            label: '关闭所有标签',
            click: () => {
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
              if (current)
                void readerTabs.requestCloseTabs(current.closeAllTabIds)
            },
          },
          {
            label: '关闭右边标签',
            enabled: state.closeRightTabIds.length > 0,
            click: () => {
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
              if (current)
                void readerTabs.requestCloseTabs(current.closeRightTabIds)
            },
          },
          {
            label: '关闭其他标签',
            enabled: state.closeOtherTabIds.length > 0,
            click: () => {
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
              if (current)
                void readerTabs.requestCloseTabs(current.closeOtherTabIds)
            },
          },
          { label: '分屏', enabled: state.splitCandidates.length > 0, submenu: splitItems },
          {
            label: '移动到新窗口',
            enabled: state.canMove,
            click: () => {
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
              if (!current || !current.canMove)
                return
              readerTabs.moveTabsToNewWindow(shellId, current.targetTabIds, screenX, screenY)
            },
          },
          { type: 'separator' },
          {
            label: '文件资源管理中打开',
            enabled: state.revealTarget != null,
            click: () => {
              const current = readerTabs.getTabContextMenuState(shellId, entryId)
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
        readerTabs.dragStart(String(pl.tabId), pl.group === true, pl.ghost)
        return
      case 'tab-drag-move':
        readerTabs.dragMove(Number(pl.sx), Number(pl.sy))
        return
      case 'tab-drag-end':
        readerTabs.dragEnd(Number(pl.sx), Number(pl.sy))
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
      case 'theme-changed': {
        // 主题跨窗同步：转播给全部窗口/阅读标签，并同步原生窗口底色
        broadcast('event', { event, payload })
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
