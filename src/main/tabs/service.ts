/**
 * @description 浏览器式阅读窗：窗壳（tabs.html 标签条）+ 每文档标签一个 WebContentsView
 * （独立进程/主线程）。标签可拖出成独立窗、可拖入其他窗合并（webContents 不重载）。
 * 分屏：内容区左右双槽（registry.splitState），焦点槽承接 focusTab/新标签；槽空即退。
 * 生命周期：壳变空即销毁（下次开标签按需新建）；标签关闭即销毁 view。
 * 状态收敛在 registry，壳生命周期在 shell，拖拽手势在 drag；本文件是标签 CRUD、
 * 分屏操作与门控查询的门面。
 */

import { join } from 'node:path'
import { type EditorTabOptions } from '@main/infra/editorTabs'
import { resetDrag } from '@main/tabs/drag'
import { destroyGhost } from '@main/tabs/ghost'
import { activeTab, DEFAULT_SPLIT_RATIO, nextTabSeq, orderAdd, orderRemove, type PaperReaderTab, pushTabs, quitState, type ReaderTab, shellOrder, shells, type ShellSplit, type SplitSlot, splitState, TABBAR_H, tabs } from '@main/tabs/registry'
import { attachView, focusTab, getOrCreateShell, layoutShell, loadEntry, pushSplit, reportActivePaperRead, retireShell, setFocusedSlot } from '@main/tabs/shell'
import { themeBackgroundColor } from '@main/windows/theme'
import { paperDocKey } from '@shared/docKey'
import { isTextAttachment } from '@shared/lib/attachmentKinds'
import { type AttachmentRevealTarget } from '@shared/types'
import { type BrowserWindow, type WebContents, WebContentsView } from 'electron'
import log from 'electron-log/main'

export { dragEnd, dragMove, dragStart, moveTabsToNewWindow } from '@main/tabs/drag'
export { pushTabsFor, reorderTabs, sendToShell, shells, TABBAR_H } from '@main/tabs/registry'
/**
 * @description 取壳的焦点标签，仅限论文且非 LaTeX 工作区标签。
 * @param shellId 壳 webContents id。
 * @returns 命中的论文标签；无焦点、外部页签或 LaTeX 工作区标签时 undefined。
 */
export function focusedPaperTab(shellId: number): PaperReaderTab | undefined {
  const tabId = activeTab.get(shellId)
  const tab = tabId != null
    ? tabs.get(tabId)
    : undefined
  return tab?.kind === 'paper' && tab.latexWorkspace === undefined
    ? tab
    : undefined
}

/**
 * @description 应用退出前调用：放行窗壳 close。
 */
export function setQuitting(v: boolean): void {
  quitState.quitting = v
}

/** 文档级关闭钩子（最后一张标签关闭时触发：弃置 agent 会话、聊天窗跟随）；app 装配时注册 */
let docClosedHook: ((docKey: string) => void) | null = null
let closeRequestSequence = 0
const pendingCloseRequests = new Map<string, {
  webContentsId: number
  resolve: (allowed: boolean) => void
}>()
const closeRequestsByTab = new Map<string, Promise<boolean>>()
const readyLatexWorkspaces = new Set<number>()
const readyCloseDocs = new Set<number>()
const latexReadyWaiters = new Map<number, Set<() => void>>()

/**
 * @description 注册文档级关闭钩子（events 装配时注入，避免 tabs 域反向依赖 agent/chat）。
 */
export function setDocClosedHook(hook: (docKey: string) => void): void {
  docClosedHook = hook
}

/**
 * @description 接收编辑器对关闭请求的确认，并校验响应来自对应阅读标签。
 * @param requestId 关闭请求 id。
 * @param webContentsId 响应标签的 WebContents id。
 * @param allowed 编辑器是否允许关闭。
 */
export function resolveEditorCloseRequest(
  requestId: string,
  webContentsId: number,
  allowed: boolean,
): void {
  const pending = pendingCloseRequests.get(requestId)
  if (!pending || pending.webContentsId !== webContentsId)
    return
  pending.resolve(allowed)
}

/**
 * @description 标记笔记或白板已挂载关闭前的保存监听器。
 * @param webContentsId 阅读标签的 WebContents id。
 */
export function markDocCloseReady(webContentsId: number): void {
  for (const tab of tabs.values()) {
    if (tab.kind === 'paper' && tab.latexWorkspace === undefined && tab.view.webContents?.id === webContentsId && isTextAttachment(tab.fileName)) {
      readyCloseDocs.add(webContentsId)
      return
    }
  }
}

/**
 * @description 标记 LaTeX 阅读标签已挂载关闭确认监听器。
 * @param webContentsId 阅读标签的 WebContents id。
 */
export function markLatexWorkspaceReady(webContentsId: number): void {
  if (![
    ...tabs.values(),
  ].some(tab =>
    tab.kind === 'paper' && tab.view.webContents.id === webContentsId && tab.latexWorkspace !== undefined,
  )) {
    return
  }
  readyLatexWorkspaces.add(webContentsId)
  const waiters = latexReadyWaiters.get(webContentsId)
  if (!waiters)
    return
  latexReadyWaiters.delete(webContentsId)
  for (const resolveReady of waiters) resolveReady()
}

/**
 * @description 等待指定 LaTeX 阅读标签的关闭确认界面完成挂载。
 * @param tab 目标 LaTeX 阅读标签。
 * @returns 就绪、标签已销毁/渲染进程崩溃或等待超时。
 */
function waitForLatexWorkspaceReady(tab: ReaderTab): Promise<'ready' | 'gone' | 'timeout'> {
  if (tab.kind !== 'paper' || tab.latexWorkspace === undefined)
    return Promise.resolve('gone')
  const webContents = tab.view.webContents
  if (readyLatexWorkspaces.has(webContents.id))
    return Promise.resolve('ready')
  return new Promise((resolveReady) => {
    let settled = false
    const timer = setTimeout(() => {
      log.scope('tabs').warn(`等待 LaTeX 工作区就绪超时: webContents=${webContents.id}`)
      finish('timeout')
    }, 10_000)
    // 三闭包互引且 timer 回调早于定义执行:统一函数声明以利用提升
    function finish(state: 'ready' | 'gone' | 'timeout'): void {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      const waiters = latexReadyWaiters.get(webContents.id)
      waiters?.delete(onReady)
      if (waiters?.size === 0)
        latexReadyWaiters.delete(webContents.id)
      webContents.removeListener('destroyed', onGone)
      webContents.removeListener('render-process-gone', onGone)
      resolveReady(state)
    }
    function onReady(): void {
      finish('ready')
    }
    function onGone(): void {
      finish('gone')
    }
    const waiters = latexReadyWaiters.get(webContents.id) ?? new Set<() => void>()
    waiters.add(onReady)
    latexReadyWaiters.set(webContents.id, waiters)
    webContents.once('destroyed', onGone)
    webContents.once('render-process-gone', onGone)
  })
}

/**
 * @description 请求编辑器处理未保存内容，并等待关闭结果。
 * @param tabId 目标阅读标签 id。
 * @returns 编辑器允许关闭或标签已不存在时为真。
 * @remarks 渲染进程崩溃或工作区未挂载时无从盘点未保存内容，直接放行。
 */
async function confirmTabClose(tabId: string): Promise<boolean> {
  const tab = tabs.get(tabId)
  if (!tab || tab.kind !== 'paper')
    return true
  const webContents = tab.view.webContents
  const isLatex = tab.latexWorkspace !== undefined
  if (!webContents || webContents.isDestroyed() || webContents.isCrashed())
    return true
  if (!isLatex && !readyCloseDocs.has(webContents.id))
    return true
  const focusEditor = (): void => {
    const shell = shells.get(tab.shellId)
    if (shell && !shell.isDestroyed()) {
      if (!shell.isVisible())
        shell.show()
      shell.focus()
    }
    focusTab(tabId)
  }
  const existing = closeRequestsByTab.get(tabId)
  const approval = existing ?? (() => {
    const requestId = `editor-close-${Date.now()}-${++closeRequestSequence}`
    if (isLatex)
      focusEditor()
    const promise = new Promise<boolean>((resolveApproval) => {
      let responseTimer: NodeJS.Timeout | null = null
      const finish = (allowed: boolean): void => {
        if (responseTimer) {
          clearTimeout(responseTimer)
          responseTimer = null
        }
        pendingCloseRequests.delete(requestId)
        webContents.removeListener('destroyed', onDestroyed)
        webContents.removeListener('render-process-gone', onCrashed)
        resolveApproval(allowed)
      }
      function onDestroyed(): void {
        finish(true)
      }
      // 等待确认响应期间渲染进程崩溃：内存内容已不可恢复，放行避免退出卡死
      function onCrashed(): void {
        finish(true)
      }
      pendingCloseRequests.set(requestId, {
        webContentsId: webContents.id,
        resolve: finish,
      })
      webContents.once('destroyed', onDestroyed)
      webContents.once('render-process-gone', onCrashed)
      responseTimer = setTimeout(() => {
        log.scope('tabs').warn(`编辑器关闭确认超时: tab=${tabId} request=${requestId}`)
        finish(false)
      }, 10_000)
      const sendRequest = (): void => {
        try {
          webContents.send('event', {
            event: isLatex ? 'latex-close-request' : 'doc-close-request',
            payload: { requestId },
          })
        }
        catch (error) {
          log.scope('tabs').error(`发送编辑器关闭请求失败: ${String((error as Error)?.message ?? error)}`)
          finish(false)
        }
      }
      if (isLatex) {
        void waitForLatexWorkspaceReady(tab).then((state) => {
          if (state === 'ready' && tabs.has(tabId) && pendingCloseRequests.has(requestId))
            sendRequest()
          else
            finish(true)
        })
      }
      else {
        sendRequest()
      }
    })
    closeRequestsByTab.set(tabId, promise)
    return promise
  })()
  const allowed = await approval
  if (closeRequestsByTab.get(tabId) === approval)
    closeRequestsByTab.delete(tabId)
  if (!allowed && !isLatex)
    focusEditor()
  return allowed
}

/**
 * @description 确认编辑器处理未保存内容后，统一关闭目标阅读标签。
 * @param tabIds 要关闭的阅读标签 id。
 * @returns 全部标签已关闭时为真；任一编辑器拒绝关闭时保留全部标签并返回假。
 */
export async function requestCloseTabs(tabIds: string[]): Promise<boolean> {
  const targets = [
    ...new Set(tabIds),
  ].filter(tabId => tabs.has(tabId))
  for (const tabId of targets) {
    if (!(await confirmTabClose(tabId)))
      return false
  }
  for (const tabId of targets) {
    if (tabs.has(tabId))
      closeTab(tabId)
  }
  return true
}

/**
 * @description 关闭单个阅读标签，并先处理编辑器的未保存内容。
 * @param tabId 目标阅读标签 id。
 * @returns 标签已关闭时为真；编辑器拒绝关闭时为假。
 */
export async function requestCloseTab(tabId: string): Promise<boolean> {
  return requestCloseTabs([tabId])
}

/**
 * @description 重新加载指定阅读标签的页面。
 * @param shellId 标签所属壳 id。
 * @param tabId 目标阅读标签 id。
 * @remarks 白板保存成功后才重载；标签或窗口已关闭时不执行。
 */
export async function reloadTab(shellId: number, tabId: string): Promise<void> {
  const win = shells.get(shellId)
  const tab = tabs.get(tabId)
  if (!win || win.isDestroyed() || !tab || tab.shellId !== shellId || tab.view.webContents.isDestroyed())
    return
  const contents = tab.view.webContents
  if (readyCloseDocs.has(contents.id)) {
    if (!(await confirmTabClose(tabId)) || contents.isDestroyed() || tabs.get(tabId) !== tab)
      return
    readyCloseDocs.delete(contents.id)
  }
  if (tab.kind === 'paper')
    tab.readerReady = false
  contents.reload()
}

/**
 * @description 获取标签栏右键菜单的目标、关闭范围、分屏候选与文件定位目标。
 * @param shellId 标签栏所属壳 id。
 * @param entryId 标签栏可见条目 id；分屏组使用左槽 id。
 * @returns 菜单所需状态；目标已失效或不属于该壳时返回 null。
 * @remarks 分屏组的文件定位目标使用当前焦点槽；LaTeX 标签定位工作区目录。
 */
export function getTabContextMenuState(
  shellId: number,
  entryId: string,
): {
  targetTabIds: string[]
  closeAllTabIds: string[]
  closeRightTabIds: string[]
  closeOtherTabIds: string[]
  canMove: boolean
  splitAnchorId: string
  splitAnchorSlot: SplitSlot
  splitCandidates: Array<{ id: string, title: string }>
  revealTarget: { paperId: string, name: string, target: AttachmentRevealTarget } | null
} | null {
  if (!shells.has(shellId))
    return null
  const split = splitState.get(shellId)
  const entries: Array<{ id: string, tabIds: string[] }> = []
  for (const id of shellOrder.get(shellId) ?? []) {
    const tab = tabs.get(id)
    if (!tab || tab.shellId !== shellId)
      continue
    if (split && (id === split.leftId || id === split.rightId)) {
      if (id === split.rightId)
        continue
      entries.push({
        id: split.leftId,
        tabIds: [split.leftId, split.rightId].filter(tabId => tabs.get(tabId)?.shellId === shellId),
      })
      continue
    }
    entries.push({
      id,
      tabIds: [id],
    })
  }
  const index = entries.findIndex(entry => entry.id === entryId)
  if (index < 0)
    return null
  const target = entries[index]
  const splitTarget = split && target.tabIds.length === 2
    ? split
    : null
  const anchorSlot: SplitSlot = splitTarget?.focusedSlot ?? 'left'
  const anchorId = splitTarget
    ? anchorSlot === 'left'
      ? splitTarget.leftId
      : splitTarget.rightId
    : entryId
  const revealTab = tabs.get(anchorId)
  const excluded = new Set(splitTarget
    ? target.tabIds
    : [entryId])
  const splitCandidates = (shellOrder.get(shellId) ?? []).flatMap((id) => {
    const tab = tabs.get(id)
    return tab && tab.shellId === shellId && !excluded.has(id)
      ? [
          { id, title: tab.title },
        ]
      : []
  })
  const tabIds = (list: Array<{ id: string, tabIds: string[] }>): string[] =>
    list.flatMap(entry => entry.tabIds)
  return {
    targetTabIds: target.tabIds,
    closeAllTabIds: tabIds(entries),
    closeRightTabIds: tabIds(entries.slice(index + 1)),
    closeOtherTabIds: tabIds(entries.filter((_, i) => i !== index)),
    canMove: entries.length > 1,
    splitAnchorId: anchorId,
    splitAnchorSlot: anchorSlot,
    splitCandidates,
    revealTarget: revealTab?.kind === 'paper'
      ? {
          paperId: revealTab.paperId,
          name: revealTab.latexWorkspace ?? revealTab.fileName,
          target: revealTab.latexWorkspace !== undefined
            ? 'directory'
            : 'file',
        }
      : null,
  }
}

/**
 * @description 取前台阅读窗口中已加载的内置附件所属条目。分屏两侧都计时，同一条目只计一次。
 */
export function visibleReadingPaperIds(): Set<string> {
  const ids = new Set<string>()
  for (const [shellId, win] of shells) {
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused())
      continue
    const split = splitState.get(shellId)
    const slots = split
      ? [split.leftId, split.rightId]
      : [
          activeTab.get(shellId),
        ]
    const mounted = win.contentView.children
    for (const id of slots) {
      const tab = id && tabs.get(id)
      if (!tab || tab.kind !== 'paper' || tab.shellId !== shellId || !tab.readerReady)
        continue
      const { view } = tab
      if (!view.webContents.isDestroyed() && !view.webContents.isCrashed() && mounted.includes(view) && view.getVisible())
        ids.add(tab.paperId)
    }
  }
  return ids
}

/**
 * @description 校验 PDF 进度证据是否来自当前可见的条目。
 */
export function isPaperActivelyRead(paperId: string): boolean {
  return visibleReadingPaperIds().has(paperId)
}

/**
 * @description 检查指定附件是否处于已打开的阅读标签或 LaTeX 工作区中。
 * @param paperId 条目 id。
 * @param fileName 附件相对路径。
 * @param ignoredLatexWorkspaceRoot 本次操作发起方的 LaTeX 工作区目录；该工作区不作为占用项。
 * @returns 附件被阅读标签或其他 LaTeX 工作区覆盖时为真。
 */
export function isDocTabOpen(
  paperId: string,
  fileName: string,
  ignoredLatexWorkspaceRoot?: string,
): boolean {
  for (const t of tabs.values()) {
    if (t.kind !== 'paper' || t.paperId !== paperId)
      continue
    if (t.latexWorkspace !== undefined) {
      if (t.latexWorkspace === ignoredLatexWorkspaceRoot)
        continue
      if (
        t.latexWorkspace === ''
        || fileName === t.latexWorkspace
        || fileName.startsWith(`${t.latexWorkspace}/`)
      ) {
        return true
      }
    }
    else if (t.fileName === fileName) {
      return true
    }
  }
  return false
}

/**
 * @description view 聚焦即声明槽位：用户点击某半 view（webContents 获焦）时切换焦点槽。
 */
function attachSlotFocusTracking(tabId: string): void {
  const t = tabs.get(tabId)
  if (!t)
    return
  t.view.webContents.on('focus', () => {
    const current = tabs.get(tabId)
    if (!current)
      return
    const shellId = current.shellId
    const split = splitState.get(shellId)
    if (!split)
      return
    const slot: SplitSlot | null = split.leftId === tabId
      ? 'left'
      : split.rightId === tabId
        ? 'right'
        : null
    if (!slot)
      return
    setFocusedSlot(shellId, slot)
  })
}

/**
 * @description 按附件身份复用阅读标签，尚未登记的文件按条目和路径定位。
 *  已存在时不再新建，直接聚焦（在别的窗口就拉起那个窗口）。分屏时新标签进焦点槽，
 *  焦点槽原标签转后台。
 * @param paperId 论文 id。
 * @param fileName 附件相对路径。
 * @param title 标签标题。
 * @param page 可选的 PDF 初始页码。
 * @param attachmentId 已登记的附件身份。
 */
export function openTab(paperId: string, fileName: string, title: string, page?: number, attachmentId?: string): void {
  const docKey = paperDocKey(paperId, fileName)
  for (const t of tabs.values()) {
    if (t.kind !== 'paper' || t.paperId !== paperId || t.latexWorkspace !== undefined)
      continue
    if (attachmentId && t.attachmentId
      ? attachmentId !== t.attachmentId
      : paperDocKey(t.paperId, t.fileName) !== docKey) {
      continue
    }
    const win = shells.get(t.shellId)
    if (!win)
      break // 壳已不存在（异常态）：放行新建
    if (page && Number.isInteger(page) && page > 0) {
      t.pendingPage = page
      if (t.readerReady) {
        t.view.webContents.send('event', {
          event: 'reader-page-jump',
          payload: { page },
        })
        t.pendingPage = undefined
      }
    }
    if (!win.isVisible())
      win.show()
    focusTab(t.id)
    win.focus()
    return
  }
  const win = getOrCreateShell()
  const shellId = win.webContents.id
  const id = `t${nextTabSeq()}`
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  view.setBackgroundColor(themeBackgroundColor())
  tabs.set(id, {
    id,
    view,
    shellId,
    kind: 'paper',
    paperId,
    fileName,
    attachmentId,
    title,
  })
  orderAdd(shellId, id)
  attachView(shellId, tabs.get(id)!)
  attachSlotFocusTracking(id)
  win.show()
  win.focus()
  layoutShell(win, shellId)
  void loadEntry(view.webContents, 'reader.html', {
    doc: paperDocKey(paperId, fileName),
    ...(page && Number.isInteger(page) && page > 0
      ? {
          page: String(page),
        }
      : {}),
  })
  pushTabs(shellId)
}

/**
 * @description 打开或聚焦同组同键的外部编辑器标签。
 * @returns 当前标签的初始化结果；关闭时拒绝仍在等待初始化的请求。
 * @remarks 初始化期间由窗壳显示加载状态，初始化成功后显示内容视图。
 */
export async function openExternalTab(options: EditorTabOptions): Promise<void> {
  for (const tab of tabs.values()) {
    if (tab.kind !== 'external' || tab.group !== options.group || tab.key !== options.key)
      continue
    const win = shells.get(tab.shellId)
    if (win && !win.isDestroyed()) {
      if (!win.isVisible())
        win.show()
      focusTab(tab.id)
      win.focus()
      return tab.ready
    }
    closeTab(tab.id)
  }

  const view = options.createView()
  let win: BrowserWindow
  try {
    win = getOrCreateShell()
  }
  catch (error) {
    try {
      view.webContents.close()
    }
    catch (closeError) {
      log.warn('关闭未挂载的编辑器视图失败', closeError)
    }
    throw error
  }

  const shellId = win.webContents.id
  const id = `t${nextTabSeq()}`
  const opening = new AbortController()
  const cancelled = new Promise<never>((_resolve, reject) => {
    opening.signal.addEventListener('abort', () => reject(new Error('已关闭编辑器标签。')), { once: true })
  })
  // 先登记共享结果，使初始化和取消都能找到同一个标签。
  const initializing = Promise.resolve().then(async () => {
    opening.signal.throwIfAborted()
    view.setBackgroundColor(themeBackgroundColor())
    view.setVisible(false)
    attachView(shellId, tabs.get(id)!)
    attachSlotFocusTracking(id)
    layoutShell(win, shellId)
    win.show()
    win.focus()
    pushTabs(shellId)
    await options.initialize(view, opening.signal)
    opening.signal.throwIfAborted()
    const current = tabs.get(id)
    if (current?.kind !== 'external')
      throw new Error('已关闭编辑器标签。')
    current.loading = false
    view.setVisible(true)
    if (activeTab.get(current.shellId) === id && shells.get(current.shellId)?.isFocused())
      view.webContents.focus()
    pushTabs(current.shellId)
  })
  const ready = Promise.race([cancelled, initializing]).catch((error: unknown) => {
    closeTab(id)
    throw error
  })
  const tab: ReaderTab = {
    id,
    view,
    shellId,
    kind: 'external',
    group: options.group,
    key: options.key,
    title: options.title,
    iconId: options.iconId,
    loading: true,
    ready,
    opening,
  }
  tabs.set(id, tab)
  orderAdd(shellId, id)
  view.webContents.once('destroyed', () => closeTab(id))
  return ready
}

/**
 * @description 从阅读窗关闭同一组的外部编辑器标签。
 * @returns 本次发起关闭的视图内容；实际销毁由 Chromium 完成。
 */
export function closeExternalTabGroup(group: string): ReadonlySet<WebContents> {
  const closing = new Set<WebContents>()
  for (const tab of tabs.values()) {
    if (tab.kind !== 'external' || tab.group !== group)
      continue
    closing.add(tab.view.webContents)
    closeTab(tab.id)
  }
  return closing
}

/**
 * @description 内容首次加载成功时记录当前条目访问，并处理等待中的 PDF 页码定位。
 * @param webContentsId 阅读标签的 WebContents id。
 */
export function readerPageReady(webContentsId: number): void {
  for (const tab of tabs.values()) {
    if (tab.kind !== 'paper' || tab.view.webContents.id !== webContentsId)
      continue
    if (!tab.readerReady) {
      tab.readerReady = true
      if (activeTab.get(tab.shellId) === tab.id)
        reportActivePaperRead(tab.shellId)
    }
    const page = tab.pendingPage
    if (page) {
      tab.view.webContents.send('event', {
        event: 'reader-page-jump',
        payload: { page },
      })
      tab.pendingPage = undefined
    }
    return
  }
}

/**
 * @description 打开直接父目录对应的 LaTeX 工作区；同一条目同一目录复用标签并切换当前源码。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的初始源码文件。
 * @param restoreSelection 从默认附件进入时保留工作区选择。
 */
export function openLatexTab(paperId: string, workspaceRoot: string, entryFile: string, restoreSelection = false): void {
  const fileName = workspaceRoot
    ? `${workspaceRoot}/${entryFile}`
    : entryFile
  for (const t of tabs.values()) {
    if (t.kind !== 'paper' || t.paperId !== paperId || t.latexWorkspace !== workspaceRoot)
      continue
    const win = shells.get(t.shellId)
    if (!win)
      break
    if (!win.isVisible())
      win.show()
    if (!restoreSelection) {
      t.view.webContents.send('event', {
        event: 'latex-open-file',
        payload: { fileName: entryFile },
      })
    }
    focusTab(t.id)
    win.focus()
    return
  }
  const win = getOrCreateShell()
  const shellId = win.webContents.id
  const id = `t${nextTabSeq()}`
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
    },
  })
  const title = workspaceRoot.split('/').at(-1) || 'LaTeX'
  view.setBackgroundColor(themeBackgroundColor())
  tabs.set(id, {
    id,
    view,
    shellId,
    kind: 'paper',
    paperId,
    fileName,
    title,
    latexWorkspace: workspaceRoot,
  })
  orderAdd(shellId, id)
  attachView(shellId, tabs.get(id)!)
  attachSlotFocusTracking(id)
  win.show()
  win.focus()
  layoutShell(win, shellId)
  void loadEntry(view.webContents, 'reader.html', {
    doc: paperDocKey(paperId, fileName),
    latexWorkspace: workspaceRoot,
    ...(restoreSelection
      ? { restoreLatexSelection: '1' }
      : {}),
  })
  pushTabs(shellId)
}

/**
 * @description 关闭单张标签：分屏槽退分屏、剩余标签补位挂载，最后一张走文档级钩子；壳变空后销毁。
 */
export function closeTab(tabId: string): void {
  const t = tabs.get(tabId)
  if (!t)
    return
  if (t.kind === 'external')
    t.opening.abort()
  const shellId = t.shellId
  const shell = shells.get(shellId)
  const win = shell?.isDestroyed()
    ? undefined
    : shell
  const split = win
    ? splitState.get(shellId)
    : undefined
  if (win?.contentView.children.includes(t.view))
    win.contentView.removeChildView(t.view)
  if (win && split && (split.leftId === tabId || split.rightId === tabId)) {
    // 槽空即退：另一槽 view 铺满整窗，分屏状态解除
    const keepId = split.leftId === tabId
      ? split.rightId
      : split.leftId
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
  }
  else if (win) {
    if (activeTab.get(shellId) === tabId)
      activeTab.set(shellId, '')
    if (!activeTab.get(shellId)) {
      // 挂任意剩余标签，避免空窗
      const target = [
        ...tabs.values(),
      ]
        .filter(x => x.shellId === shellId && x.id !== tabId)
        .pop()
      if (target)
        attachView(shellId, target)
    }
  }
  tabs.delete(tabId)
  orderRemove(shellId, tabId)
  // Electron 销毁后可能已经解除视图与 WebContents 的关联。
  const contents = t.view.webContents
  if (t.kind === 'paper' && contents) {
    readyLatexWorkspaces.delete(contents.id)
    readyCloseDocs.delete(contents.id)
  }
  if (contents && !contents.isDestroyed()) {
    try {
      contents.close()
    }
    catch (error) {
      log.warn('关闭阅读标签视图失败', error)
    }
  }
  // 该文档的最后一张标签关闭 → 触发文档级钩子（弃置 agent 会话、聊天窗跟随）
  if (t.kind === 'paper') {
    const docKey = paperDocKey(t.paperId, t.fileName)
    const remaining = [
      ...tabs.values(),
    ].some(
      x => x.kind === 'paper' && x.paperId === t.paperId && x.fileName === t.fileName,
    )
    if (!remaining)
      docClosedHook?.(docKey)
  }
  if (win)
    pushTabs(shellId)
  retireShell(shellId, true)
}

/**
 * @description 关闭某壳的全部标签；遇到 LaTeX 未保存源码时等待渲染层确认。
 * @param shellId 窗壳 WebContents id。
 * @returns 全部关闭时为真；任一标签取消关闭时为假。
 */
export async function closeShellTabs(shellId: number): Promise<boolean> {
  const tabIds = [
    ...tabs.values(),
  ]
    .filter(tab => tab.shellId === shellId)
    .map(tab => tab.id)
  return requestCloseTabs(tabIds)
}

/**
 * @description 统一确认并关闭所选论文的全部标签；遇到未保存源码时等待渲染层确认。
 * @param paperIds 论文条目集合。
 * @returns 全部关闭时返回标签数；用户取消时返回 null。
 */
export async function closeTabsForPapers(paperIds: Set<string>): Promise<number | null> {
  const ids = [
    ...tabs.values(),
  ].filter(x => x.kind === 'paper' && paperIds.has(x.paperId)).map(x => x.id)
  if (!(await requestCloseTabs(ids)))
    return null
  return ids.length
}

/* ---------- 分屏操作 ---------- */

/**
 * @description 进入/调整分屏：当前活动标签占左槽，指定标签占右槽（已分屏则替换右槽内容，原右槽标签转后台）。
 * @param shellId 壳 id。
 * @param rightTabId 右槽标签 id（须同壳且非左槽标签）。
 */
export function enterSplit(shellId: number, rightTabId: string): void {
  const win = shells.get(shellId)
  const leftId = activeTab.get(shellId) ?? ''
  const left = leftId
    ? tabs.get(leftId)
    : null
  const right = tabs.get(rightTabId)
  if (!win || !left || !right || right.shellId !== shellId || rightTabId === leftId)
    return
  const prev = splitState.get(shellId)
  if (prev) {
    const oldRight = tabs.get(prev.rightId)
    if (oldRight && oldRight.id !== rightTabId && win.contentView.children.includes(oldRight.view)) {
      win.contentView.removeChildView(oldRight.view)
    }
    prev.rightId = rightTabId
  }
  else {
    const split: ShellSplit = {
      leftId,
      rightId: rightTabId,
      focusedSlot: 'left',
      ratio: 0.5,
    }
    splitState.set(shellId, split)
  }
  if (!win.contentView.children.includes(right.view))
    win.contentView.addChildView(right.view)
  layoutShell(win, shellId)
  // 焦点交给焦点槽 view（键盘/滚轮事件随焦点走，不滞留壳层）
  const focused = tabs.get(activeTab.get(shellId) ?? '')
  focused?.view.webContents.focus()
  pushSplit(shellId)
  pushTabs(shellId)
}

/**
 * @description 以指定标签为锚点创建或调整分屏；旧槽中未选中的标签退回后台。
 * @param shellId 标签所属壳 id。
 * @param anchorTabId 右键目标或当前分屏焦点标签。
 * @param candidateTabId 候选标签。
 * @param anchorSlot 锚点占用的槽位。
 */
export function splitTabs(
  shellId: number,
  anchorTabId: string,
  candidateTabId: string,
  anchorSlot: SplitSlot,
): void {
  const win = shells.get(shellId)
  const anchor = tabs.get(anchorTabId)
  const candidate = tabs.get(candidateTabId)
  if (
    !win || win.isDestroyed() || !anchor || !candidate
    || anchor.shellId !== shellId || candidate.shellId !== shellId || anchorTabId === candidateTabId
  ) {
    return
  }
  const previous = splitState.get(shellId)
  const leftId = anchorSlot === 'left'
    ? anchorTabId
    : candidateTabId
  const rightId = anchorSlot === 'left'
    ? candidateTabId
    : anchorTabId
  const selected = new Set([leftId, rightId])
  if (previous) {
    for (const id of [previous.leftId, previous.rightId]) {
      const tab = tabs.get(id)
      if (tab && !selected.has(id) && win.contentView.children.includes(tab.view)) {
        win.contentView.removeChildView(tab.view)
      }
    }
  }
  else {
    const activeId = activeTab.get(shellId)
    const active = activeId
      ? tabs.get(activeId)
      : null
    if (active && !selected.has(active.id) && win.contentView.children.includes(active.view)) {
      win.contentView.removeChildView(active.view)
    }
  }
  for (const id of [leftId, rightId]) {
    const tab = tabs.get(id)!
    if (!win.contentView.children.includes(tab.view))
      win.contentView.addChildView(tab.view)
  }
  splitState.set(shellId, {
    leftId,
    rightId,
    focusedSlot: anchorSlot,
    ratio: previous?.ratio ?? DEFAULT_SPLIT_RATIO,
  })
  activeTab.set(shellId, anchorTabId)
  layoutShell(win, shellId)
  win.setTitle(`${anchor.title} - PaperBrain`)
  anchor.view.webContents.focus()
  pushSplit(shellId)
  pushTabs(shellId)
}

/**
 * @description 退出分屏：焦点槽标签铺满整窗，另一槽标签转后台。
 */
export function exitSplit(shellId: number): void {
  const win = shells.get(shellId)
  const split = splitState.get(shellId)
  if (!win || !split)
    return
  const keepId = split.focusedSlot === 'left'
    ? split.leftId
    : split.rightId
  const dropId = split.focusedSlot === 'left'
    ? split.rightId
    : split.leftId
  const drop = tabs.get(dropId)
  if (drop && win.contentView.children.includes(drop.view))
    win.contentView.removeChildView(drop.view)
  splitState.delete(shellId)
  const keep = tabs.get(keepId) ?? null
  if (keep) {
    if (!win.contentView.children.includes(keep.view))
      win.contentView.addChildView(keep.view)
    const [w, h] = win.getContentSize()
    keep.view.setBounds({
      x: 0,
      y: TABBAR_H,
      width: w,
      height: Math.max(1, h - TABBAR_H),
    })
    win.setTitle(`${keep.title} - PaperBrain`)
    keep.view.webContents.focus()
  }
  activeTab.set(shellId, keepId)
  pushSplit(shellId)
  pushTabs(shellId)
}

/**
 * @description 交换左右两槽内容（焦点槽位置不变，焦点标签随内容换边）。
 */
export function swapSplit(shellId: number): void {
  const win = shells.get(shellId)
  const split = splitState.get(shellId)
  if (!win || !split)
    return
  const leftId = split.leftId
  split.leftId = split.rightId
  split.rightId = leftId
  layoutShell(win, shellId)
  const focusedId = split.focusedSlot === 'left'
    ? split.leftId
    : split.rightId
  activeTab.set(shellId, focusedId)
  const focused = tabs.get(focusedId)
  if (focused)
    win.setTitle(`${focused.title} - PaperBrain`)
  pushSplit(shellId)
  pushTabs(shellId)
}

/**
 * @description 分隔条拖拽改比例（壳渲染层手势驱动；clamp 0.1–0.9 防单侧塌没）。
 */
export function setSplitRatio(shellId: number, ratio: number): void {
  const split = splitState.get(shellId)
  const win = shells.get(shellId)
  if (!split || !win)
    return
  split.ratio = Math.min(0.9, Math.max(0.1, ratio))
  layoutShell(win, shellId)
}

/**
 * @description 分屏选择器的候选清单：未分屏 = 除活动标签外的全部标签；已分屏 = 两槽之外的标签。
 *  @returns 候选标签（id + 标题）；isSplitActive 标识当前是否分屏。
 */
export function splitPicker(shellId: number): { split: boolean, candidates: Array<{ id: string, title: string }> } {
  const split = splitState.get(shellId)
  const list = [
    ...tabs.values(),
  ]
    .filter(t => t.shellId === shellId)
    .filter((t) => {
      if (split)
        return t.id !== split.leftId && t.id !== split.rightId
      return activeTab.get(shellId) !== t.id
    })
    .map(t => ({ id: t.id, title: t.title }))
  return { split: split != null, candidates: list }
}

/* ---------- 广播扩展：全部阅读 view 也要收到 ---------- */

/**
 * @description 遍历所有阅读标签的 webContents（主进程广播用）。
 */
export function allReaderWebContents(): Array<{ send: (ch: string, m: unknown) => void }> {
  return [
    ...tabs.values(),
  ].map(t => t.view.webContents)
}

/**
 * @description 按标签关闭流程逐个关闭全部阅读标签并处理未保存源码。
 * @returns 全部关闭后涉及的文档键；用户取消时返回 null。
 */
export async function closeAllTabs(): Promise<string[] | null> {
  const allTabs = [...tabs]
  const docs = new Set(allTabs.flatMap(([, tab]) => {
    if (tab.kind !== 'paper')
      return []
    return [
      paperDocKey(tab.paperId, tab.fileName),
    ]
  }))
  if (!(await requestCloseTabs(allTabs.map(([id]) => id))))
    return null
  return [...docs]
}

/**
 * @description 应用退出前销毁全部 view/壳（app before-quit 时调用）。
 */
export function destroyAll(): void {
  resetDrag()
  destroyGhost()
  const closing = Array.from(tabs.values())
  tabs.clear()
  for (const t of closing) {
    if (t.kind === 'external')
      t.opening.abort()
    try {
      t.view.webContents.close()
    }
    catch {
      /* ignore */
    }
  }
  for (const win of shells.values()) {
    try {
      win.destroy()
    }
    catch {
      /* ignore */
    }
  }
  shells.clear()
  shellOrder.clear()
  splitState.clear()
  readyLatexWorkspaces.clear()
}

/**
 * @description 重复打开时激活持有该文档的阅读标签。
 */
export function focusDocumentOwner(id: number, name: string, restoreSelection = false): void {
  for (const tab of tabs.values()) {
    if (tab.kind !== 'paper' || tab.view.webContents.id !== id)
      continue
    const shell = shells.get(tab.shellId)
    shell?.show()
    focusTab(tab.id)
    shell?.focus()
    if (tab.latexWorkspace !== undefined && !restoreSelection) {
      const fileName = tab.latexWorkspace
        ? name.slice(tab.latexWorkspace.length + 1)
        : name
      tab.view.webContents.send('event', {
        event: 'latex-open-file',
        payload: { fileName },
      })
    }
    return
  }
}

/**
 * @description 外部改名后同步独立阅读标签的附件路径。
 */
export function followAttachmentMove(paperId: string, moves: Array<{ from: string, to: string, id: string }>): void {
  const paths = new Map(moves.map(move => [move.from, move]))
  for (const tab of tabs.values()) {
    if (tab.kind === 'paper' && tab.paperId === paperId && tab.latexWorkspace === undefined) {
      const move = paths.get(tab.fileName)
      if (!move || (tab.attachmentId && tab.attachmentId !== move.id))
        continue
      const { to } = move
      tab.attachmentId = move.id
      tab.fileName = to
      tab.title = to.split('/').at(-1) ?? to
      pushTabs(tab.shellId)
    }
  }
}
