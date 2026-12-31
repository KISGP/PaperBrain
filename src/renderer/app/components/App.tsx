import Rail from '@renderer/app/components/Rail'
import { TitlebarControlsProvider } from '@renderer/app/components/TitlebarControls'
import TopBar from '@renderer/app/components/TopBar'
import { useApp, usePaperReadingEvents } from '@renderer/app/hooks/useApp'
import { useProjectProgressEvents } from '@renderer/app/hooks/useProjectProgressEvents'
import { useServerEvents } from '@renderer/app/hooks/useServerEvents'
import Welcome from '@renderer/app/Welcome'
import { Spinner } from '@renderer/components/ui/Spinner'
import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import { useChatBridge } from '@renderer/features/agent/hooks/useChatBridge'
import { useModelDownloadEvents } from '@renderer/features/extract/hooks/useModelDownloadEvents'
import { useLatexEngineEvents } from '@renderer/features/latex/hooks/useLatexEngineEvents'
import InspectorDrawer from '@renderer/features/papers/components/InspectorDrawer'
import PaperList from '@renderer/features/papers/components/PaperList'
import { ReadingDatesProvider } from '@renderer/features/papers/components/ReadingCurve'
import { useAttachmentEvents } from '@renderer/features/papers/hooks/useAttachmentEvents'
import { useDownloadEvents } from '@renderer/features/papers/hooks/useDownloadEvents'
import { useFigureEvents } from '@renderer/features/papers/hooks/useFigureEvents'
import { useRssEvents } from '@renderer/features/rss/hooks/useRssEvents'
import { useRssAutoRefresh } from '@renderer/features/rss/useRssAutoRefresh'
import { useLocalSearchIndexEvents } from '@renderer/features/search/local/hooks/useLocalSearchEvents'
import Settings, { type SettingsSectionRequest } from '@renderer/features/settings/components/Settings'
import { useTranslateEvents } from '@renderer/features/translate/hooks/useTranslateEvents'
import { cn } from '@renderer/lib/cn'
import { listen } from '@renderer/lib/ipc'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { onPanelSettled } from '@renderer/lib/panelTransition'
import { pxToRailWidth, RAIL_WIDTH_COLLAPSED, remToPx } from '@renderer/lib/railWidth'
import { onUsedRootFontSizeChange } from '@renderer/lib/rootFontSize'
import { saveSetting } from '@renderer/lib/settings'
import { useUiStore } from '@renderer/store/store'
import { useThemeLayout } from '@renderer/themes/layout'
import { App as skin } from '@renderer/themes/parts/app'
import { refreshUiThemeFromSettings } from '@renderer/themes/runtime'
import { normalizeRailWidth, RAIL_WIDTH } from '@shared/lib/settingsMeta'
import gsap from 'gsap'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Cell, Grid, Gridline, useGridRef } from 'react-resizable-panels'

const SearchPage = lazy(() => import('@renderer/app/components/SearchPage'))
const Add = lazy(() => import('@renderer/features/add/components/Add'))
const ChatPage = lazy(() => import('@renderer/features/agent/components/ChatPage'))
const FeishuDocs = lazy(() => import('@renderer/features/cloud-docs/feishu/FeishuDocs'))
const GoogleDocsPage = lazy(() => import('@renderer/features/cloud-docs/google-docs/GoogleDocsPage'))
const TencentDocsPage = lazy(() => import('@renderer/features/cloud-docs/tencent-docs/TencentDocsPage'))
const GraphView = lazy(() => import('@renderer/features/graph/components/GraphView'))
const GroupView = lazy(() => import('@renderer/features/groups/components/GroupView'))
const RssView = lazy(() => import('@renderer/features/rss/components/RssView'))
const LibraryManagePage = lazy(() => import('@renderer/features/tags/components/LibraryManagePage'))
const TagView = lazy(() => import('@renderer/features/tags/components/TagView'))
const Wordbook = lazy(() => import('@renderer/features/wordbook/components/Wordbook'))

/* 顶栏行高：rem 声明，随根字号缩放 */
const TOP_HEIGHT = 2.75

/* 内容列最小宽度：rem 声明，随根字号缩放 */
const CONTENT_MIN_WIDTH = 20

export default function App() {
  const [bootWelcome] = useState(
    () => new URLSearchParams(window.location.search).get('boot') === 'welcome',
  )
  const [started, setStarted] = useState(false)
  /* 引导切壳后重放主题：开机时 getConfig 因后端未装配失败，落到系统回落值；此刻后端已就绪 */
  useEffect(() => {
    if (started)
      void refreshUiThemeFromSettings()
  }, [started])
  /* 引导模式：主进程在存储未就绪或后端启动失败时带 boot 参数开窗，壳的数据面此时不可用 */
  if (bootWelcome && !started) {
    return <Welcome entry="boot" onStarted={() => setStarted(true)} />
  }
  return <AppShell />
}

function AppShell() {
  const view = useUiStore(state => state.view)
  const { graphUnderRail } = useThemeLayout()
  const extendCanvas = view === 'graph' && graphUnderRail
  const sideOpen = useUiStore(state => state.sideOpen)
  const { setView, error, settings } = useApp()
  /* 库级变更事件桥：主窗常驻挂载，统一失效库载荷/详情/订阅查询 */
  useServerEvents()
  usePaperReadingEvents()
  // 全局聊天事件桥：挂主窗根部，聊天视图隐藏时生成不中断（终态照常落库）
  useChatBridge()
  /* 订阅源自动刷新：主窗常驻调度，全应用仅此一处 */
  useRssAutoRefresh()
  /* 业务域事件桥：主窗常驻挂载，切换视图不中断任务态与查询刷新 */
  useDownloadEvents()
  useFigureEvents()
  useTranslateEvents()
  useRssEvents()
  useLocalSearchIndexEvents()
  useProjectProgressEvents()
  useAttachmentEvents()
  useLatexEngineEvents()
  useModelDownloadEvents()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const lastErrRef = useRef('')
  const gridRef = useGridRef()
  const shellRef = useRef<HTMLDivElement>(null)
  const lastSideOpenRef = useRef(sideOpen)
  const [railAnimating, setRailAnimating] = useState(false)
  /** 根字号版本号：字号变化时自增，驱动下方轨道按新字号重算 */
  const [typographyRev, setTypographyRev] = useState(0)
  /* 阅读窗「前往设置」请求：主进程已聚焦本窗，这里切到设置视图并记录目标分类 */
  const [settingsRequest, setSettingsRequest] = useState<SettingsSectionRequest | null>(null)
  const clearSettingsRequest = useCallback(() => setSettingsRequest(null), [])
  const openCloudDocsSettings = useCallback((cloudDocsProvider: NonNullable<SettingsSectionRequest['cloudDocsProvider']>) => {
    setSettingsRequest(prev => ({
      section: 'cloud-docs',
      cloudDocsProvider,
      id: (prev?.id ?? 0) + 1,
    }))
    setView('settings')
  }, [setView])
  useEffect(() => {
    return listen('open-settings', ({ payload }) => {
      setSettingsRequest(prev => ({
        section: payload?.section === 'latex'
          ? 'latex'
          : 'general',
        id: (prev?.id ?? 0) + 1,
      }))
      setView('settings')
    })
  }, [setView])
  useEffect(() => listen('paper-library-reveal', ({ payload }) => {
    const ui = useUiStore.getState()
    ui.setView('list')
    ui.setSelId(payload.paperId)
    ui.requestPaperJump(payload.paperId)
  }), [])
  /* 根字号使用值变化（应用字号设置、系统文字缩放）→ 递增版本号；轨道尺寸是 JS 换算的 px，须主动重算 */
  useEffect(() => {
    return onUsedRootFontSizeChange(() => setTypographyRev(n => n + 1))
  }, [])
  const railWidth = normalizeRailWidth(settings.railWidth)
  const initialRailSizeRef = useRef(sideOpen ? railWidth : RAIL_WIDTH_COLLAPSED)

  // 只在开合时启用过渡。拖动、恢复设置和字号调整直接落位。
  useLayoutEffect(() => {
    const grid = gridRef.current
    const shell = shellRef.current
    if (!grid || !shell)
      return
    const toggle = lastSideOpenRef.current !== sideOpen
    lastSideOpenRef.current = sideOpen
    const animate = toggle && !isUiMotionReduced()
    shell.toggleAttribute('data-rail-transition', animate)
    setRailAnimating(animate)
    const rail = grid.getTrackById('column', 'rail')
    if (sideOpen) {
      const target = remToPx(railWidth)
      if (Math.abs(rail.getSize().inPixels - target) > 0.5)
        rail.resize(target)
    }
    else {
      rail.collapse()
    }
    const top = grid.getTrackById('row', 'top')
    const height = remToPx(TOP_HEIGHT)
    if (Math.abs(top.getSize().inPixels - height) > 0.5)
      top.resize(height)
    if (animate) {
      return onPanelSettled(shell, 'grid-template-columns', () => {
        shell.removeAttribute('data-rail-transition')
        setRailAnimating(false)
      })
    }
  }, [
    gridRef,
    sideOpen,
    railWidth,
    typographyRev,
  ])

  /** 用户拖拽分隔条结束后，把当前轨道宽度写回设置 */
  const saveRailWidth = (value: number): void => {
    if (value === railWidth)
      return
    void saveSetting({ railWidth: value })
  }

  /* 论文加载失败 → toast（ref 去重，避免 StrictMode 重复弹） */
  useEffect(() => {
    if (error && error !== lastErrRef.current) {
      lastErrRef.current = error
      toast.error(error)
    }
    else if (!error) {
      lastErrRef.current = ''
    }
  }, [error])

  /* 视图切换：仅做淡入（无位移/缩放） */
  useEffect(() => {
    if (stageRef.current) {
      gsap.fromTo(
        stageRef.current,
        { opacity: 0 },
        {
          opacity: 1,
          duration: isUiMotionReduced()
            ? 0
            : 0.18,
          ease: 'power1.out',
          clearProps: 'opacity',
        },
      )
    }
  }, [view])

  const renderView = () => {
    switch (view) {
      case 'graph':
        return <GraphView />
      case 'settings':
        return <Settings request={settingsRequest} onRequestHandled={clearSettingsRequest} />
      case 'manage':
        return <LibraryManagePage />
      case 'add':
        return <Add />
      case 'group':
        return <GroupView />
      case 'tag':
        return <TagView />
      case 'words':
        return <Wordbook />
      case 'chat':
        return <ChatPage />
      case 'search':
        return <SearchPage />
      case 'rss':
        return <RssView />
      case 'feishu-docs':
        return <FeishuDocs openSettings={() => openCloudDocsSettings('feishu-docs')} />
      case 'tencent-docs':
        return <TencentDocsPage openSettings={() => openCloudDocsSettings('tencent-docs')} />
      case 'google-docs':
        return <GoogleDocsPage openSettings={() => openCloudDocsSettings('google-docs')} />
      default:
        return <PaperList />
    }
  }

  const stage = (
    <main className={cn('relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden', skin.main)}>
      <div className={cn('relative min-h-0 min-w-0 flex-1', skin.panel)} ref={stageRef}>
        <ErrorBoundary key={view}>
          <Suspense fallback={<div className="grid h-full place-items-center"><Spinner /></div>}>
            {renderView()}
          </Suspense>
        </ErrorBoundary>
      </div>
      <InspectorDrawer />
    </main>
  )

  /* 外壳保持导航轨道与内容格常驻；内容从窗口顶部开始，窗口控件浮在右上角。 */
  const topCellCls = 'min-w-0'

  /* 内容单元格：圆角时右侧与上下内缩（量统一走 --shell-content-inset-*）、左侧贴边 */
  const contentCellCls = cn('workspace-stage min-h-0 min-w-0', extendCanvas && 'workspace-canvas')

  return (
    <TitlebarControlsProvider>
      <Grid
        columns={[
          {
            id: 'rail',
            /*
             * rail 是像素语义的固定宽度：窗口尺寸变化时保持像素宽，
             * 不按容器比例放大/缩小（content 保持相对）。
             */
            groupResizeBehavior: 'preserve-pixel-size',
            collapsible: true,
            collapsedSize: remToPx(RAIL_WIDTH_COLLAPSED),
            defaultSize: remToPx(initialRailSizeRef.current),
            minSize: remToPx(RAIL_WIDTH.min),
            maxSize: remToPx(RAIL_WIDTH.max),
          },
          {
            id: 'content',
            minSize: remToPx(CONTENT_MIN_WIDTH),
          },
        ]}
        rows={[
          {
            id: 'top',
            defaultSize: remToPx(TOP_HEIGHT),
            minSize: remToPx(TOP_HEIGHT),
            maxSize: remToPx(TOP_HEIGHT),
          },
          { id: 'body', minSize: '0%' },
        ]}
        elementRef={shellRef}
        gridRef={gridRef}
        resizeTargetMinimumSize={{ coarse: 14, fine: 8 }}
        onLayoutChanged={(_layout, meta) => {
          if (!meta.isUserInteraction || !sideOpen)
            return
          const track = gridRef.current?.getTrackById('column', 'rail')
          if (!track)
            return
          const px = track.getSize().inPixels
          if (px < remToPx(RAIL_WIDTH.min)) {
            track.resize(remToPx(RAIL_WIDTH.min))
            return
          }
          saveRailWidth(pxToRailWidth(px))
        }}
        className={cn(
          'workspace-shell relative h-screen w-screen overflow-hidden',
          skin.Grid,
          settings.roundedPanels === true && 'has-rounded-panels',
        )}
      >
        {/* 顶栏控件可越过固定行高，单元格保持可见溢出。 */}
        <Cell
          row={0}
          column={1}
          className={topCellCls}
          style={{ overflow: 'visible' }}
        >
          <TopBar />
        </Cell>
        <Cell
          row={0}
          column={0}
          rowSpan={2}
          className="workspace-rail-slot h-full min-h-0 min-w-0"
          style={{ overflow: 'var(--rail-slot-overflow, auto)' }}
        >
          <Rail />
        </Cell>
        <Cell
          row={0}
          column={extendCanvas ? 0 : 1}
          columnSpan={extendCanvas ? 2 : 1}
          rowSpan={2}
          className={contentCellCls}
          style={{
            paddingTop: 'var(--shell-content-inset-y)',
            paddingBottom: 'var(--shell-content-inset-y)',
            paddingRight: 'var(--shell-content-inset-x)',
          }}
        >
          <div className={cn('workspace-body flex h-full min-h-0 min-w-0 flex-col overflow-hidden', skin.workspaceBody)}>
            <ReadingDatesProvider range={settings.readingRangeDays}>{stage}</ReadingDatesProvider>
          </div>
        </Cell>
        <Gridline
          type="column"
          column={1}
          row={0}
          rowSpan={2}
          disabled={!sideOpen || railAnimating}
          className={cn('h-full w-0.5 justify-self-start', skin.Gridline)}
        />
      </Grid>
    </TitlebarControlsProvider>
  )
}
