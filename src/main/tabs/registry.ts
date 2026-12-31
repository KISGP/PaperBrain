/**
 * @description 标签注册表：壳/标签/顺序/活动标签四张表 + 分屏状态 + 序号 + 退出门控 + 壳事件发送与页签列表推送。
 */

import { type ExternalTabIcon, type ReaderTabEventPayload, type ReaderTabIcon, type ReaderTabItem, type ShellSplit, TABS_CHANGED_EVENT } from '@shared/readerTabs'
import { type BrowserWindow, type WebContentsView } from 'electron'

export { TABBAR_H } from '@shared/readerTabs'
export type { ShellSplit, SplitSlot } from '@shared/readerTabs'

/** 正在加载或已挂载的顶部视图，随所属窗壳销毁。 */
export const tabOverlays = new Map<number, WebContentsView>()

/**
 * @description 分屏分隔缝宽度（px）：两 view 之间的留缝，壳渲染层的分隔条从缝里露出并承载拖拽手势。
 */
export const DIVIDER_W = 6

/**
 * @description 分屏默认左右比例（左槽宽度占可用宽度的份额）。
 */
export const DEFAULT_SPLIT_RATIO = 0.5

/**
 * @description 论文阅读标签及其文档关联。
 */
export interface PaperReaderTab {
  id: string
  view: WebContentsView
  shellId: number // 窗壳 webContents.id
  kind: 'paper'
  paperId: string
  fileName: string
  attachmentId?: string
  title: string
  latexWorkspace?: string
  readerReady?: boolean
  pendingPage?: number
}

/**
 * @description 外部编辑器标签及其共享初始化状态。
 */
export interface ExternalReaderTab {
  id: string
  view: WebContentsView
  shellId: number
  kind: 'external'
  group: string
  key: string
  title: string
  iconId: ExternalTabIcon
  // 内容视图在初始化完成前不可见，由窗壳显示加载状态。
  loading: boolean
  ready: Promise<void>
  opening: AbortController
}

/**
 * @description 阅读窗口可承载的标签类型。
 */
export type ReaderTab = PaperReaderTab | ExternalReaderTab

export const shells = new Map<number, BrowserWindow>() // shellId → 窗壳
export const tabs = new Map<string, ReaderTab>() // tabId → 标签
/**
 * @description 每壳页签顺序（拖拽重排的来源；pushTabs 按此输出）。
 */
export const shellOrder = new Map<number, string[]>()
/**
 * @description 每壳的活动标签 = 焦点槽显示的标签（未分屏 = 唯一显示标签）。
 */
export const activeTab = new Map<number, string>() // shellId → tabId
/**
 * @description 每壳分屏状态（null = 未分屏）。
 */
export const splitState = new Map<number, ShellSplit>()

let shellSeq = 0
let tabSeq = 0
/**
 * @description 应用退出门控：置位后窗壳 close 放行（app before-quit 经 setQuitting 写入）。
 */
export const quitState = { quitting: false }
/**
 * @description 壳序号自增。
 */
export function nextShellSeq(): number {
  return ++shellSeq
}
/**
 * @description 标签序号自增。
 */
export function nextTabSeq(): number {
  return ++tabSeq
}

/**
 * @description 向壳窗渲染层发送事件（event + payload 信封；壳不存在或已销毁时静默丢弃）。
 */
export function sendToShell<Event extends string>(shellId: number, event: Event, payload: ReaderTabEventPayload<NoInfer<Event>>): void {
  const win = shells.get(shellId)
  if (win && !win.isDestroyed())
    win.webContents.send('event', { event, payload })
  const overlay = tabOverlays.get(shellId)
  if (overlay && !overlay.webContents.isDestroyed() && (event === TABS_CHANGED_EVENT || event === 'tab-attach-preview' || event === 'tab-drag-finish'))
    overlay.webContents.send('event', { event, payload })
}

/**
 * @description 页签图标推导：论文标签按附件文件名、外部标签按图标标识。
 */
export function tabIconOf(t: ReaderTab): ReaderTabIcon {
  return t.kind === 'paper'
    ? { kind: 'file', fileName: t.fileName }
    : { kind: 'external', id: t.iconId }
}

/**
 * @description 组装并推送该壳的页签列表（顺序按 shellOrder、附分屏组；壳据此渲染页签条）。
 */
export function pushTabs(shellId: number): void {
  const order = shellOrder.get(shellId) ?? []
  const rank = (id: string): number => {
    const i = order.indexOf(id)
    return i < 0
      ? 999
      : i
  }
  const split = splitState.get(shellId) ?? null
  const focusedId = activeTab.get(shellId) ?? ''
  const list = [
    ...tabs.values(),
  ]
    .filter(t => t.shellId === shellId)
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map<ReaderTabItem>(t => ({
      id: t.id,
      title: t.title,
      icon: tabIconOf(t),
      active: focusedId === t.id,
      loading: t.kind === 'external' && t.loading,
      // 壳层按焦点标签定位所属论文（附件弹层等）；LaTeX 工作区标记随行下发供壳排除
      paperId: t.kind === 'paper'
        ? t.paperId
        : undefined,
      latexWorkspace: t.kind === 'paper'
        ? t.latexWorkspace
        : undefined,
    }))
  sendToShell(shellId, TABS_CHANGED_EVENT, {
    overlay: tabOverlays.get(shellId)?.getVisible() ?? false,
    tabs: list,
    // 分屏组：壳渲染层把两槽标签合并渲染为一个页签条目（标题取焦点半，由壳组装）
    split: split
      ? {
          leftId: split.leftId,
          rightId: split.rightId,
          ratio: split.ratio,
          focusedSlot: split.focusedSlot,
        }
      : null,
  })
}

/**
 * @description 页签重排（壳内拖动松手提交）：按给定顺序更新该壳顺序表。
 */
export function reorderTabs(shellId: number, order: string[]): void {
  const valid = new Set(
    [
      ...tabs.values(),
    ].filter(t => t.shellId === shellId).map(t => t.id),
  )
  const next = order.filter(id => valid.has(id))
  // 未覆盖到的标签（理论上不会有）保持末尾，防丢
  for (const id of valid) {
    if (!next.includes(id))
      next.push(id)
  }
  shellOrder.set(shellId, next)
  pushTabs(shellId)
}

/**
 * @description 顺序表维护：追加 / 移除 / 迁移。
 */
export function orderAdd(shellId: number, tabId: string): void {
  const arr = shellOrder.get(shellId) ?? []
  if (!arr.includes(tabId))
    arr.push(tabId)
  shellOrder.set(shellId, arr)
}

/**
 * @description 从壳顺序表移除页签。
 */
export function orderRemove(shellId: number, tabId: string): void {
  shellOrder.set(
    shellId,
    (shellOrder.get(shellId) ?? []).filter(x => x !== tabId),
  )
}
