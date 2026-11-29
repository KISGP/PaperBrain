import type { FeedItem } from '@shared/types'
import type { ComponentType, CSSProperties } from 'react'
import type { ListImperativeAPI } from 'react-window'
import { arxivIdFromUrl } from '@shared/arxiv/domain'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Inbox,
  Languages,
  Plus,
  RefreshCw,
} from 'lucide-react'
// 订阅视图：顶部源标签（全部 + 各源未读数）+ 条目列表（全宽单列、虚拟滚动，无侧边详情栏）。
// 摘要默认 2 行截断，展开/收起用图标放在操作行最左（入库左侧），展开即标为已读；作者前 3 位 + 等并单行羽化，日期右侧固定。
// 操作按钮（展开/收起、入库、查看原文、翻译）固定在摘要下方一行、纯图标常显。入库复用主进程 addPaper 判重；
// 翻译覆盖摘要显示，再点一次切回原文。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { List, useDynamicRowHeight } from 'react-window'
import { TitlebarControlsSlot } from '@/app/components/TitlebarControls'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { startArxivPdfDownload } from '@/store/arxivDownload'
import { useRssImportStore } from '../store'

/**
 * @description react-window v2 的 List 泛型较重，按运行时用法透传（与本项目其余列表一致）。
 */
const ListAny = List as unknown as ComponentType<Record<string, unknown>>

/**
 * @description 条目分页每页条数。
 */
const PAGE_SIZE = 50

/**
 * @description 作者行右侧羽化遮罩：末尾 3rem 渐隐，制造溢出消失效果。
 */
const FADE_MASK = {
  WebkitMaskImage:
    'linear-gradient(to right, #000 calc(100% - 3rem), transparent 100%)',
  maskImage:
    'linear-gradient(to right, #000 calc(100% - 3rem), transparent 100%)',
} as const

/**
 * @description 条目发布时间毫秒串 → 本地日期（YYYY-MM-DD）；无效值返回空串。
 */
function fmtDate(ts: string | null): string {
  if (!ts)
    return ''
  const n = Number(ts)
  if (!Number.isFinite(n))
    return ''
  const d = new Date(n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * @description 作者单行显示：超过 3 位截为「前 3 位 + 等」。
 */
function authorLine(it: FeedItem): string {
  const head = it.authors.slice(0, 3).join(', ')
  return it.authors.length > 3
    ? `${head} 等`
    : head
}

/**
 * 摘要块：默认 2 行截断，展开后显示全文，用 max-height 过渡做展开/收起动画。
 * @description scrollHeight 取全文高度、行高×2 取截断高度，据此判定是否溢出，溢出与否经 onTruncatedChange 上报给行组件，
 *   由行组件在操作行渲染展开/收起图标；本组件只负责文本裁剪与过渡。
 * @param text 摘要正文（原文或译文）。
 * @param open 是否已展开。
 * @param onTruncatedChange 溢出状态变化回调（true=内容超过 2 行）。
 * @remarks 展开高度按测量缓存，经 ResizeObserver 在容器尺寸变化后重测，避免宽度变化后展开内容被旧高度裁剪。
 */
function AbsBlock({
  text,
  open,
  onTruncatedChange,
}: {
  text: string
  open: boolean
  onTruncatedChange: (truncated: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [fullH, setFullH] = useState(0)
  const [clampH, setClampH] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el)
      return
    const measure = () => {
      const lh = Number.parseFloat(getComputedStyle(el).lineHeight) || 0
      const ch = lh * 2
      const fh = el.scrollHeight
      setClampH(ch)
      setFullH(fh)
      onTruncatedChange(fh > ch + 2)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, onTruncatedChange])
  const maxH = open ? fullH : clampH
  return (
    <div className="mt-1.5">
      <div
        ref={ref}
        style={{
          maxHeight: maxH > 0
            ? `${maxH}px`
            : undefined,
        }}
        className="overflow-hidden whitespace-pre-wrap text-base leading-[1.6] text-muted transition-[max-height] duration-300 ease-out"
      >
        {text}
      </div>
    </div>
  )
}

/**
 * @description 虚拟列表行入参：index/style 由 List 注入，其余经 rowProps 透传（与父级单源）。
 */
interface RssRowProps {
  index: number
  style: CSSProperties
  items: FeedItem[]
  expandedIds: Set<string>
  importingIds: Set<string>
  translations: Record<string, string>
  translatedShown: Set<string>
  translatingIds: Set<string>
  onToggle: (it: FeedItem) => void
  onImport: (it: FeedItem) => void
  onTranslate: (it: FeedItem) => void
  onOpenExternal: (url: string) => void
}

/**
 * @description 操作图标按钮基线样式。
 */
const OP_CLS
  = 'flex h-7 w-7 items-center justify-center rounded-md border border-transparent text-muted transition-colors hover:border-panel-border hover:bg-panel hover:text-text'

/**
 * 单条订阅条目行（虚拟列表行组件）。
 * @description 把 List 注入的 style 应用到最外层节点以承接定位与测量高度；内容随摘要展开/收起、原文/译文切换改变行高，由 List 的动态行高自动重测。
 * @param props.index 行下标；@param props.style List 注入的定位/尺寸样式；其余字段见 RssRowProps。
 */
function RssRow({
  index,
  style,
  items,
  expandedIds,
  importingIds,
  translations,
  translatedShown,
  translatingIds,
  onToggle,
  onImport,
  onTranslate,
  onOpenExternal,
}: RssRowProps) {
  const it = items[index]
  const [truncated, setTruncated] = useState(false)
  if (!it)
    return null
  const open = expandedIds.has(it.id)
  const translated = translations[it.id]
  const showTranslated = Boolean(translated) && translatedShown.has(it.id)
  const translating = translatingIds.has(it.id)
  const importing = importingIds.has(it.id)
  return (
    <div style={style} className="group border-b border-hairline ">
      <div className="flex items-start gap-2.5 px-[2.5rem] py-3">
        <span
          className={cn(
            'mt-[0.4375rem] h-1.5 w-1.5 flex-none rounded-full',
            it.unread ? 'bg-accent' : 'bg-transparent',
          )}
        />
        <div className="min-w-0 flex-1 select-text">
          {/* 标题 + 已入库徽标 */}
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 text-lg font-semibold leading-[1.45] text-text">
              {it.title}
            </span>
            {it.status === 'imported'
              ? (
                  <span className="mt-px inline-flex h-[1.125rem] flex-none items-center rounded bg-blue-soft px-1.5 text-xs font-medium leading-none text-accent">
                    已入库
                  </span>
                )
              : null}
          </div>
          {/* 作者（单行羽化）+ 日期（右侧固定） */}
          <div className="mt-1.5 flex items-center gap-3">
            <span
              className="min-w-0 flex-1 overflow-hidden text-sm leading-[1.4] text-muted"
              style={FADE_MASK}
            >
              {authorLine(it)}
            </span>
            <span className="flex-none text-sm leading-[1.4] text-faint tabular-nums">
              {fmtDate(it.publishedAt)}
            </span>
          </div>
          {/* 摘要：2 行截断（可切换原文/译文） */}
          {it.summary
            ? (
                <AbsBlock
                  text={showTranslated && translated
                    ? translated
                    : it.summary}
                  open={open}
                  onTruncatedChange={setTruncated}
                />
              )
            : null}
          {/* 操作行：纯图标常显（展开/收起 在最左，紧跟入库、查看原文、翻译） */}
          <div className="mt-2 flex items-center gap-1.5">
            {it.summary && (truncated || open)
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => onToggle(it)}
                    title={open ? '收起' : '展开'}
                    className={OP_CLS}
                  >
                    {open
                      ? <ChevronUp size={15} />
                      : <ChevronDown size={15} />}
                  </Button>
                )
              : null}
            {it.status === 'imported'
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    disabled
                    title="已在库"
                    className={cn(OP_CLS, 'cursor-default text-accent opacity-60')}
                  >
                    <Check size={15} />
                  </Button>
                )
              : (
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={importing}
                    onClick={() => onImport(it)}
                    title="入库"
                    className={cn(
                      OP_CLS,
                      'text-accent hover:border-accent-line hover:bg-blue-soft disabled:opacity-60',
                    )}
                  >
                    {importing
                      ? (
                          <RefreshCw size={15} className="animate-spin" />
                        )
                      : (
                          <Plus size={15} />
                        )}
                  </Button>
                )}

            {it.summary
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={translating}
                    onClick={() => onTranslate(it)}
                    title={showTranslated ? '显示原文' : '翻译摘要'}
                    className={cn(
                      OP_CLS,
                      showTranslated && 'text-accent',
                      'disabled:opacity-60',
                    )}
                  >
                    {translating
                      ? (
                          <RefreshCw size={15} className="animate-spin" />
                        )
                      : (
                          <Languages size={15} />
                        )}
                  </Button>
                )
              : null}
            {it.url
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => onOpenExternal(it.url)}
                    title="查看原文"
                    className={OP_CLS}
                  >
                    <ExternalLink size={15} />
                  </Button>
                )
              : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export default function RssView() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const [selectedFeed, setSelectedFeed] = useState<string>('all')
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [importingIds, setImportingIds] = useState<Set<string>>(new Set())
  const [translations, setTranslations] = useState<Record<string, string>>({})
  const [translatedShown, setTranslatedShown] = useState<Set<string>>(
    new Set(),
  )
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set())
  // 在飞条目同步集合：state 更新异步，同一条连点时两次处理函数会读到同一份旧 state
  const inFlightRef = useRef<Set<string>>(new Set())
  // 在飞入库同步集合（语义同上）：入库按条目并发，互不阻塞
  const importInFlight = useRef<Set<string>>(new Set())
  const listRef = useRef<ListImperativeAPI | null>(null)
  // 手动刷新状态放在全局 store：切换页面卸载组件后仍保留，切回时据此显示「刷新中」
  const refreshScope = useRssImportStore(s => s.refreshScope)
  const beginRefresh = useRssImportStore(s => s.beginRefresh)
  const endRefresh = useRssImportStore(s => s.endRefresh)
  const refreshing = refreshScope !== null

  const feedsQuery = useQuery({
    queryKey: ['rss-feeds'],
    queryFn: () => window.api.rssListFeeds(),
  })
  const feeds = feedsQuery.data?.feeds ?? []
  // 停用的源在阅读面隐藏：标签、未读、条目均只计启用源
  const enabledFeeds = useMemo(() => feeds.filter(f => f.enabled), [feeds])
  const itemsQuery = useInfiniteQuery({
    queryKey: ['rss-items', selectedFeed, unreadOnly],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      window.api.rssListItems(selectedFeed === 'all'
        ? null
        : selectedFeed, {
        offset: pageParam,
        limit: PAGE_SIZE,
        unreadOnly,
      }),
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, p) => sum + p.items.length, 0)
      return loaded < lastPage.total
        ? loaded
        : undefined
    },
  })
  const items = useMemo(
    () => itemsQuery.data?.pages.flatMap(p => p.items) ?? [],
    [itemsQuery.data],
  )

  const totalUnread = useMemo(
    () => enabledFeeds.reduce((s, f) => s + (f.unreadCount ?? 0), 0),
    [enabledFeeds],
  )

  // 数据集切换（源/未读过滤/内容变化）时清空测量缓存，避免沿用旧行的测量高度
  const rowHeight = useDynamicRowHeight({
    defaultRowHeight: 132,
    key: `${selectedFeed}:${unreadOnly ? 'u' : 'a'}`,
  })

  // 切换源或过滤后回到列表顶部
  useEffect(() => {
    listRef.current?.scrollToRow({ index: 0 })
  }, [selectedFeed, unreadOnly])

  const invalidate = () => {
    void qc.invalidateQueries({
      queryKey: ['rss-feeds'],
    })
    void qc.invalidateQueries({
      queryKey: ['rss-items'],
    })
  }

  // 已读标记的失效合并：连续展开多条未读只触发一轮重取，避免逐条全页 refetch
  const invalidateTimer = useRef<number | null>(null)
  const scheduleInvalidate = () => {
    if (invalidateTimer.current !== null)
      return
    invalidateTimer.current = window.setTimeout(() => {
      invalidateTimer.current = null
      invalidate()
    }, 300)
  }
  useEffect(
    () => () => {
      if (invalidateTimer.current !== null)
        window.clearTimeout(invalidateTimer.current)
    },
    [],
  )

  /** 标记单条已读：非未读直接跳过，失败不阻断阅读 */
  const markRead = async (it: FeedItem) => {
    if (!it.unread)
      return
    try {
      await window.api.rssMarkRead(it.id)
      scheduleInvalidate()
    }
    catch {
      /* 已读落库失败不阻断阅读 */
    }
  }

  /** 展开/收起摘要：展开时若为未读则同时标为已读 */
  const toggleExpand = (it: FeedItem) => {
    const willOpen = !expandedIds.has(it.id)
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (willOpen)
        next.add(it.id)
      else next.delete(it.id)
      return next
    })
    if (willOpen && it.unread)
      void markRead(it)
  }

  /** 刷新：选中「全部」时刷所有启用源；选中具体源时只刷该源。作用域写入全局 store，切换页面后仍显示刷新中 */
  const refresh = async () => {
    if (refreshScope !== null)
      return
    const scope = selectedFeed
    beginRefresh(scope)
    try {
      if (scope === 'all') {
        const r = await window.api.rssRefreshAll()
        if (r.errors > 0)
          toast.error(`${r.errors}/${r.feeds} 个源刷新失败`)
      }
      else {
        const r = await window.api.rssRefreshFeed(scope)
        if (r.error)
          toast.error(`刷新失败：${r.error}`)
      }
      invalidate()
    }
    catch (e) {
      toast.error(`刷新失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      endRefresh()
    }
  }

  const markAll = async () => {
    try {
      await window.api.rssMarkAllRead(
        selectedFeed === 'all'
          ? null
          : selectedFeed,
      )
      invalidate()
    }
    catch (e) {
      toast.error(`操作失败：${String((e as Error)?.message ?? e)}`)
    }
  }

  /** 入库为论文：不同条目各自并发在飞，互不阻塞；同一条在飞期间重复点击忽略（ref 同步判定，state 异步挡不住连点） */
  const importItem = async (it: FeedItem) => {
    if (importInFlight.current.has(it.id))
      return
    importInFlight.current.add(it.id)
    setImportingIds(prev => new Set(prev).add(it.id))
    try {
      const r = await window.api.rssImportItem(it.id)
      if (r.error && r.error !== '已在库') {
        toast.error(r.error)
      }
      else if (r.error === '已在库') {
        toast('已在库')
      }
      else if (r.paper) {
        toast.success('已入库')
        const arxivId = arxivIdFromUrl(r.paper.url ?? '')
        if (settings.autoDownloadPdf === true && arxivId) {
          // 走统一下载入口：Rail 进度行 + 失败状态与 toast
          void startArxivPdfDownload(r.paper.id, arxivId).catch((e: unknown) => {
            toast.error(`PDF 下载失败：${String((e as Error)?.message ?? e)}`)
          })
        }
        void qc.invalidateQueries({
          queryKey: ['papers'],
        })
      }
      invalidate()
    }
    catch (e) {
      toast.error(`入库失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      importInFlight.current.delete(it.id)
      setImportingIds((prev) => {
        const next = new Set(prev)
        next.delete(it.id)
        return next
      })
    }
  }

  /**
   * @description 翻译摘要：有译文则切换原文/译文显示，否则请求主进程翻译后默认显示译文（覆盖原摘要）。
   *  不同条目各自并发在飞；同一条在飞期间重复点击忽略（ref 同步判定，state 异步挡不住连点）。
   */
  const translateItem = async (it: FeedItem) => {
    if (translations[it.id]) {
      setTranslatedShown((prev) => {
        const next = new Set(prev)
        if (next.has(it.id))
          next.delete(it.id)
        else next.add(it.id)
        return next
      })
      return
    }
    if (inFlightRef.current.has(it.id))
      return
    inFlightRef.current.add(it.id)
    setTranslatingIds(prev => new Set(prev).add(it.id))
    try {
      const r = await window.api.rssTranslateItem(it.id)
      if (r.ok && r.text && r.text.trim()) {
        setTranslations(prev => ({ ...prev, [it.id]: r.text as string }))
        setTranslatedShown(prev => new Set(prev).add(it.id))
      }
      else if (r.ok) {
        toast.error('翻译结果为空')
      }
      else {
        toast.error(r.error ?? '翻译失败')
      }
    }
    catch (e) {
      toast.error(`翻译失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      inFlightRef.current.delete(it.id)
      setTranslatingIds((prev) => {
        const next = new Set(prev)
        next.delete(it.id)
        return next
      })
    }
  }

  const openExternal = (url: string) => {
    void window.api.openExternal(url)
  }

  const tabs = [
    {
      id: 'all',
      title: '全部',
      unread: totalUnread,
      error: null as string | null,
    },
    ...enabledFeeds.map(f => ({
      id: f.id,
      title: f.title,
      unread: f.unreadCount ?? 0,
      error: f.lastError,
    })),
  ]

  const rowProps = {
    items,
    expandedIds,
    importingIds,
    translations,
    translatedShown,
    translatingIds,
    onToggle: toggleExpand,
    onImport: importItem,
    onTranslate: translateItem,
    onOpenExternal: openExternal,
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-panel">
      {/* 顶栏：源标签 + 操作 */}
      <div
        className={cn(
          'relative z-[40] flex flex-none items-center gap-2 border-b border-hairline pl-[2.5rem] py-2 pr-titlebar-reserve',
        )}
        data-drag-region
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [-webkit-app-region:drag]">
          {tabs.map((t) => {
            const on = selectedFeed === t.id
            return (
              <Button
                variant="ghost"
                key={t.id}
                type="button"
                onClick={() => {
                  setSelectedFeed(t.id)
                  setExpandedIds(new Set())
                }}
                title={t.error
                  ? `上次刷新失败：${t.error}`
                  : undefined}
                className={cn(
                  'flex h-7 flex-none items-center gap-1.5 rounded-md px-2.5 text-base transition-colors [-webkit-app-region:no-drag]',
                  on
                    ? 'bg-selected text-text'
                    : 'text-muted hover:bg-hover hover:text-text',
                )}
              >
                <span className="max-w-[12rem] truncate">{t.title}</span>
                {t.error
                  ? <span className="h-1.5 w-1.5 flex-none rounded-full bg-danger" />
                  : null}
                {t.unread > 0
                  ? (
                      <span
                        className={cn(
                          'rounded-full px-1.5 text-xs leading-[1.1rem]',
                          on ? 'bg-accent text-white' : 'bg-chipbg text-muted',
                        )}
                      >
                        {t.unread > 99
                          ? '99+'
                          : t.unread}
                      </span>
                    )
                  : null}
              </Button>
            )
          })}
        </div>
        <Button
          variant="ghost"
          type="button"
          onClick={() => setUnreadOnly(v => !v)}
          className={cn(
            'flex h-7 flex-none items-center gap-1 rounded-md px-2 text-sm transition-colors',
            unreadOnly
              ? 'bg-selected text-text'
              : 'text-muted hover:bg-hover hover:text-text',
            '[-webkit-app-region:no-drag]',
          )}
          title="仅看未读"
        >
          仅未读
        </Button>
        <Button
          variant="ghost"
          type="button"
          onClick={() => void markAll()}
          className="flex h-7 flex-none items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-text [-webkit-app-region:no-drag]"
          title="全部已读"
        >
          <CheckCheck size={14} />
          已读
        </Button>
        <Button
          variant="ghost"
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="flex h-7 flex-none items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-text disabled:opacity-60 [-webkit-app-region:no-drag]"
          title={selectedFeed === 'all'
            ? '刷新全部源'
            : '刷新当前源'}
        >
          <RefreshCw size={14} className={cn(refreshing && 'animate-spin')} />
          {refreshing ? '刷新中' : '刷新'}
        </Button>
        <TitlebarControlsSlot />
      </div>

      {/* 条目列表：全宽单列 + 虚拟滚动 */}
      <div className="min-h-0 flex-1">
        {itemsQuery.isLoading
          ? (
              <div className="py-10 text-center text-base text-faint">
                加载中…
              </div>
            )
          : items.length === 0
            ? (
                <div className="flex flex-col items-center gap-2 py-16 text-faint">
                  <Inbox size={28} />
                  <span className="text-base">
                    {unreadOnly ? '没有未读条目' : '暂无订阅内容'}
                  </span>
                </div>
              )
            : (
                <ListAny
                  listRef={listRef}
                  rowComponent={RssRow}
                  rowCount={items.length}
                  rowHeight={rowHeight}
                  rowProps={rowProps}
                  defaultHeight={600}
                  overscanCount={6}
                  onRowsRendered={(visibleRows: { startIndex: number, stopIndex: number }) => {
                    if (
                      visibleRows.stopIndex >= items.length - 5
                      && itemsQuery.hasNextPage
                      && !itemsQuery.isFetchingNextPage
                    ) {
                      void itemsQuery.fetchNextPage()
                    }
                  }}
                  style={{ height: '100%' }}
                />
              )}
      </div>
    </div>
  )
}
