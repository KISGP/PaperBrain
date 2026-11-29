import type { SidebarNavId } from '@/lib/sidebarNav'
import type { SidebarSectionId } from '@/lib/sidebarSections'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookMarked,
  FilePlus2,
  GraphStar,
  LayoutList,
  Menu,
  MessagesSquare,
  Rss as RssIcon,
  Search as SearchIcon,
  Settings as SettingsIcon,
} from 'lucide-react'
import React, { useCallback, useEffect, useMemo } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { saveSetting } from '@/lib/settings'
import {
  isSidebarNavId,
  readHiddenNav,
  readSidebarNavOrder,
  SIDEBAR_NAV,

} from '@/lib/sidebarNav'
import { readSidebarOrder } from '@/lib/sidebarSections'
import { MENU_PANEL_CLS, menuItemCls } from '@/styles/menu'
import GroupsSection from './GroupsSection'
import { RailProgressBadge, RailProgressSection } from './RailProgress'
import TagsSection from './TagsSection'

const MemoizedGroupsSection = React.memo(GroupsSection)

/**
 * @description 导航项图标：顺序与标签的单一事实源在 lib/sidebarNav，此处只补图标。
 */
const NAV_ICON: Record<SidebarNavId, React.ElementType> = {
  search: SearchIcon,
  chat: MessagesSquare,
  add: FilePlus2,
  list: LayoutList,
  rss: RssIcon,
  words: BookMarked,
  graph: GraphStar,
}

/**
 * @description 导航项标签查找表（与 SIDEBAR_NAV 同源）。
 */
const NAV_LABEL = Object.fromEntries(SIDEBAR_NAV.map(n => [n.id, n.label])) as Record<
  SidebarNavId,
  string
>

function labelCls(open: boolean) {
  return `min-w-0 flex-1 truncate text-left transition-opacity duration-150 ${
    open ? 'pl-1 pr-2 opacity-100' : 'pl-0 pr-0 opacity-0'
  }`
}

// justify-start 与 gap-0 必须显式声明：tailwind-merge 只清理 className 中成对出现的类，
// 缺席时 Button 基础变体的 justify-center 与 gap-1.5 会残留——收起态行内容
// （图标槽 2rem + 间隙 0.375rem）超出 2rem 行宽，justify-center 把溢出向两侧均摊，
// 图标随槽左移半间隙，视觉上不在 pill 中间。
function rowCls(on: boolean) {
  return `flex h-[2.125rem] w-full cursor-pointer items-center justify-start gap-0 overflow-hidden whitespace-nowrap rounded-md border-0 bg-transparent p-0 text-base text-muted transition-colors hover:bg-hover hover:text-text active:bg-active ${
    on ? 'bg-selected text-text' : ''
  }`
}

/**
 * @description 左侧导航轨道；支持右键隐藏导航项和内容区块，沉浸布局在轨道顶部显示菜单和品牌标识。
 * 导航按钮保留固定图标槽，展开或收起时只淡入淡出文案。
 */
export default function Rail() {
  const queryClient = useQueryClient()
  const {
    view,
    setView,
    settings,
    toggleSettings,
    sideOpen,
    setSideOpen,
    groups,
    groupCounts: groupCountRecord,
    activeGroupId,
    openGroup,
    addGroup,
    renameGroup,
    deleteGroup,
    reorderGroups,
    previewGroupsOrder,
    groupsCollapsed,
    toggleGroupsCollapsed,
    railProgressCollapsed,
    toggleRailProgressCollapsed,
  } = useApp()
  const hideLogo = settings.hideAppLogo === true
  const visibleSections = readSidebarOrder(settings.sidebarOrder).filter(id =>
    id === 'groups'
      ? settings.showGroups !== false
      : settings.showTags !== false,
  )
  const navOrder = useMemo(
    () => readSidebarNavOrder(settings.sidebarNavOrder),
    [settings.sidebarNavOrder],
  )
  const hiddenNav = useMemo(() => readHiddenNav(settings.hiddenNav), [settings.hiddenNav])
  const visibleNav = useMemo(
    () => navOrder.filter(id => !hiddenNav.includes(id)),
    [navOrder, hiddenNav],
  )

  // 当前视图若指向被隐藏的导航项，落到第一个仍可见的导航项
  useEffect(() => {
    if (!visibleNav.length)
      return
    if (isSidebarNavId(view) && hiddenNav.includes(view)) {
      setView(visibleNav[0])
    }
  }, [view, visibleNav, hiddenNav, setView])

  /* RSS 未读总数：源清单已含各源未读数，仅计启用源（停用源视为已关闭），求和即角标值 */
  const rssFeedsQuery = useQuery({
    queryKey: ['rss-feeds'],
    queryFn: () => window.api.rssListFeeds(),
  })
  const rssUnread = (rssFeedsQuery.data?.feeds ?? [])
    .filter(f => f.enabled)
    .reduce((s, f) => s + (f.unreadCount ?? 0), 0)

  /* 分组成员计数：随字典载荷下发（主进程聚合），进出组/删论文后由字典事件刷新 */
  const groupCounts = useMemo(
    () => new Map(Object.entries(groupCountRecord)),
    [groupCountRecord],
  )
  const onExpandGroupRail = useCallback(() => {
    setSideOpen(true)
    if (groupsCollapsed)
      toggleGroupsCollapsed()
  }, [groupsCollapsed, setSideOpen, toggleGroupsCollapsed])
  const hideNavItem = useCallback((id: SidebarNavId) => {
    const next = [
      ...hiddenNav.filter(item => item !== id),
      id,
    ]
    if (!navOrder.some(item => !next.includes(item))) {
      toast('至少保留一个导航项')
      return
    }
    void saveSetting({ hiddenNav: next }).then((ok) => {
      if (ok) {
        void queryClient.invalidateQueries({
          queryKey: ['config'],
        })
      }
    })
  }, [hiddenNav, navOrder, queryClient])
  const hideSection = useCallback((id: SidebarSectionId) => {
    void saveSetting(id === 'groups'
      ? { showGroups: false }
      : { showTags: false }).then((ok) => {
      if (ok) {
        void queryClient.invalidateQueries({
          queryKey: ['config'],
        })
      }
    })
  }, [queryClient])
  const hideGroupsSection = useCallback(() => hideSection('groups'), [hideSection])
  const hideTagsSection = useCallback(() => hideSection('tags'), [hideSection])

  return (
    <aside
      className="relative z-[2] flex h-full w-full flex-col items-stretch overflow-hidden bg-win pb-[0.625rem]"
      aria-label="侧栏"
      onContextMenu={(event) => {
        if (event.defaultPrevented)
          return
        const target = event.target
        if (target instanceof Element && target.closest('input, textarea, [contenteditable=\'true\']'))
          return
        event.preventDefault()
      }}
    >
      <div className="flex h-11 flex-none items-center gap-1.5 px-2">
        <div className="flex w-8 flex-none items-center justify-center">
          <Button
            variant="ghost"
            type="button"
            className="flex h-[1.875rem] w-[1.875rem] flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors hover:bg-hover hover:text-text"
            aria-label={sideOpen ? '收起侧栏' : '展开侧栏'}
            aria-pressed={sideOpen}
            title={sideOpen ? '收起侧栏' : '展开侧栏'}
            onClick={() => setSideOpen(v => !v)}
          >
            <Menu size={16} />
          </Button>
        </div>
        {!hideLogo && sideOpen
          ? (
              <div className="flex min-w-0 items-center gap-[0.4375rem] whitespace-nowrap text-base font-semibold text-text">
                <img
                  className="block h-5 w-5 flex-none rounded-md object-contain"
                  src="assets/logo.png"
                  alt=""
                />
                <span className="truncate">PaperBrain</span>
              </div>
            )
          : null}
      </div>

      {/* 导航区 */}
      <nav className="flex flex-col gap-0.5 px-2" aria-label="功能">
        {visibleNav.map((key) => {
          const ViewIcon = NAV_ICON[key]
          const label = NAV_LABEL[key]
          const on = view === key
          return (
            <ContextMenu.Root key={key}>
              <ContextMenu.Trigger asChild>
                <Button
                  variant="ghost"
                  type="button"
                  className={rowCls(on)}
                  aria-label={label}
                  aria-pressed={on}
                  title={label}
                  onClick={() => setView(key)}
                >
                  <span className="flex h-full w-8 flex-none items-center justify-center">
                    <ViewIcon size={17} className="shrink-0" />
                  </span>
                  <span className={labelCls(sideOpen)}>{label}</span>
                  {key === 'rss' && sideOpen && rssUnread > 0
                    ? (
                        <span className="ml-auto mr-1 flex h-4 min-w-4 flex-none items-center justify-center rounded-full bg-accent px-1 text-2xs leading-none text-white">
                          {rssUnread > 99
                            ? '99+'
                            : rssUnread}
                        </span>
                      )
                    : null}
                </Button>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content className={MENU_PANEL_CLS}>
                  <ContextMenu.Item className={menuItemCls(false)} onSelect={() => hideNavItem(key)}>
                    隐藏
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          )
        })}
      </nav>

      <div className="mx-3 my-1.5 flex-none border-t border-hairline" />

      {/* 侧边栏区块：固定高度区域按显示区块等分；只显示一个时占满，各自内部滚动 */}
      <div className="flex min-h-0 flex-1 flex-col">
        {visibleSections.map(id => (
          <React.Fragment key={id}>
            {id === 'groups'
              ? (
                  <MemoizedGroupsSection
                    groups={groups}
                    groupCounts={groupCounts}
                    view={view}
                    activeGroupId={activeGroupId}
                    sideOpen={sideOpen}
                    groupsCollapsed={groupsCollapsed}
                    onHide={hideGroupsSection}
                    onExpandRail={onExpandGroupRail}
                    onToggleCollapsed={toggleGroupsCollapsed}
                    openGroup={openGroup}
                    addGroup={addGroup}
                    renameGroup={renameGroup}
                    deleteGroup={deleteGroup}
                    reorderGroups={reorderGroups}
                    previewGroupsOrder={previewGroupsOrder}
                  />
                )
              : (
                  <TagsSection sideOpen={sideOpen} onHide={hideTagsSection} />
                )}
          </React.Fragment>
        ))}
      </div>

      {/* 进度任务区（下载+翻译统一）：有任务时出现在分组区下（展开态折叠列表 / 收起态由 Badge 承担） */}
      <RailProgressSection
        sideOpen={sideOpen}
        collapsed={railProgressCollapsed}
        onToggleCollapsed={toggleRailProgressCollapsed}
        allowMultipleExpanded={settings.listMultiExpand !== false}
      />

      <div className="mx-3 mb-1.5 flex-none border-t border-hairline" />

      {/* 底部动作区 */}
      <div className="px-2">
        {!sideOpen
          ? (
              <RailProgressBadge allowMultipleExpanded={settings.listMultiExpand !== false} />
            )
          : null}
        <Button
          variant="ghost"
          type="button"
          className={rowCls(view === 'settings')}
          aria-label="设置"
          aria-pressed={view === 'settings'}
          title="设置"
          onClick={toggleSettings}
        >
          <span className="flex h-full w-8 flex-none items-center justify-center">
            <SettingsIcon size={17} className="shrink-0" />
          </span>
          <span className={labelCls(sideOpen)}>设置</span>
        </Button>
      </div>
    </aside>
  )
}
