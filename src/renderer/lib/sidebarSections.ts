/**
 * @description 侧边栏区块（分组 / 标签 / 最近访问）的顺序与显隐设置解析。
 */

import { readIdOrder } from '@renderer/lib/sidebarOrder'

export type SidebarSectionId = 'groups' | 'tags' | 'recent'

/**
 * @description 区块元数据（设置页拖拽列表与 rail 顺序共用的单一事实源）。
 */
export const SIDEBAR_SECTIONS: ReadonlyArray<{ id: SidebarSectionId, label: string }> = [
  { id: 'groups', label: '分组' },
  { id: 'tags', label: '标签' },
  { id: 'recent', label: '最近访问' },
]

const DEFAULT_ORDER: SidebarSectionId[] = ['groups', 'tags', 'recent']

/**
 * @description 解析 sidebarOrder 设置值：过滤未知 id、去重，并补齐缺失的区块。
 */
export function readSidebarOrder(value: unknown): SidebarSectionId[] {
  return readIdOrder(value, DEFAULT_ORDER, new Set<SidebarSectionId>(DEFAULT_ORDER))
}
