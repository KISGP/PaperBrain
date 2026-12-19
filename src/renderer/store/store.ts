/**
 * @description 全局 UI 状态（Zustand）——只承载「视图/交互」这类轻量状态；
 * 论文数据等服务器状态由 TanStack Query 管理（见 app/useApp.ts）。
 */

import { create } from 'zustand'

export type View
  = | 'search'
    | 'graph'
    | 'list'
    | 'settings'
    | 'add'
    | 'group'
    | 'tag'
    | 'words'
    | 'rss'
    | 'chat'
    | 'feishu-docs'
    | 'tencent-docs'
    | 'google-docs'
    | 'manage'

/**
 * @description 检索页的活动标签。
 */
export type SearchTab = 'local' | 'net'

/**
 * @description 判断是否为详情栏可出现的「论文类」视图。
 * @param v 当前视图。
 * @returns 图谱、列表、分组、标签视图返回 true；搜索/设置/添加视图返回 false。
 */
export function isPaperView(v: View): boolean {
  return v === 'graph' || v === 'list' || v === 'group' || v === 'tag'
}

type BoolUpdater = boolean | ((prev: boolean) => boolean)
function resolve(v: BoolUpdater, prev: boolean) {
  return typeof v === 'function'
    ? v(prev)
    : v
}

const INSPECTOR_OPEN_KEY = 'pb:inspectorOpen'

/**
 * @description 读取详情栏开合偏好。
 * @returns 偏好值；无记录或存储不可用时默认展开。
 */
function readInspectorOpen(): boolean {
  try {
    const v = localStorage.getItem(INSPECTOR_OPEN_KEY)
    return v == null
      ? true
      : v === '1'
  }
  catch {
    return true
  }
}

export interface UiState {
  selId: string | null
  q: string
  view: View
  lastView: View
  // 检索页在当前会话中的活动标签。
  searchTab: SearchTab
  popOpen: boolean
  sideOpen: boolean
  /** 右侧论文详情栏是否展开（顶栏开关与详情栏内关闭钮控制；localStorage 持久化，默认开） */
  inspectorOpen: boolean
  /** 图谱设置弹窗是否打开（仅会话态，不落库） */
  graphSettingsOpen: boolean
  /** 分组区块是否整体收起（rail 内，仅 UI 态，不落库） */
  groupsCollapsed: boolean
  /** 进度区块（下载+翻译统一任务列表）是否收起（rail 内，仅 UI 态，不落库） */
  railProgressCollapsed: boolean
  // 当前会话内从项目进度栏关闭的失败项。
  railProgressDismissed: Set<string>
  // 论文列表当前展开附件的论文 id 集合（列表视图状态，与 selId 同层）。
  expandedIds: Set<string>
  /** 分组视图当前展示的分组 id（view === "group" 时有效） */
  activeGroupId: string | null
  /** 标签视图当前展示的标签 id（view === "tag" 时有效） */
  activeTagId: string | null
  /** 标签区块是否整体收起（rail 内，仅 UI 态，不落库） */
  tagsCollapsed: boolean
  /** 最近访问区块是否整体收起（rail 内，仅 UI 态，不落库） */
  recentCollapsed: boolean
  /** 标签树已展开的节点 id 集合（会话内记忆，重启回到只显示顶级） */
  tagExpanded: Set<string>
  /** 待消费的论文跳转请求（检索页点论文→列表定位；seq 递增使同论文连续跳转也触发）。 */
  paperJump: { id: string, seq: number } | null

  /** 设置选中论文但不展开附件列表（键盘浏览、卡片行等非激活场景；行激活走 activatePaper/togglePaperRow）。 */
  setSelId: (v: string | null) => void
  setQ: (v: string) => void
  setView: (v: View) => void
  setSearchTab: (tab: SearchTab) => void
  /** 打开分组视图：同时置 view 与 activeGroupId */
  openGroup: (groupId: string) => void
  /** 打开标签视图：同时置 view 与 activeTagId */
  openTag: (tagId: string) => void
  toggleSettings: () => void
  setPopOpen: (v: BoolUpdater) => void
  setSideOpen: (v: BoolUpdater) => void
  /** 设置详情栏开合并持久化偏好 */
  setInspectorOpen: (v: BoolUpdater) => void
  /** 打开/关闭图谱设置弹窗 */
  setGraphSettingsOpen: (v: boolean) => void
  toggleGroupsCollapsed: () => void
  toggleTagsCollapsed: () => void
  toggleRecentCollapsed: () => void
  /** 切换标签树单个节点的展开态 */
  toggleTagExpanded: (tagId: string) => void
  toggleRailProgressCollapsed: () => void
  /** 关闭项目进度栏中的失败项。 */
  dismissRailProgressRow: (key: string) => void
  /** 移除已不再失败的进度项关闭记录。 */
  pruneRailProgressDismissals: (activeFailureKeys: readonly string[]) => void
  /** 激活论文行：选中并确保附件列表展开；多行模式保留其他已展开行，单行模式替换为该行。 */
  activatePaper: (id: string, allowMultiple: boolean) => void
  /** 停用论文行：取消选中（仅当其为当前选中）并收起其附件列表。 */
  deactivatePaper: (id: string) => void
  /** 切换论文行激活态：选中且附件已展开才停用；详情栏隐藏时点击已展开非选中行仅收起不动选中，否则激活。 */
  togglePaperRow: (id: string, allowMultiple: boolean) => void
  /** 清空行激活态：取消选中并收起全部附件列表。 */
  clearPaperRows: () => void
  /** 登记论文跳转请求：列表视图消费后滚动定位到该行。 */
  requestPaperJump: (id: string) => void
  /** 消费跳转请求（滚动完成或定位失败后清除，防止数据变化后重复跳转）。 */
  clearPaperJump: () => void
}

/**
 * @description 全局 UI 状态（选中条目、视图路由、面板开合与跨域偏好）。
 */
export const useUiStore = create<UiState>((set, get) => ({
  selId: null,
  q: '',
  view: 'search',
  lastView: 'search',
  searchTab: 'net',
  popOpen: false,
  sideOpen: false,
  inspectorOpen: readInspectorOpen(),
  graphSettingsOpen: false,
  groupsCollapsed: false,
  railProgressCollapsed: false,
  railProgressDismissed: new Set<string>(),
  expandedIds: new Set<string>(),
  activeGroupId: null,
  activeTagId: null,
  tagsCollapsed: false,
  recentCollapsed: false,
  tagExpanded: new Set<string>(),

  setSelId: v => set({ selId: v }),
  setQ: v => set({ q: v }),
  setSearchTab: searchTab => set({ searchTab }),
  paperJump: null,
  requestPaperJump: id =>
    set(s => ({
      paperJump: { id, seq: (s.paperJump?.seq ?? 0) + 1 },
    })),
  clearPaperJump: () => set({ paperJump: null }),

  // 设置作为独立整页视图：进入时记住上次视图，齿轮再点返回；离开列表语境即复位行激活态
  setView: (v) => {
    if (v === 'settings') {
      const cur = get().view
      set({
        lastView: cur === 'settings'
          ? get().lastView
          : cur,
        selId: null,
        view: 'settings',
        expandedIds: new Set<string>(),
      })
    }
    else {
      set({ view: v })
    }
  },
  openGroup: groupId => set({
    view: 'group',
    activeGroupId: groupId,
    selId: null,
    expandedIds: new Set<string>(),
  }),
  openTag: tagId => set({
    view: 'tag',
    activeTagId: tagId,
    selId: null,
    expandedIds: new Set<string>(),
  }),
  toggleSettings: () => {
    const { view, lastView } = get()
    if (view === 'settings') {
      set({ view: lastView || 'search' })
    }
    else {
      set({
        lastView: view,
        selId: null,
        view: 'settings',
        expandedIds: new Set<string>(),
      })
    }
  },

  setPopOpen: v => set(s => ({
    popOpen: resolve(v, s.popOpen),
  })),
  setSideOpen: v => set(s => ({
    sideOpen: resolve(v, s.sideOpen),
  })),
  setGraphSettingsOpen: v => set({ graphSettingsOpen: v }),
  setInspectorOpen: v =>
    set((s) => {
      const inspectorOpen = resolve(v, s.inspectorOpen)
      try {
        localStorage.setItem(INSPECTOR_OPEN_KEY, inspectorOpen ? '1' : '0')
      }
      catch {
        /* 存储不可用时仅保留会话内状态 */
      }
      return { inspectorOpen }
    }),
  toggleGroupsCollapsed: () => set(s => ({ groupsCollapsed: !s.groupsCollapsed })),
  toggleTagsCollapsed: () => set(s => ({ tagsCollapsed: !s.tagsCollapsed })),
  toggleRecentCollapsed: () => set(s => ({ recentCollapsed: !s.recentCollapsed })),
  toggleTagExpanded: tagId =>
    set((s) => {
      const next = new Set(s.tagExpanded)
      if (next.has(tagId))
        next.delete(tagId)
      else next.add(tagId)
      return { tagExpanded: next }
    }),
  toggleRailProgressCollapsed: () =>
    set(s => ({ railProgressCollapsed: !s.railProgressCollapsed })),
  dismissRailProgressRow: key =>
    set((s) => {
      if (s.railProgressDismissed.has(key))
        return s
      const railProgressDismissed = new Set(s.railProgressDismissed)
      railProgressDismissed.add(key)
      return { railProgressDismissed }
    }),
  pruneRailProgressDismissals: activeFailureKeys =>
    set((s) => {
      const activeKeys = new Set(activeFailureKeys)
      const railProgressDismissed = new Set(
        [...s.railProgressDismissed].filter(key => activeKeys.has(key)),
      )
      return railProgressDismissed.size === s.railProgressDismissed.size
        ? s
        : { railProgressDismissed }
    }),
  activatePaper: (id, allowMultiple) =>
    set((s) => {
      if (s.selId === id && s.expandedIds.has(id))
        return s
      return {
        selId: id,
        expandedIds: allowMultiple
          ? new Set([...s.expandedIds, id])
          : new Set([id]),
      }
    }),
  deactivatePaper: id =>
    set((s) => {
      if (s.selId !== id && !s.expandedIds.has(id))
        return s
      const expandedIds = new Set(s.expandedIds)
      expandedIds.delete(id)
      return {
        selId: s.selId === id
          ? null
          : s.selId,
        expandedIds,
      }
    }),
  togglePaperRow: (id, allowMultiple) => {
    const s = get()
    // 详情栏隐藏时点击已展开非选中行没有重定向详情的语义，直接收起且不动选中；详情栏打开时维持先选中再点收起
    if (s.expandedIds.has(id) && (s.selId === id || !s.inspectorOpen))
      get().deactivatePaper(id)
    else get().activatePaper(id, allowMultiple)
  },
  clearPaperRows: () =>
    set(s =>
      s.selId === null && !s.expandedIds.size
        ? s
        : {
            selId: null,
            expandedIds: new Set<string>(),
          },
    ),
}))
