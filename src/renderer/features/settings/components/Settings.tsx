/**
 * @description 设置页壳：左侧目录（含设置搜索）+ 右侧单列卡片内容区。
 * 目录选中态是会话内组件状态；切换分类时内容区滚回顶部。
 */

import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SearchField } from '@renderer/components/ui/SearchField'
import { Spinner } from '@renderer/components/ui/Spinner'
import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import GeneralPanel from '@renderer/features/settings/components/general'
import { cn } from '@renderer/lib/cn'
import { CLOUD_DOCS_LABEL, CLOUD_DOCS_NAV } from '@renderer/lib/sidebarNav'
import { Settings as skin } from '@renderer/themes/parts/settings'
import { useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  Bot,
  Cloud,
  Cpu,
  FileText,
  Info,
  Languages,
  Network,
  Palette,
  RefreshCw,
  Rss,
  ScanSearch,
  Search,
  Sigma,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react'
import { type ComponentType, lazy, Suspense, useEffect, useRef, useState } from 'react'

/**
 * @description 设置分类，数组顺序决定目录展示顺序。
 */
const SECTIONS = [
  { id: 'general', label: '通用', icon: SlidersHorizontal },
  { id: 'sync', label: '同步', icon: RefreshCw },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'reading', label: '阅读', icon: BookOpen },
  { id: 'extract', label: '提取', icon: ScanSearch },
  { id: 'search', label: '检索', icon: Search },
  { id: 'rss', label: 'RSS', icon: Rss },
  { id: 'cloud-docs', label: CLOUD_DOCS_LABEL, icon: Cloud },
  { id: 'translate', label: '翻译', icon: Languages },
  { id: 'models', label: '模型', icon: Cpu },
  { id: 'proxy', label: '代理', icon: Network },
  { id: 'latex', label: 'LaTeX', icon: Sigma },
  { id: 'editor', label: 'Markdown', icon: FileText },
  { id: 'agent', label: 'AGENT', icon: Bot },
  { id: 'advanced', label: '高级', icon: Wrench },
  { id: 'about', label: '关于', icon: Info },
] as const

type SectionId = (typeof SECTIONS)[number]['id']
type CloudDocsProvider = (typeof CLOUD_DOCS_NAV)[number]['id']

/**
 * @description 其他窗口（阅读窗「前往设置」）请求打开的设置分类；id 递增以区分重复请求。
 */
export interface SettingsSectionRequest {
  section: SectionId
  id: number
  cloudDocsProvider?: CloudDocsProvider
}

/** 分类目录的分组：只影响左侧导航的视觉分组 */
const NAV_GROUPS: ReadonlyArray<{
  title: string
  items: ReadonlyArray<SectionId>
}> = [
  {
    title: '基础',
    items: [
      'general',
      'sync',
      'appearance',
      'rss',
      'cloud-docs',
    ],
  },
  {
    title: '阅读',
    items: [
      'reading',
      'extract',
      'search',
      'translate',
      'latex',
      'editor',
    ],
  },
  {
    title: '智能',
    items: ['models', 'agent'],
  },
  {
    title: '系统',
    items: ['proxy', 'advanced', 'about'],
  },
]

/**
 * @description 各分类的设置项关键词，供设置搜索按「分类名 + 项名」命中（不逐控件高亮）。
 */
const SECTION_KEYWORDS: Record<SectionId, string[]> = {
  'general': [
    '自动下载',
    '附件',
    '删除提醒',
    '下载 pdf',
    'zotero',
    'connector',
    '集成',
  ],
  'sync': ['同步', '备份', 'webdav', '账号', '远端', '增量'],
  'appearance': [
    '字体',
    '字号',
    'logo',
    '列表布局',
    '阅读记录范围',
    '多篇展开',
    '附件列表',
    '表格',
    '卡片',
    '圆角面板',
    '应用主题',
    '经典',
    '玻璃',
    '明暗模式',
    '配色',
    '配色方案',
    '自定义',
    'custom',
    'radix',
    'gray',
    'blue',
    'sand',
    'amber',
    'slate',
    'indigo',
    'sage',
    'grass',
    '侧边栏',
    '分组',
    '标签',
    '显示',
  ],
  'reading': [
    '标注颜色',
    '颜色',
    '色板',
    '语义描述',
    '高亮',
    '下划线',
    '批注卡',
    '默认创建',
  ],
  'extract': [
    '检测',
    '提取',
    '模型下载',
    '模型目录',
    '公式识别',
    '并发',
    '进程',
    '图表',
    '参考文献',
    '自动提取',
    '任务记录',
    'CPU',
    'GPU',
    '显卡',
    '硬件加速',
  ],
  'search': [
    '本地全文索引',
    '重建索引',
    '搜索缓存',
    '缓存时长',
    '搜索源',
    '来源',
    'EasyScholar',
    '期刊等级',
    '影响因子',
  ],
  'cloud-docs': [
    ...CLOUD_DOCS_NAV.map(({ label }) => label),
    '云盘',
    '回调地址',
    'OAuth',
    'Open API',
    'Client ID',
    'Client Secret',
    '回调白名单',
    '授权',
    '扫码',
    '重置飞书连接',
    'Google Drive',
    '连接',
    '元数据',
    '腾讯文档',
    '微信',
    'QQ',
  ],
  'rss': [
    'rss',
    '订阅',
    '订阅源',
    'feed',
    'arxiv',
    'atom',
  ],
  'translate': [
    '翻译引擎',
    '整篇',
    '划词',
    '词语选区',
    '短语选区',
    '并发',
    '术语表',
    '缓存',
  ],
  'models': [
    '模型',
    '接入',
    '端点',
    'base url',
    'key',
    'api',
  ],
  'proxy': ['代理', 'http', 'socks'],
  'editor': ['markdown', '格式栏', '快捷键', '编辑器'],
  'latex': [
    'latex',
    'tectonic',
    'overleaf',
    'cookie',
    '账号',
    '引擎',
    '宏包缓存',
    '预览 pdf',
  ],
  'agent': ['agent', '命令行'],
  'advanced': ['存储位置', '日志', '目录'],
  'about': ['关于', '版本', '更新', '升级', '检查更新', '自动更新'],
}

const SECTION_MAP = Object.fromEntries(
  SECTIONS.map(s => [s.id, s]),
) as Record<SectionId, (typeof SECTIONS)[number]>

/**
 * @description 分类是否命中搜索词：匹配分类名或设置项关键词。
 */
function sectionMatches(id: SectionId, q: string): boolean {
  if (!q)
    return true
  const s = SECTION_MAP[id]
  return [s.label, ...SECTION_KEYWORDS[id]].some(t =>
    t.toLowerCase().includes(q),
  )
}

function SectionButton({
  id,
  active,
  onSelect,
}: {
  id: SectionId
  active: boolean
  onSelect: (id: SectionId) => void
}) {
  const Icon = SECTION_MAP[id].icon

  return (
    <Button
      variant="ghost"
      type="button"
      aria-pressed={active}
      onClick={() => onSelect(id)}
      className={cn(
        'relative h-8 w-full justify-start text-left',
        skin.action,
        active && skin.ButtonBgSelected,
      )}
    >
      {active
        ? (
            <span className={cn('absolute top-1/2 left-0 h-4.5 w-0.75 -translate-y-1/2', skin.label)} />
          )
        : null}
      <Icon
        aria-hidden="true"
        className={cn(
          'shrink-0',
          skin.Icon,
          active && skin.Icon2,
        )}
      />
      {SECTION_MAP[id].label}
    </Button>
  )
}

const SECTION_PANELS: Record<SectionId, ComponentType> = {
  'general': GeneralPanel,
  'sync': lazy(() => import('@renderer/features/settings/components/sync')),
  'appearance': lazy(() => import('@renderer/features/settings/components/appearance')),
  'reading': lazy(() => import('@renderer/features/settings/components/reading')),
  'extract': lazy(() => import('@renderer/features/settings/components/extract')),
  'search': lazy(() => import('@renderer/features/settings/components/search')),
  'rss': lazy(() => import('@renderer/features/settings/components/rss')),
  'cloud-docs': lazy(() => import('@renderer/features/settings/components/cloud-docs')),
  'translate': lazy(() => import('@renderer/features/settings/components/translate')),
  'models': lazy(() => import('@renderer/features/settings/components/models')),
  'proxy': lazy(() => import('@renderer/features/settings/components/proxy')),
  'latex': lazy(() => import('@renderer/features/settings/components/latex')),
  'editor': lazy(() => import('@renderer/features/settings/components/editor')),
  'agent': lazy(() => import('@renderer/features/settings/components/agent')),
  'advanced': lazy(() => import('@renderer/features/settings/components/advanced')),
  'about': lazy(() => import('@renderer/features/settings/components/about')),
}

function PanelReady({
  destination,
  onReady,
}: {
  destination: SettingsSectionRequest
  onReady: (destination: SettingsSectionRequest) => void
}) {
  useEffect(() => {
    onReady(destination)
  }, [destination, onReady])
  return null
}

export default function Settings({
  request,
  onRequestHandled,
}: {
  request?: SettingsSectionRequest | null
  onRequestHandled?: () => void
}) {
  const [destination, setDestination] = useState<SettingsSectionRequest>(
    () => request ?? { section: 'general', id: 0 },
  )
  const { section } = destination
  const SectionPanel = SECTION_PANELS[section]
  const [query, setQuery] = useState('')
  const [panelReady, setPanelReady] = useState<SettingsSectionRequest | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const consumedRequestIdRef = useRef(request?.id ?? 0)
  const scrolledDestinationRef = useRef<SettingsSectionRequest | null>(null)
  const queryClient = useQueryClient()

  // 其他窗口请求定位分类：消费后清空搜索词，避免目标分类被过滤隐藏；请求由宿主立即回收，重进设置仍默认「通用」
  useEffect(() => {
    if (!request)
      return
    if (request.id !== consumedRequestIdRef.current) {
      consumedRequestIdRef.current = request.id
      setDestination(request)
      setQuery('')
    }
    onRequestHandled?.()
  }, [request, onRequestHandled])

  // 只滚动设置内容视口，使服务定位不影响左侧目录。
  useEffect(() => {
    const viewport = scrollRef.current
    if (!viewport || panelReady !== destination || scrolledDestinationRef.current === destination)
      return

    const upstreamStatusQueries
      = destination.cloudDocsProvider === 'google-docs'
        ? [cloudDocsQueryKeys.feishu.status, cloudDocsQueryKeys.tencent.status]
        : destination.cloudDocsProvider === 'tencent-docs'
          ? [cloudDocsQueryKeys.feishu.status]
          : []
    let disposed = false
    let userScrolled = false
    let frame = 0
    let unsubscribe = () => {}
    const onScroll = () => {
      userScrolled = true
      if (frame)
        window.cancelAnimationFrame(frame)
      unsubscribe()
    }
    const scrollWhenReady = () => {
      if (
        disposed
        || userScrolled
        || frame
        || upstreamStatusQueries.some((queryKey) => {
          const status = queryClient.getQueryState(queryKey)?.status
          return !status || status === 'pending'
        })
      ) {
        return
      }

      frame = window.requestAnimationFrame(() => {
        frame = 0
        if (disposed || userScrolled)
          return
        const target
          = destination.cloudDocsProvider
            && viewport.querySelector(
              `[data-cloud-docs-provider="${destination.cloudDocsProvider}"]`,
            )
        viewport.scrollTo({
          top: target
            ? viewport.scrollTop
            + target.getBoundingClientRect().top
            - viewport.getBoundingClientRect().top
            - 16
            : 0,
        })
        scrolledDestinationRef.current = destination
        viewport.removeEventListener('scroll', onScroll)
        unsubscribe()
      })
    }

    if (upstreamStatusQueries.length)
      viewport.addEventListener('scroll', onScroll, { once: true })
    unsubscribe = queryClient.getQueryCache().subscribe(scrollWhenReady)
    scrollWhenReady()

    return () => {
      disposed = true
      unsubscribe()
      viewport.removeEventListener('scroll', onScroll)
      if (frame)
        window.cancelAnimationFrame(frame)
    }
  }, [destination, panelReady, queryClient])

  const selectSection = (id: SectionId) =>
    setDestination(current =>
      current.section === id && !current.cloudDocsProvider
        ? current
        : { section: id, id: 0 },
    )

  const q = query.trim().toLowerCase()
  const visibleGroups = NAV_GROUPS.map(({ title, items }) => ({
    title,
    items: items.filter(id => sectionMatches(id, q)),
  })).filter(group => group.items.length > 0)

  return (
    <div className={cn('absolute inset-0', skin.panel)}>
      <div className="flex size-full">
        <nav
          className={cn('workspace-nav flex w-59 flex-none flex-col', skin.nav)}
          aria-label="设置分类"
        >
          <div className={cn('relative z-40 [-webkit-app-region:no-drag]', skin.pb2)}>
            <SearchField
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="搜索设置"
              aria-label="搜索设置"
            />
          </div>
          <ScrollPane className="min-h-0 flex-1">
            <div className={skin.pb3}>
              {visibleGroups.length === 0
                ? (
                    <div className={cn('text-center', skin.hint)}>
                      无匹配设置
                    </div>
                  )
                : (
                    visibleGroups.map(group => (
                      <div key={group.title} className={cn('flex flex-col', skin.container)}>
                        <div className={skin.pb22}>
                          {group.title}
                        </div>
                        {group.items.map(id => (
                          <SectionButton
                            key={id}
                            id={id}
                            active={section === id}
                            onSelect={selectSection}
                          />
                        ))}
                      </div>
                    ))
                  )}
            </div>
          </ScrollPane>
        </nav>
        <ScrollPane viewportRef={scrollRef} className="min-w-0 flex-1">
          <div className={skin.container2}>
            <div className={cn('w-full max-w-150', skin.container3)}>
              <ErrorBoundary key={section}>
                <Suspense fallback={<Spinner className={skin.Spinner} />}>
                  <SectionPanel />
                  <PanelReady destination={destination} onReady={setPanelReady} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        </ScrollPane>
      </div>
    </div>
  )
}
