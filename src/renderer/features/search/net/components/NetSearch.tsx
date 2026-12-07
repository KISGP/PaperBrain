import type { MergedSearchItem, ResultView } from '@renderer/features/search/net/lib/aggregate'
import type { SearchHistoryEntry } from '@renderer/features/search/net/store'
import type { SearchFilters } from '@shared/search/filters'
import type { SearchSourceId } from '@shared/search/net/sources'
import type React from 'react'
import type { ReactNode } from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import MathText from '@renderer/components/ui/MathText'
import { SearchField } from '@renderer/components/ui/SearchField'
import Select from '@renderer/components/ui/Select'
import SearchSkeleton from '@renderer/components/widget/SearchSkeleton'
import AdvancedPanel from '@renderer/features/search/net/components/AdvancedPanel'
import PreviewDrawer from '@renderer/features/search/net/components/PreviewDrawer'
import SearchAbstract from '@renderer/features/search/net/components/SearchAbstract'
import { resultView } from '@renderer/features/search/net/lib/aggregate'
import {
  SEARCH_SOURCES,
  SOURCE_BADGE_CLS,
  SOURCE_LABEL,
  sourceAvailable,
  sourceEnabled,
} from '@renderer/features/search/net/lib/sources'
import { useSearchStore } from '@renderer/features/search/net/store'
import { cn } from '@renderer/lib/cn'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { authorsSummary } from '@shared/lib/paperOrder'
import { filtersKey, filtersSummary, hasActiveFilters } from '@shared/search/filters'
import gsap from 'gsap'
import { ChevronDown, Layers, Loader, RefreshCw, Search as SearchIcon, SlidersHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

interface SourceOpt {
  id: SearchSourceId | 'all'
  label: string
  /** 下拉图标（assets 图片路径）；缺省用 icon 兜底 */
  img?: string
  icon?: React.ElementType
}

/**
 * @description 「全部」聚合选项（恒在首位；成员清单由 settings.searchSources 启用集决定）。
 */
const ALL_OPT: SourceOpt = { id: 'all', label: '全部', icon: Layers }

const SRC_IMG = 'block rounded object-contain'
const SRC_ROW_MARK = 'flex h-4.5 w-[1.125rem] items-center justify-center'

function SourceMark({ opt, size = 18 }: { opt: SourceOpt, size?: number }) {
  if (opt.img) {
    return (
      <img
        className={SRC_IMG}
        src={opt.img}
        alt=""
        style={{ width: size, height: size }}
      />
    )
  }
  const Ico = opt.icon || Layers
  return <Ico size={size} />
}

export default function NetSearch({ tabs }: { tabs: ReactNode }) {
  const { settings } = useApp()
  // 结果与搜索状态全部常驻 store（切视图卸载不丢，「恢复」零请求）；preview 为本地 UI 态
  const store = useSearchStore()
  const { q, started, sel, filters, history, queryIds, querySort } = store
  const { advancedOpen: advOpen, setAdvancedOpen } = store
  const layoutAtTop = started || advOpen
  const [preview, setPreview] = useState<MergedSearchItem | null>(null)
  const searchLayoutRef = useRef<HTMLDivElement | null>(null)
  const prevTopRef = useRef<number | null>(null)

  // 启用且可用的源（注册表顺序；设置页开关即时生效于此）
  const enabledDefs = SEARCH_SOURCES.filter(
    d => sourceAvailable(d, settings) && sourceEnabled(settings, d.id),
  )
  const enabledIds = enabledDefs.map(d => d.id)
  // 选中源被禁用后回落「全部」；会话态 sel 保持原值，重新启用后自动恢复
  const effSel = sel === 'all' || enabledIds.includes(sel)
    ? sel
    : 'all'
  const activeIds = effSel === 'all'
    ? enabledIds
    : [effSel]
  const sourceOptions: SourceOpt[] = [
    ALL_OPT,
    ...enabledDefs.map(d => ({
      id: d.id,
      label: d.label,
      img: d.icon ?? undefined,
    })),
  ]

  // 搜索框或高级面板从居中位置切换到顶部时保持连续位移。
  useLayoutEffect(() => {
    if (prevTopRef.current == null || !searchLayoutRef.current)
      return
    const r = searchLayoutRef.current.getBoundingClientRect()
    const dy = prevTopRef.current - r.top
    prevTopRef.current = null
    if (Math.abs(dy) < 1)
      return
    if (
      isUiMotionReduced()
    )
      return
    gsap.fromTo(
      searchLayoutRef.current,
      { y: dy },
      {
        y: 0,
        duration: 0.36,
        ease: 'power2.out',
        clearProps: 'transform',
      },
    )
  }, [layoutAtTop])

  // 提交和历史记录共用网络查询入口。
  const doRun = (word: string, runFilters?: SearchFilters) => {
    const f = runFilters ?? filters
    if (!word.trim() && !hasActiveFilters(f))
      return
    if (!layoutAtTop && searchLayoutRef.current)
      prevTopRef.current = searchLayoutRef.current.getBoundingClientRect().top
    store.runSearch(word, activeIds, f)
  }

  const submit = (e?: React.FormEvent) => {
    if (e)
      e.preventDefault()
    doRun(q)
  }

  // 高级面板开合：展开时主框词迁入条件首行（任意字段，词条由面板接管），无条件行时播一行空占位；收起时条件留存不回写主框
  const toggleAdv = () => {
    if (!started && searchLayoutRef.current)
      prevTopRef.current = searchLayoutRef.current.getBoundingClientRect().top
    if (!advOpen) {
      const w = q.trim()
      const conds = filters.conditions ?? []
      if (w) {
        store.setFilters({
          ...filters,
          conditions: [
            { field: 'all', text: w },
            ...conds,
          ],
        })
        store.setQ('')
      }
      else if (!conds.length) {
        store.setFilters({
          ...filters,
          conditions: [
            { field: 'all', text: '' },
          ],
        })
      }
    }
    setAdvancedOpen(!advOpen)
  }

  // 点历史条目：面板展开时词同样迁入条件首行；否则原样还原筛选重搜
  const restoreHistory = (h: SearchHistoryEntry) => {
    const w = h.word.trim()
    if (advOpen && w) {
      const merged: SearchFilters = {
        ...h.filters,
        conditions: [
          { field: 'all', text: w },
          ...(h.filters.conditions ?? []),
        ],
      }
      store.setFilters(merged)
      store.setQ('')
      doRun('', merged)
    }
    else {
      store.setFilters(h.filters)
      doRun(h.word, h.filters)
    }
  }

  const view: ResultView = resultView({
    sel: effSel,
    enabledDefs,
    queryIds,
    querySort,
    sources: store.sources,
  })
  const { viewIds, list, loading, anyMore, sourceError, sortNote } = view
  const loadMore = () => store.loadMore(viewIds)
  const showSkeleton = loading && list.length === 0
  const showBadge = effSel === 'all'
  // 单源模式切到未参与本轮检索的源（能力过滤掉或搜索时未启用）
  const sourceSkipped
    = started && effSel !== 'all' && !queryIds.includes(effSel)

  const curOpt = sourceOptions.find(o => o.id === effSel) || sourceOptions[0]
  const placeholder
    = effSel === 'all'
      ? `搜索 ${enabledDefs.map(d => d.label).join('、')} 上的论文…`
      : `在 ${curOpt.label} 搜索论文…`
  const renderSourceSelector = (showLabel: boolean) => (
    <Select
      ariaLabel="选择检索范围"
      value={effSel}
      options={sourceOptions.map(opt => ({
        value: opt.id,
        label: opt.label,
        mark: (
          <span className={SRC_ROW_MARK}>
            <SourceMark opt={opt} size={17} />
          </span>
        ),
      }))}
      onChange={(v) => {
        store.setSel(v as SourceOpt['id'])
      }}
      contentClassName="min-w-[10.5rem]"
      trigger={(
        <Button
          variant="ghost"
          type="button"
          size="icon"
          className={cn(
            'flex-none rounded-full active:bg-active [&_svg]:size-4.5',
            showLabel ? 'w-auto gap-2 px-2' : 'mr-0.5 w-8.5',
          )}
          title={effSel === 'all'
            ? '全部来源'
            : curOpt.label}
        >
          <SourceMark opt={curOpt} size={18} />
          {showLabel
            ? <span className="text-sm text-text">{curOpt.label}</span>
            : null}
          {showLabel
            ? <ChevronDown size={14} />
            : null}
        </Button>
      )}
    />
  )
  const searchForm = (
    <form onSubmit={submit} role="search">
      <SearchField
        size="hero"
        icon={renderSourceSelector(false)}
        value={q}
        onChange={e => store.setQ(e.target.value)}
        placeholder={placeholder}
        aria-label="搜索网络论文"
      >
        <Button
          variant="ghost"
          type="button"
          size="icon"
          className={cn(
            'flex-none rounded-full active:bg-active',
            hasActiveFilters(filters) && 'text-primary',
          )}
          aria-label="高级搜索"
          aria-expanded={advOpen ? 'true' : 'false'}
          title={advOpen ? '收起高级搜索' : '高级搜索'}
          onClick={toggleAdv}
        >
          <SlidersHorizontal />
        </Button>
        <Button
          type="submit"
          size="icon"
          className="size-10 flex-none rounded-full p-0"
          aria-label="搜索"
          title="搜索"
        >
          <SearchIcon />
        </Button>
      </SearchField>
    </form>
  )
  const advPanel = (
    <AdvancedPanel
      filters={filters}
      onChange={store.setFilters}
      sourceIds={effSel === 'all'
        ? enabledIds
        : [effSel]}
      sourceSelector={renderSourceSelector(true)}
      onClose={toggleAdv}
      onSubmit={() => doRun('', filters)}
    />
  )
  return (
    <div className="absolute inset-0 flex overflow-hidden bg-panel">
      <div className="relative min-h-0 min-w-0 flex-1 overflow-auto">
        <div className={cn('relative mx-auto box-border min-h-full max-w-205 px-6', layoutAtTop && 'pt-4 pb-16')}>
          <div
            className={cn(
              'relative',
              layoutAtTop
                ? 'mb-3'
                : 'absolute inset-x-6 top-1/2 -translate-y-1/2 max-[700px]:static max-[700px]:mt-[calc(50vh-1.6875rem)] max-[700px]:translate-y-0',
            )}
            ref={searchLayoutRef}
          >
            {advOpen
              ? (
                  <>
                    <div className="mb-3">{tabs}</div>
                    {advPanel}
                  </>
                )
              : (
                  <>
                    {!started
                      ? (
                          <div className="absolute inset-x-0 bottom-[calc(100%+0.75rem)] max-[700px]:bottom-[calc(100%+0.5rem)]">
                            {tabs}
                          </div>
                        )
                      : (
                          <div className="mb-3">{tabs}</div>
                        )}
                    {searchForm}
                  </>
                )}
          </div>
          <div className={cn(
            layoutAtTop
              ? 'relative'
              : 'absolute inset-x-0 top-[calc(50%+3.5rem)] px-6 max-[700px]:static max-[700px]:mt-6',
          )}
          >
            {/* 最近搜索：条目 = 词 + 筛选快照，点击完整还原筛选重搜（纯筛选无词条目显示筛选摘要） */}
            {history.length > 0
              ? (
                  <div className="mx-0.5 mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-sm text-faint">最近搜索</span>
                    {history.map((h: SearchHistoryEntry) => (
                      <Button
                        variant="ghost"
                        size="sm"
                        key={`${h.word}\n${filtersKey(h.filters)}`}
                        type="button"
                        className="rounded-full"
                        onClick={() => restoreHistory(h)}
                      >
                        {h.word || filtersSummary(h.filters)}
                      </Button>
                    ))}
                  </div>
                )
              : null}

            {started
              ? (
                  <>
                    <div className="mx-0.5 mt-3 mb-1 text-sm text-faint">
                      {sourceSkipped
                        ? '本轮检索未包含该来源'
                        : loading
                          ? list.length
                            ? `搜索中…（已 ${list.length} 条）`
                            : '搜索中…'
                          : `共 ${list.length} 条结果`}
                    </div>
                    {sortNote
                      ? (
                          <div className="mx-0.5 mb-1 text-sm leading-normal text-faint">
                            {sortNote}
                          </div>
                        )
                      : null}

                    {showSkeleton
                      ? (
                          <SearchSkeleton />
                        )
                      : (
                          <>
                            {list.length
                              ? (
                                  <ul className="m-0 list-none p-0">
                                    {list.map((it) => {
                                      const abs = it.abstract || ''
                                      const citeText
                                        = typeof it.cited_by === 'number'
                                          ? `被引 ${it.cited_by}${
                                            showBadge && it.__citationSource
                                              ? `（${SOURCE_LABEL[it.__citationSource] ?? it.__citationSource}）`
                                              : ''}`
                                          : ''
                                      const citeTitle
                                        = Object.keys(it.__citations).length > 1
                                          ? Object.entries(it.__citations)
                                              .map(([s, n]) => `${SOURCE_LABEL[s] ?? s} ${n}`)
                                              .join('；')
                                          : undefined
                                      return (
                                        <li
                                          className="group relative rounded-md border-t border-hairline first:border-t-0 hover:bg-hover active:bg-active"
                                          key={it.__key}
                                        >
                                          <div
                                            className="flex w-full cursor-pointer flex-col gap-1 rounded-md border-0 bg-transparent p-2.5 text-left font-pb hover:bg-transparent active:bg-transparent"
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => setPreview(it)}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault()
                                                setPreview(it)
                                              }
                                            }}
                                            title={it.url || it.doi || it.title}
                                          >
                                            <span className="flex items-start gap-2">
                                              <span className="min-w-0 flex-1 text-md leading-[1.4] text-text">
                                                <MathText text={it.title} />
                                              </span>
                                              {showBadge
                                                ? (
                                                    <span className="mt-px flex flex-none items-center gap-1">
                                                      <span
                                                        className={cn(
                                                          'inline-flex h-4.5 items-center rounded px-1.5 text-xs leading-none font-medium ',
                                                          SOURCE_BADGE_CLS[it.__source] || '',
                                                        )}
                                                      >
                                                        {SOURCE_LABEL[it.__source] ?? it.__source}
                                                      </span>
                                                      {it.__sources.length > 1
                                                        ? (
                                                            <span
                                                              className="inline-flex h-4.5 items-center rounded bg-[#f0eeea] px-[0.3rem] text-xs leading-none font-medium text-muted"
                                                              title={it.__sources
                                                                .map(s => SOURCE_LABEL[s] ?? s)
                                                                .join('、')}
                                                            >
                                                              +
                                                              {it.__sources.length - 1}
                                                            </span>
                                                          )
                                                        : null}
                                                    </span>
                                                  )
                                                : null}
                                            </span>
                                            <span
                                              className="text-sm leading-[1.4] text-muted"
                                              title={citeTitle}
                                            >
                                              {[
                                                authorsSummary(it.authors),
                                                it.venue,
                                                it.year,
                                                citeText,
                                              ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                            </span>
                                          </div>

                                          {abs
                                            ? <SearchAbstract text={abs} />
                                            : null}
                                        </li>
                                      )
                                    })}
                                  </ul>
                                )
                              : (
                                  <div className="mx-0.5 my-1.5 flex items-center gap-2 text-base text-muted">
                                    <span>
                                      {sourceSkipped
                                        ? '该来源未参与本轮检索，提交搜索后显示其结果。'
                                        : sourceError
                                          ? `检索失败：${sourceError}`
                                          : '无结果'}
                                    </span>
                                    {sourceError
                                      ? (
                                          <Button
                                            variant="ghost"
                                            type="button"
                                            size="sm"
                                            onClick={() => store.retry(viewIds)}
                                          >
                                            <RefreshCw />
                                            重试
                                          </Button>
                                        )
                                      : null}
                                  </div>
                                )}

                            {anyMore
                              ? (
                                  <div className="flex justify-center pt-2.5 pb-0.5">
                                    <Button
                                      variant="ghost"
                                      type="button"
                                      onClick={loadMore}
                                      disabled={loading}
                                    >
                                      {loading
                                        ? <Loader className="animate-spin" />
                                        : <ChevronDown />}
                                      {loading ? '加载中…' : '加载更多'}
                                    </Button>
                                  </div>
                                )
                              : null}
                          </>
                        )}
                  </>
                )
              : null}
          </div>
        </div>
      </div>
      {preview
        ? (
            <PreviewDrawer item={preview} onClosed={() => setPreview(null)} />
          )
        : null}
    </div>
  )
}
