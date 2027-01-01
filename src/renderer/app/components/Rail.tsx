import * as ContextMenu from '@radix-ui/react-context-menu'
import GroupsSection from '@renderer/app/components/GroupsSection'
import { RailMenuGroup } from '@renderer/app/components/RailMenuTrigger'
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
import { useThemeLayout } from '@renderer/themes/layout'
import { Rail as skin } from '@renderer/themes/parts/app'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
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

function navLabelClass(open: boolean) {
  return cn('min-w-0 flex-1 text-left', skin.navLabel, open ? skin.navLabelOpen : skin.navLabelCollapsed)
}

// 收起时图标槽占满整行，靠左排列并清除按钮默认间距，避免隐藏的文字挤偏图标。
function navItemClass(selected: boolean) {
  return cn(
    'flex h-8.5 w-full cursor-pointer items-center justify-start overflow-hidden whitespace-nowrap',
    skin.navItem,
    selected && skin.navItemSelected,
  )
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
            className={navItemClass(active)}
            data-nav-selected={active || undefined}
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
          className={cn(MENU_PANEL_CLS, 'starting:-translate-x-1', skin.cloudMenu)}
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
          <Surface variant="menu" />
          {providers.map(({ id, label: serviceLabel, icon }) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              className={cn(menuItemCls(view === id), 'h-auto justify-start', skin.cloudMenuItem)}
              aria-current={view === id
                ? 'page'
                : undefined}
              onClick={() => {
                onSelect(id)
                changeOpen(false)
              }}
            >
              <BrandIcon source={icon} className={cn('shrink-0 object-contain', skin.providerIcon)} />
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
  const { railIndicator } = useThemeLayout()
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

  const activeIndex = activeNav
    ? visibleNav.indexOf(activeNav)
    : -1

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

  const navigation = (
    <>
      <div className={cn('rail-heading flex h-11 flex-none items-center', skin.header)}>
        <div className="flex w-8 flex-none items-center justify-center">
          <Button
            variant="ghost"
            type="button"
            className={cn('flex flex-none cursor-pointer items-center justify-center', skin.logoButton)}
            aria-label={sideOpen ? '收起侧栏' : '展开侧栏'}
            aria-pressed={sideOpen}
            title={sideOpen ? '收起侧栏' : '展开侧栏'}
            onClick={() => setSideOpen(v => !v)}
          >
            <BrandLogo className={cn('block flex-none', skin.logo)} />
          </Button>
        </div>
        {sideOpen
          ? (
              <div className={cn('flex min-w-0 items-center whitespace-nowrap', skin.heading)}>
                <span className={skin.title}>PaperBrain</span>
              </div>
            )
          : null}
      </div>

      {/* 导航区 */}
      <nav className={cn('flex min-h-0 flex-col overflow-y-auto', skin.nav)} aria-label="功能">
        {!sideOpen && activeIndex >= 0 && railIndicator?.(activeIndex, visibleNav.join(','))}
        {visibleNav.map((key) => {
          const ViewIcon = NAV_ICON[key]
          const label = NAV_LABEL[key]
          const isCloudDocs = key === 'cloud-docs'
          const on = activeNav === key && (!isCloudDocs || !showCloudDocs)
          const CloudChevron = showCloudDocs ? ChevronDown : ChevronRight
          const hideMenu = (
            <ContextMenu.Portal>
              <ContextMenu.Content className={MENU_PANEL_CLS}>
                <Surface variant="menu" />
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
                    className={navItemClass(on)}
                    data-nav-selected={on || undefined}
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
                    <span className={navLabelClass(sideOpen)}>{label}</span>
                    {isCloudDocs && sideOpen
                      ? <CloudChevron size={14} className={cn('shrink-0', skin.cloudChevron)} aria-hidden="true" />
                      : null}
                    {key === 'rss' && sideOpen && rssUnread > 0
                      ? (
                          <span className={cn('flex h-4 min-w-4 flex-none items-center justify-center', skin.unreadBadge)}>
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
                      <ul className={skin.providerList}>
                        {visibleCloudDocs.map(({ id, label: serviceLabel, icon }) => (
                          <li key={id}>
                            <Button
                              variant="ghost"
                              type="button"
                              className={cn(navItemClass(view === id), 'h-7', skin.providerItem)}
                              aria-current={view === id
                                ? 'page'
                                : undefined}
                              title={serviceLabel}
                              onClick={() => setView(id)}
                            >
                              <BrandIcon source={icon} className={cn('shrink-0 object-contain', skin.providerIcon)} />
                              <span className={skin.title}>{serviceLabel}</span>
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

      <div className={cn('flex-none', skin.navDivider)} />

      {/* 侧栏内容区块按内容高度封顶，长列表平分剩余空间并各自滚动。 */}
      <div className={cn('rail-sections flex min-h-0 flex-1 flex-col', skin.sections)}>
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

      {/* 展开时显示任务列表，收起时由底部进度环承载。 */}
      {sideOpen
        ? (
            <RailProgressSection
              collapsed={railProgressCollapsed}
              onToggleCollapsed={toggleRailProgressCollapsed}
              allowMultipleExpanded={settings.listMultiExpand !== false}
            />
          )
        : null}
    </>
  )

  return (
    <aside
      className={cn('workspace-rail relative z-2 flex size-full flex-col items-stretch overflow-hidden', skin.aside)}
      data-collapsed={!sideOpen}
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
      {sideOpen && <Surface variant="rail" />}
      <div className="rail-navigation contents">
        {!sideOpen && <Surface variant="rail" />}
        <RailMenuGroup>{navigation}</RailMenuGroup>
      </div>
      <div className={cn('rail-footer-divider flex-none', skin.footerDivider)} />

      {/* 底部动作区 */}
      <div className={cn('rail-footer', skin.footer)}>
        {!sideOpen && <Surface variant="rail" />}
        {!sideOpen
          ? (
              <RailProgressBadge allowMultipleExpanded={settings.listMultiExpand !== false} />
            )
          : null}
        <Button
          variant="ghost"
          type="button"
          className={cn(navItemClass(view === 'settings'), skin.settingsButton)}
          aria-label="设置"
          aria-pressed={view === 'settings'}
          title="设置"
          onClick={toggleSettings}
        >
          <span className="flex h-full w-8 flex-none items-center justify-center">
            <SettingsIcon size={17} className="shrink-0" />
          </span>
          <span className={navLabelClass(sideOpen)}>设置</span>
        </Button>
      </div>
    </aside>
  )
}
