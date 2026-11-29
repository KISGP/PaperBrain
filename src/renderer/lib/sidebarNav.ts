// 侧边栏导航项（顶部功能区）的顺序与显隐设置解析：默认按内置顺序全部显示。
import type { View } from '@/store/store'
import { filterKnownIds, readIdOrder } from '@/lib/sidebarOrder'

/**
 * @description 侧边栏顶部可配置的导航视图。
 */
export type SidebarNavId = 'search' | 'chat' | 'add' | 'list' | 'rss' | 'words' | 'graph'

/**
 * @description 导航项元数据（设置页拖拽列表与 rail 顺序共用的单一事实源）。
 */
export const SIDEBAR_NAV: ReadonlyArray<{ id: SidebarNavId, label: string }> = [
  { id: 'search', label: '搜索论文' },
  { id: 'chat', label: 'Agent 聊天' },
  { id: 'add', label: '添加论文' },
  { id: 'list', label: '论文列表' },
  { id: 'rss', label: 'RSS 订阅' },
  { id: 'words', label: '词句收藏' },
  { id: 'graph', label: '图谱' },
]

const DEFAULT_ORDER: SidebarNavId[] = SIDEBAR_NAV.map(n => n.id)
const KNOWN = new Set<SidebarNavId>(DEFAULT_ORDER)

/**
 * @description 解析 sidebarNavOrder 设置值：过滤未知 id、去重，并补齐缺失项（保证每个导航项都可配置）。
 * @param value 设置中的原始值。
 * @returns 合法且完整的导航项顺序。
 */
export function readSidebarNavOrder(value: unknown): SidebarNavId[] {
  return readIdOrder(value, DEFAULT_ORDER, KNOWN)
}

/**
 * @description 解析 hiddenNav 设置值：仅保留已知导航项 id 并去重。
 * @param value 设置中的原始值。
 * @returns 被隐藏的导航项 id 列表。
 */
export function readHiddenNav(value: unknown): SidebarNavId[] {
  return filterKnownIds(value, KNOWN)
}

/**
 * @description 判断某视图是否为可配置的侧边栏导航项。
 * @param v 视图 id。
 * @returns 是导航项时返回 true 并收窄类型。
 */
export function isSidebarNavId(v: View): v is SidebarNavId {
  return KNOWN.has(v as SidebarNavId)
}
