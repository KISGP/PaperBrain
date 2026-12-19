import * as ContextMenu from '@radix-ui/react-context-menu'
import GroupsSection from '@renderer/app/components/GroupsSection'
import { RailProgressBadge, RailProgressSection } from '@renderer/app/components/RailProgress'
import RecentSection from '@renderer/app/components/RecentSection'
import TagsSection from '@renderer/app/components/TagsSection'
import { useApp } from '@renderer/app/hooks/useApp'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import BrandLogo from '@renderer/components/ui/logo'
import { useCloudDocsConnections } from '@renderer/features/cloud-docs/useCloudDocsConnections'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { type CLOUD_DOCS_NAV, readHiddenNav, readSidebarNavOrder, SIDEBAR_NAV, type SidebarNavId, sidebarNavIdForView } from '@renderer/lib/sidebarNav'
import { readSidebarOrder, type SidebarSectionId } from '@renderer/lib/sidebarSections'
import { useUiStore, type View } from '@renderer/store/store'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/styles/menu'
import { isCloudDocsProvider } from '@shared/cloudDocs/provider'
import { normalizeSidebarRecentLimit } from '@shared/lib/settingsMeta'
import { useQuery } from '@tanstack/react-query'
import {
  BookMarked,
  ChevronDown,
  ChevronRight,
  Cloud,
  DatabaseCog,
  FilePlus2,
  GraphStar,
  Library,
  MessagesSquare,
  Rss as RssIcon,
  Search as SearchIcon,
  Settings as SettingsIcon,
} from 'lucide-react'
import { Popover } from 'radix-ui'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const MemoizedGroupsSection = React.memo(GroupsSection)

/**
 * @description 导航项图标：顺序与标签的单一事实源在 lib/sidebarNav，此处只补图标。
 */
const NAV_ICON: Record<SidebarNavId, React.ElementType> = {
  'search': SearchIcon,
  'chat': MessagesSquare,
  'add': FilePlus2,
  'list': Library,
  'cloud-docs': Cloud,
  'rss': RssIcon,
  'words': BookMarked,
  'graph': GraphStar,
  'manage': DatabaseCog,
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

function CollapsedCloudDocsMenu({ providers, view, active, onSelect }: {
  providers: ReadonlyArray<(typeof CLOUD_DOCS_NAV)[number]>
  view: View
  active: boolean
  onSelect: (view: View) => void
}) {
  const [open, setOpen] = useState(false)
  const hoverOpenRef = useRef(false)
  const closeTimerRef = useRef(0)
  const menuRef = useRef<HTMLDivElement>(null)
  const label = NAV_LABEL['cloud-docs']

  useEffect(() => () => window.clearTimeout(closeTimerRef.current), [])

  function changeOpen(next: boolean) {
    window.clearTimeout(closeTimerRef.current)
    if (next)
      hoverOpenRef.current = false
    setOpen(next)
  }

  function handlePointerLeave(event: React.PointerEvent) {
    if (event.pointerType !== 'mouse' || !hoverOpenRef.current)
      return
    window.clearTimeout(closeTimerRef.current)
    // 容许指针跨过触发按钮与菜单之间的间隙。
    closeTimerRef.current = window.setTimeout(setOpen, 180, false)
  }

  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
        <ContextMenu.Trigger asChild>
          <Button
            variant="ghost"
            type="button"
            className={rowCls(active)}
            aria-label={label}
            title={label}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'mouse')
                return
              window.clearTimeout(closeTimerRef.current)
              if (!open) {
                hoverOpenRef.current = true
                setOpen(true)
              }
            }}
            onPointerLeave={handlePointerLeave}
            onClick={(event) => {
              if (open && hoverOpenRef.current && event.detail > 0)
                event.preventDefault()
            }}
            onKeyDown={(event) => {
              if (open && hoverOpenRef.current && ['Enter', ' ', 'ArrowDown'].includes(event.key)) {
                event.preventDefault()
                changeOpen(true)
                menuRef.current?.querySelector('button')?.focus({ preventScroll: true })
              }
              else if (!open && event.key === 'ArrowDown') {
                event.preventDefault()
                changeOpen(true)
              }
            }}
            onContextMenu={() => changeOpen(false)}
          >
            <span className="flex h-full w-8 flex-none items-center justify-center">
              <Cloud size={17} className="shrink-0" aria-hidden="true" />
            </span>
          </Button>
        </ContextMenu.Trigger>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={menuRef}
          side="right"
          align="center"
          sideOffset={8}
          collisionPadding={8}
          aria-label={label}
          className={cn(MENU_PANEL_CLS, 'transition-[opacity,translate] duration-150 ease-out starting:-translate-x-1 starting:opacity-0')}
          onPointerEnter={() => window.clearTimeout(closeTimerRef.current)}
          onPointerLeave={handlePointerLeave}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
              return
            event.preventDefault()
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
            const current = buttons.findIndex(button => button === event.target)
            const step = event.key === 'ArrowDown'
              ? 1
              : -1
            buttons[(current + step + buttons.length) % buttons.length]?.focus({ preventScroll: true })
          }}
          onOpenAutoFocus={(event) => {
            if (hoverOpenRef.current)
              event.preventDefault()
          }}
          onCloseAutoFocus={(event) => {
            if (hoverOpenRef.current)
              event.preventDefault()
          }}
        >
          {providers.map(({ id, label: serviceLabel, icon }) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              className={cn(menuItemCls(view === id), 'h-auto justify-start focus-visible:bg-hover focus-visible:text-text')}
              aria-current={view === id
                ? 'page'
                : undefined}
              onClick={() => {
                onSelect(id)
                changeOpen(false)
              }}
            >
              <BrandIcon source={icon} className="size-4 shrink-0 object-contain" />
              {serviceLabel}
            </Button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/**
 * @description 左侧导航轨道；支持右键隐藏导航项和内容区块，沉浸布局在轨道顶部显示菜单和品牌标识。
 * 导航按钮保留固定图标槽，展开或收起时只淡入淡出文案。
 */
export default function Rail() {
  const view = useUiStore(state => state.view)
  const sideOpen = useUiStore(state => state.sideOpen)
  const activeGroupId = useUiStore(state => state.activeGroupId)
  const groupsCollapsed = useUiStore(state => state.groupsCollapsed)
  const railProgressCollapsed = useUiStore(state => state.railProgressCollapsed)
  const { setView, settings, toggleSettings, setSideOpen, groups, groupCounts: groupCountRecord, openGroup, addGroup, renameGroup, deleteGroup, reorderGroups, previewGroupsOrder, toggleGroupsCollapsed, toggleRailProgressCollapsed } = useApp()
  const cloudDocsId = useId()
  const [cloudDocsOpen, setCloudDocsOpen] = useState(true)
  const showCloudDocs = sideOpen && cloudDocsOpen
  const activeNav = sidebarNavIdForView(view)
  const visibleSections = readSidebarOrder(settings.sidebarOrder).filter(id =>
    id === 'groups'
      ? settings.showGroups !== false
      : id === 'tags'
        ? settings.showTags !== false
        : settings.showRecent !== false,
  )
  const recentLimit = normalizeSidebarRecentLimit(settings.sidebarRecentLimit)
  const navOrder = useMemo(
    () => readSidebarNavOrder(settings.sidebarNavOrder),
    [settings.sidebarNavOrder],
  )
  const hiddenNav = useMemo(() => readHiddenNav(settings.hiddenNav), [settings.hiddenNav])
  const { connections: cloudDocsConnected, connectedProviders: visibleCloudDocs } = useCloudDocsConnections()
  const firstCloudDocsView = visibleCloudDocs[0]?.id
  const hasConnectedCloudDocs = visibleCloudDocs.length > 0
  const currentCloudDocsDisconnected = isCloudDocsProvider(view) && cloudDocsConnected[view] === false
  const visibleNav = useMemo(
    () => navOrder.filter(id => !hiddenNav.includes(id) && (id !== 'cloud-docs' || hasConnectedCloudDocs)),
    [navOrder, hiddenNav, hasConnectedCloudDocs],
  )

  // 当前入口被隐藏或服务已确认断开时，切换到可用视图。
  useEffect(() => {
    if (!currentCloudDocsDisconnected && (!activeNav || !hiddenNav.includes(activeNav)))
      return
    const first = visibleNav[0]
    const fallbackView = first === 'cloud-docs'
      ? firstCloudDocsView
      : first
    if (fallbackView)
      setView(fallbackView)
    else if (currentCloudDocsDisconnected)
      setView('search')
  }, [
    activeNav,
    currentCloudDocsDisconnected,
    firstCloudDocsView,
    hiddenNav,
    setView,
    visibleNav,
  ])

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
    void saveSetting({ hiddenNav: next })
  }, [hiddenNav, navOrder])
  const hideSection = useCallback((id: SidebarSectionId) => {
    void saveSetting(id === 'groups'
      ? { showGroups: false }
      : id === 'tags'
        ? { showTags: false }
        : { showRecent: false })
  }, [])
  const hideGroupsSection = useCallback(() => hideSection('groups'), [hideSection])
  const hideTagsSection = useCallback(() => hideSection('tags'), [hideSection])
  const hideRecentSection = useCallback(() => hideSection('recent'), [hideSection])

  return (
    <aside
      className="relative z-2 flex size-full flex-col items-stretch overflow-hidden bg-win pb-2.5"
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
            className="flex size-pane-label flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted transition-colors hover:bg-hover hover:text-text"
            aria-label={sideOpen ? '收起侧栏' : '展开侧栏'}
            aria-pressed={sideOpen}
            title={sideOpen ? '收起侧栏' : '展开侧栏'}
            onClick={() => setSideOpen(v => !v)}
          >
            <BrandLogo className="block size-5.5! flex-none transition-transform duration-150 ease-out group-hover/button:scale-105 group-active/button:scale-95" />
          </Button>
        </div>
        {sideOpen
          ? (
              <div className="flex min-w-0 items-center text-base font-semibold whitespace-nowrap text-text">
                <span className="truncate">PaperBrain</span>
              </div>
            )
          : null}
      </div>

      {/* 导航区 */}
      <nav className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2" aria-label="功能">
        {visibleNav.map((key) => {
          const ViewIcon = NAV_ICON[key]
          const label = NAV_LABEL[key]
          const isCloudDocs = key === 'cloud-docs'
          const on = activeNav === key && (!isCloudDocs || !showCloudDocs)
          const CloudChevron = showCloudDocs ? ChevronDown : ChevronRight
          const hideMenu = (
            <ContextMenu.Portal>
              <ContextMenu.Content className={MENU_PANEL_CLS}>
                <ContextMenu.Item className={menuItemCls(false)} onSelect={() => hideNavItem(key)}>
                  隐藏
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Portal>
          )
          if (isCloudDocs && !sideOpen) {
            return (
              <ContextMenu.Root key={key}>
                <CollapsedCloudDocsMenu providers={visibleCloudDocs} view={view} active={on} onSelect={setView} />
                {hideMenu}
              </ContextMenu.Root>
            )
          }

          return (
            <React.Fragment key={key}>
              <ContextMenu.Root>
                <ContextMenu.Trigger asChild>
                  <Button
                    variant="ghost"
                    type="button"
                    className={rowCls(on)}
                    aria-label={label}
                    aria-pressed={isCloudDocs ? undefined : on}
                    aria-expanded={isCloudDocs ? showCloudDocs : undefined}
                    aria-controls={isCloudDocs ? cloudDocsId : undefined}
                    title={label}
                    onClick={() => {
                      if (key === 'cloud-docs')
                        setCloudDocsOpen(open => !open)
                      else
                        setView(key)
                    }}
                  >
                    <span className="flex h-full w-8 flex-none items-center justify-center">
                      <ViewIcon size={17} className="shrink-0" />
                    </span>
                    <span className={labelCls(sideOpen)}>{label}</span>
                    {isCloudDocs && sideOpen
                      ? <CloudChevron size={14} className="mr-2 shrink-0" aria-hidden="true" />
                      : null}
                    {key === 'rss' && sideOpen && rssUnread > 0
                      ? (
                          <span className="mr-1 ml-auto flex h-4 min-w-4 flex-none items-center justify-center rounded-full bg-accent px-1 text-2xs leading-none text-white">
                            {rssUnread > 99
                              ? '99+'
                              : rssUnread}
                          </span>
                        )
                      : null}
                  </Button>
                </ContextMenu.Trigger>
                {hideMenu}
              </ContextMenu.Root>
              {isCloudDocs
                ? (
                    <div id={cloudDocsId} hidden={!showCloudDocs}>
                      <ul className="space-y-0.5">
                        {visibleCloudDocs.map(({ id, label: serviceLabel, icon }) => (
                          <li key={id}>
                            <Button
                              variant="ghost"
                              type="button"
                              className={cn(rowCls(view === id), 'h-7 gap-1.5 pr-2 pl-9')}
                              aria-current={view === id
                                ? 'page'
                                : undefined}
                              title={serviceLabel}
                              onClick={() => setView(id)}
                            >
                              <BrandIcon source={icon} className="size-4 shrink-0 object-contain" />
                              <span className="truncate">{serviceLabel}</span>
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                : null}
            </React.Fragment>
          )
        })}
      </nav>

      <div className="mx-3 my-1.5 flex-none border-t border-hairline" />

      {/* 侧栏内容区块按内容高度封顶，长列表平分剩余空间并各自滚动。 */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5">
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
              : id === 'tags'
                ? (
                    <TagsSection sideOpen={sideOpen} onHide={hideTagsSection} />
                  )
                : (
                    <RecentSection
                      sideOpen={sideOpen}
                      limit={recentLimit}
                      onHide={hideRecentSection}
                    />
                  )}
          </React.Fragment>
        ))}
      </div>

      {/* 进度任务区（下载+翻译统一）：有任务时出现在分组区下（展开态折叠列表 / 收起态由 Badge 承担） */}
      {sideOpen
        ? (
            <RailProgressSection
              collapsed={railProgressCollapsed}
              onToggleCollapsed={toggleRailProgressCollapsed}
              allowMultipleExpanded={settings.listMultiExpand !== false}
            />
          )
        : null}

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
