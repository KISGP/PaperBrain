/**
 * @description 侧边栏导航项（顶部功能区）的顺序与显隐设置解析：默认按内置顺序全部显示。
 */

import { filterKnownIds, readIdOrder } from '@renderer/lib/sidebarOrder'
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import { type View } from '@renderer/store/store'
import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs/provider'
import ByteDance from '@thesvg/react/bytedance'
import Tencent from '@thesvg/react/tencent'

/**
 * @description 侧边栏顶部可配置的导航项。
 */
export type SidebarNavId = 'search' | 'chat' | 'add' | 'list' | 'rss' | 'words' | 'graph' | 'manage' | 'cloud-docs'

/**
 * @description 侧栏与设置目录共用的云文档分组名称。
 */
export const CLOUD_DOCS_LABEL = '云文档'

/**
 * @description 导航项元数据（设置页拖拽列表与 rail 顺序共用的单一事实源）。
 */
export const SIDEBAR_NAV: ReadonlyArray<{ id: SidebarNavId, label: string }> = [
  { id: 'search', label: '搜索论文' },
  { id: 'chat', label: 'Agent 聊天' },
  { id: 'add', label: '添加论文' },
  { id: 'list', label: '论文列表' },
  { id: 'cloud-docs', label: CLOUD_DOCS_LABEL },
  { id: 'rss', label: 'RSS 订阅' },
  { id: 'words', label: '词句收藏' },
  { id: 'graph', label: '图谱' },
  { id: 'manage', label: '库管理' },
]

/**
 * @description 云文档折叠列表中的服务入口。
 */
export const CLOUD_DOCS_NAV = [
  { id: CLOUD_DOCS_PROVIDER.feishu, label: '飞书', icon: ByteDance },
  { id: CLOUD_DOCS_PROVIDER.tencent, label: '腾讯', icon: Tencent },
  { id: CLOUD_DOCS_PROVIDER.google, label: 'Google Docs', icon: './assets/google_cloud.png' },
] as const satisfies ReadonlyArray<{ id: View, label: string, icon: SvgIconSource }>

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
 * @description 查找当前视图所属的侧栏导航项，云文档服务归入同一项。
 */
export function sidebarNavIdForView(view: View): SidebarNavId | undefined {
  if (CLOUD_DOCS_NAV.some(item => item.id === view))
    return 'cloud-docs'
  return SIDEBAR_NAV.find(item => item.id === view)?.id
}
