import type { SettingsSectionRequest } from '@renderer/features/settings/components/Settings'
import type React from 'react'
import Rail from '@renderer/app/components/Rail'
import SearchPage from '@renderer/app/components/SearchPage'
import { TitlebarControlsProvider } from '@renderer/app/components/TitlebarControls'
import TopBar from '@renderer/app/components/TopBar'
import { useApp } from '@renderer/app/hooks/useApp'
import { useProjectProgressEvents } from '@renderer/app/hooks/useProjectProgressEvents'
import { useServerEvents } from '@renderer/app/hooks/useServerEvents'
import Welcome from '@renderer/app/Welcome'
import Add from '@renderer/features/add/components/Add'
import ChatPage from '@renderer/features/agent/components/ChatPage'
import { useChatBridge } from '@renderer/features/agent/hooks/useChatBridge'
import FeishuDocs from '@renderer/features/cloud-docs/feishu/FeishuDocs'
import GoogleDocsPage from '@renderer/features/cloud-docs/google-docs/GoogleDocsPage'
import TencentDocsPage from '@renderer/features/cloud-docs/tencent-docs/TencentDocsPage'
import { useModelDownloadEvents } from '@renderer/features/extract/hooks/useModelDownloadEvents'
import GraphView from '@renderer/features/graph/components/GraphView'
import GroupView from '@renderer/features/groups/components/GroupView'
import { useLatexEngineEvents } from '@renderer/features/latex/hooks/useLatexEngineEvents'
import InspectorDrawer from '@renderer/features/papers/components/InspectorDrawer'
import PaperList from '@renderer/features/papers/components/PaperList'
import { useAttachmentEvents } from '@renderer/features/papers/hooks/useAttachmentEvents'
import { useDownloadEvents } from '@renderer/features/papers/hooks/useDownloadEvents'
import { useFigureEvents } from '@renderer/features/papers/hooks/useFigureEvents'
import RssView from '@renderer/features/rss/components/RssView'
import { useRssEvents } from '@renderer/features/rss/hooks/useRssEvents'
import { useRssAutoRefresh } from '@renderer/features/rss/useRssAutoRefresh'
import { useLocalSearchIndexEvents } from '@renderer/features/search/local/hooks/useLocalSearchEvents'
import Settings from '@renderer/features/settings/components/Settings'
import LibraryManagePage from '@renderer/features/tags/components/LibraryManagePage'
import TagView from '@renderer/features/tags/components/TagView'
import { useTranslateEvents } from '@renderer/features/translate/hooks/useTranslateEvents'
import Wordbook from '@renderer/features/wordbook/components/Wordbook'
import { cn } from '@renderer/lib/cn'
import { listen } from '@renderer/lib/ipc'
import { isUiMotionReduced } from '@renderer/lib/motion'
import {
  pxToRailWidth,
  RAIL_WIDTH_COLLAPSED,
  RAIL_WIDTH_MAX,
  RAIL_WIDTH_MIN,
  railWidthToPx,
  readRailWidth,
  remToPx,
} from '@renderer/lib/railWidth'
import { onUsedRootFontSizeChange } from '@renderer/lib/rootFontSize'
import { saveSetting } from '@renderer/lib/settings'
import { refreshUiThemeFromSettings } from '@renderer/lib/theme'
import { useQueryClient } from '@tanstack/react-query'
import gsap from 'gsap'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Cell, Grid, Gridline, useGridRef } from 'react-resizable-panels'

/* 顶栏行高：rem 声明，随根字号缩放 */
const TOP_HEIGHT = '2.75rem'

/* 内容列最小宽度：rem 声明，随根字号缩放 */
const CONTENT_MIN_WIDTH = '20rem'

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
  const { view, setView, clearPaperRows, error, settings, sideOpen } = useApp()
  const queryClient = useQueryClient()
  /* 库级变更事件桥：主窗常驻挂载，统一失效库载荷/详情/订阅查询 */
  useServerEvents()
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
  /* 根字号使用值变化（应用字号设置、系统文字缩放）→ 递增版本号；轨道尺寸是 JS 换算的 px，须主动重算 */
  useEffect(() => {
    return onUsedRootFontSizeChange(() => setTypographyRev(n => n + 1))
  }, [])
  const railWidth = readRailWidth(settings.railWidth)
  const railWidthRef = useRef(railWidth)
  railWidthRef.current = railWidth
  const sideOpenRef = useRef(sideOpen)
  sideOpenRef.current = sideOpen
  // 初始宽度包含收起尺寸，展开宽度设置按其独立值域读取。
  const initialRailSizeRef = useRef(sideOpen ? railWidth : RAIL_WIDTH_COLLAPSED)

  /* 展开/收起：只切换一次轨道布局，宽度由 CSS 过渡补间，避免逐帧触发 React 树重渲染 */
  useEffect(() => {
    let raf1 = 0
    let raf2 = 0
    let timer = 0
    let tries = 0
    let disposed = false
    const apply = (): void => {
      if (disposed)
        return
      const track = gridRef.current?.getTrackById('column', 'rail')
      if (!track) {
        if (tries++ < 10)
          raf2 = requestAnimationFrame(apply)
        return
      }
      if (sideOpen)
        track.resize(railWidthToPx(railWidthRef.current))
      else
        track.collapse()
      timer = window.setTimeout(() => {
        if (!disposed)
          setRailAnimating(false)
      }, 240)
    }
    /* 先提交过渡属性，下一帧再切换轨道尺寸，确保浏览器从旧宽度开始补间 */
    raf1 = requestAnimationFrame(() => {
      if (disposed)
        return
      setRailAnimating(true)
      raf2 = requestAnimationFrame(apply)
    })
    return () => {
      disposed = true
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      window.clearTimeout(timer)
    }
  }, [sideOpen, gridRef])

  /* 宽度或根字号变化：把 Rail（展开/收起）与顶栏行高按当前字号重新落位；不随 sideOpen 播放展开动画 */
  useEffect(() => {
    let raf = 0
    let tries = 0
    const apply = (): void => {
      const rail = gridRef.current?.getTrackById('column', 'rail')
      const top = gridRef.current?.getTrackById('row', 'top')
      if (!rail || !top) {
        if (tries++ < 10)
          raf = requestAnimationFrame(apply)
        return
      }
      if (sideOpenRef.current) {
        const railTarget = railWidthToPx(railWidth)
        if (Math.abs(rail.getSize().inPixels - railTarget) > 0.5)
          rail.resize(railTarget)
      }
      else {
        rail.collapse()
      }
      const topTarget = remToPx(TOP_HEIGHT)
      if (Math.abs(top.getSize().inPixels - topTarget) > 0.5)
        top.resize(topTarget)
    }
    raf = requestAnimationFrame(apply)
    return () => cancelAnimationFrame(raf)
  }, [railWidth, typographyRev, gridRef])

  /** 用户拖拽分隔条结束后，把当前轨道宽度写回设置 */
  const saveRailWidth = (value: string): void => {
    if (value === railWidthRef.current)
      return
    void saveSetting({ railWidth: value }).then((ok) => {
      if (ok) {
        void queryClient.invalidateQueries({
          queryKey: ['config'],
        })
      }
    })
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

  const rounded = settings.roundedPanels === true
  const contentInset = rounded ? '0.375rem' : '0px'

  const stage = (
    <main className="relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden bg-panel">
      <div className="relative min-h-0 flex-1 bg-panel" ref={stageRef}>
        {view === 'graph'
          ? (
              <GraphView />
            )
          : view === 'settings'
            ? (
                <Settings request={settingsRequest} onRequestHandled={clearSettingsRequest} />
              )
            : view === 'manage'
              ? (
                  <LibraryManagePage />
                )
              : view === 'add'
                ? (
                    <Add />
                  )
                : view === 'group'
                  ? (
                      <GroupView />
                    )
                  : view === 'tag'
                    ? (
                        <TagView />
                      )
                    : view === 'words'
                      ? (
                          <Wordbook />
                        )
                      : view === 'chat'
                        ? (
                            <ChatPage />
                          )
                        : view === 'search'
                          ? (
                              <SearchPage />
                            )
                          : view === 'rss'
                            ? (
                                <RssView />
                              )
                            : view === 'feishu-docs'
                              ? (
                                  <FeishuDocs openSettings={() => openCloudDocsSettings('feishu-docs')} />
                                )
                              : view === 'tencent-docs'
                                ? (
                                    <TencentDocsPage openSettings={() => openCloudDocsSettings('tencent-docs')} />
                                  )
                                : view === 'google-docs'
                                  ? (
                                      <GoogleDocsPage openSettings={() => openCloudDocsSettings('google-docs')} />
                                    )
                                  : (
                                      <PaperList onBackground={clearPaperRows} />
                                    )}
      </div>
      <InspectorDrawer />
    </main>
  )

  /* 外壳保持导航轨道与内容格常驻；内容从窗口顶部开始，窗口控件浮在右上角。 */
  const topCellCls = 'min-w-0'

  /* 内容单元格：圆角时右侧与上下内缩（量统一走 --shell-content-inset-*）、左侧贴边 */
  const contentCellCls = 'min-w-0 min-h-0'
  /* 圆角面板阴影沿用主题 token（--shadow-pb，浅/深主题自动切换） */
  const contentInnerCls = cn(
    'flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel',
    rounded && 'rounded-lg border border-chipborder shadow-pb',
  )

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
            minSize: remToPx(RAIL_WIDTH_MIN),
            maxSize: railWidthToPx(RAIL_WIDTH_MAX),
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
        gridRef={gridRef}
        resizeTargetMinimumSize={{ coarse: 14, fine: 8 }}
        onLayoutChanged={(_layout, meta) => {
          if (!meta.isUserInteraction || !sideOpenRef.current)
            return
          const track = gridRef.current?.getTrackById('column', 'rail')
          if (!track)
            return
          const px = track.getSize().inPixels
          if (px < railWidthToPx(RAIL_WIDTH_MIN)) {
            track.resize(railWidthToPx(RAIL_WIDTH_MIN))
            return
          }
          saveRailWidth(pxToRailWidth(px))
        }}
        className="relative h-screen w-screen overflow-hidden bg-win text-text"
        style={{
          '--shell-content-inset-y': contentInset,
          '--shell-content-inset-x': contentInset,
          'transitionProperty': railAnimating ? 'grid-template-columns' : 'none',
          'transitionDuration': '220ms',
          'transitionTimingFunction': 'cubic-bezier(0.22, 1, 0.36, 1)',
        } as React.CSSProperties}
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
          className="h-full min-h-0 min-w-0"
        >
          <Rail />
        </Cell>
        <Cell
          row={0}
          column={1}
          rowSpan={2}
          className={contentCellCls}
          style={{
            paddingTop: 'var(--shell-content-inset-y)',
            paddingBottom: 'var(--shell-content-inset-y)',
            paddingRight: 'var(--shell-content-inset-x)',
          }}
        >
          <div className={contentInnerCls}>{stage}</div>
        </Cell>
        <Gridline
          type="column"
          column={1}
          row={0}
          rowSpan={2}
          disabled={!sideOpen || railAnimating}
          className="h-full w-0.5 justify-self-start bg-transparent transition-colors data-[separator=active]:bg-accent data-[separator=hover]:bg-accent"
        />
      </Grid>
    </TitlebarControlsProvider>
  )
}
