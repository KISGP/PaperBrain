import type { SearchSourceId } from '@shared/search-net/sources'
import type { SearchItem } from '@shared/search-net/types'
import type React from 'react'
import type { ReactNode } from 'react'
import type { SearchFilters } from '../../../../shared/arxiv/domain'
import type { MergedSearchItem } from '../lib/aggregate'
import type { SearchHistoryEntry } from '../store/index'
import {
  sourceCapabilities,
  sourceSupportsSort,
} from '@shared/search-net/capabilities'
import gsap from 'gsap'
import {
  Check,
  ChevronDown,
  Layers,
  Search as SearchIcon,
  SlidersHorizontal,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import MathText from '@/components/ui/MathText'
import SearchSkeleton from '@/components/widget/SearchSkeleton'
import { cn } from '@/lib/cn'
import { isUiMotionReduced } from '@/lib/motion'
import {
  filtersKey,
  filtersSummary,
  hasActiveFilters,

} from '../../../../shared/arxiv/domain'
import { aggregateItems } from '../lib/aggregate'
import {
  SEARCH_SOURCES,
  sourceAvailable,
  sourceEnabled,
} from '../lib/sources'
import { useSearchStore } from '../store/index'
import AdvancedPanel from './AdvancedPanel'
import PreviewDrawer from './PreviewDrawer'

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

const BADGE_LABEL: Record<string, string> = Object.fromEntries(
  SEARCH_SOURCES.map(d => [d.id, d.label]),
)
const BADGE_CLS: Record<string, string> = Object.fromEntries(
  SEARCH_SOURCES.map(d => [d.id, d.badgeCls]),
)

const SRC_IMG = 'block rounded object-contain'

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

const ABSTRACT_BASE
  = 'm-0 block max-h-[3.2em] cursor-auto select-text overflow-hidden p-0 text-base leading-[1.6] text-muted'

function SearchAbstract({ text }: { text: string }) {
  const [exp, setExp] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const ref = useRef<HTMLParagraphElement | null>(null)

  useLayoutEffect(() => {
    if (exp)
      return
    const el = ref.current
    if (!el)
      return
    setOverflows(el.scrollHeight - el.clientHeight > 1)
  }, [text, exp])

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    const el = ref.current
    if (!exp) {
      if (el) {
        el.style.transition = 'max-height .28s cubic-bezier(0.16, 1, 0.3, 1)'
        el.style.maxHeight = `${el.scrollHeight}px`
      }
      setExp(true)
    }
    else {
      if (el) {
        el.style.transition = 'none'
        el.style.maxHeight = ''
      }
      setExp(false)
      requestAnimationFrame(() => {
        if (ref.current)
          ref.current.style.transition = ''
      })
    }
  }

  return (
    <div className="relative px-2.5 pb-1">
      <p ref={ref} className={cn(ABSTRACT_BASE, !exp && 'line-clamp-2')}>
        <MathText text={text} />
      </p>
      {overflows
        ? (
            <Button
              variant="link"
              type="button"
              className="absolute bottom-0 right-0 m-0 h-[1.6em] cursor-pointer border-0 bg-panel px-[0.125rem] pl-[0.625rem] font-pb text-sm leading-[1.6em] text-accent hover:underline group-hover:bg-hover group-active:bg-active"
              onClick={toggle}
            >
              {exp ? '收起' : '展开'}
            </Button>
          )
        : null}
    </div>
  )
}

export default function NetSearch({ tabs }: { tabs: ReactNode }) {
  const { settings } = useApp()
  // 结果与搜索状态全部常驻 store（切视图卸载不丢，「恢复」零请求）；menuOpen/preview 为本地 UI 态
  const store = useSearchStore()
  const { q, started, sel, sources, filters, history, queryIds, querySort }
    = store
  const [menuOpen, setMenuOpen] = useState(false)
  const { advancedOpen: advOpen, setAdvancedOpen } = store
  const layoutAtTop = started || advOpen
  const [preview, setPreview] = useState<MergedSearchItem | null>(null)
  const srcRef = useRef<HTMLDivElement | null>(null)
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
  useEffect(() => {
    if (!menuOpen)
      return
    const onDown = (e: MouseEvent) => {
      if (srcRef.current && !srcRef.current.contains(e.target as Node))
        setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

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

  // 展示范围 = 本轮实际检索的源 ∩ 当前启用集；单源模式再收窄到所选源（未参与本轮检索则为空）
  const viewIds
    = effSel === 'all'
      ? queryIds.filter(id => enabledIds.includes(id as SearchSourceId))
      : queryIds.filter(id => id === effSel)
  const loadMore = () => store.loadMore(viewIds)
  const bySource: Record<string, SearchItem[]> = {}
  for (const id of viewIds) bySource[id] = sources[id]?.items || []
  const list = aggregateItems(viewIds, bySource, querySort)
  const loading = viewIds.some(id => sources[id]?.loading)
  const anyMore = viewIds.some(id => sources[id]?.hasMore)
  const sourceError = viewIds.map(id => sources[id]?.error).find(Boolean) ?? ''
  const showSkeleton = loading && list.length === 0
  const showBadge = effSel === 'all'
  // 单源模式切到未参与本轮检索的源（能力过滤掉或搜索时未启用）
  const sourceSkipped
    = started && effSel !== 'all' && !queryIds.includes(effSel)
  // 更新日期排序只含真实提供更新日期的来源，其余来源不参与本次检索
  const sortNote = (() => {
    if (querySort !== 'updatedDesc' || effSel !== 'all')
      return null
    const supporting = enabledDefs
      .filter((d) => {
        const caps = sourceCapabilities(d.id)
        return caps
          ? sourceSupportsSort(caps, 'updatedDesc')
          : false
      })
      .map(d => d.label)
    return supporting.length
      ? `更新日期排序仅含 ${supporting.join('、')} 的结果，其他来源不提供更新日期。`
      : '没有来源支持更新日期排序。'
  })()

  const curOpt = sourceOptions.find(o => o.id === effSel) || sourceOptions[0]
  const placeholder
    = effSel === 'all'
      ? `搜索 ${enabledDefs.map(d => d.label).join('、')} 上的论文…`
      : `在 ${curOpt.label} 搜索论文…`
  const renderSourceSelector = (showLabel: boolean) => (
    <div className="relative flex flex-none items-center" ref={srcRef}>
      <Button
        variant="ghost"
        type="button"
        className={cn(
          'flex h-8 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-text active:bg-active',
          showLabel ? 'gap-2 px-2' : 'mr-0.5 w-[2.125rem] rounded-full',
        )}
        aria-label="选择检索范围"
        aria-haspopup="listbox"
        aria-expanded={menuOpen ? 'true' : 'false'}
        title={effSel === 'all'
          ? '全部来源'
          : curOpt.label}
        onClick={() => setMenuOpen(v => !v)}
      >
        <SourceMark opt={curOpt} size={18} />
        {showLabel
          ? <span className="text-sm text-text">{curOpt.label}</span>
          : null}
        {showLabel
          ? <ChevronDown size={14} />
          : null}
      </Button>
      {menuOpen
        ? (
            <div
              className="absolute left-0 top-[calc(100%+6px)] z-40 min-w-[10.5rem] rounded-lg border border-panel-border bg-panel p-1 shadow-pb-float"
              role="listbox"
              aria-label="选择检索范围"
            >
              {sourceOptions.map((opt) => {
                const on = opt.id === effSel
                return (
                  <Button
                    variant="ghost"
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={
                      `flex w-full items-center gap-2 rounded-md border-0 bg-transparent px-2 py-1.75 text-left text-base text-text hover:bg-hover${
                        on ? ' bg-hover font-medium' : ''}`
                    }
                    onClick={() => {
                      store.setSel(opt.id)
                      setMenuOpen(false)
                    }}
                  >
                    <span className="flex h-[1.125rem] w-[1.125rem] items-center justify-center">
                      <SourceMark opt={opt} size={17} />
                    </span>
                    <span className="flex-1">{opt.label}</span>
                    {on
                      ? <Check size={14} className="text-primary" />
                      : null}
                  </Button>
                )
              })}
            </div>
          )
        : null}
    </div>
  )
  const searchFormInner = (
    <>
      {renderSourceSelector(false)}

      {!advOpen
        ? (
            <input
              className="h-full min-w-0 flex-1 border-0 bg-transparent font-pb text-lg text-text outline-none placeholder:text-faint"
              value={q}
              onChange={e => store.setQ(e.target.value)}
              placeholder={placeholder}
              aria-label="搜索网络论文"
            />
          )
        : null}
      <Button
        variant="ghost"
        type="button"
        className={
          `flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 active:bg-active ${
            hasActiveFilters(filters)
              ? 'text-primary'
              : 'text-muted hover:bg-hover hover:text-text'}`
        }
        aria-label="高级搜索"
        aria-expanded={advOpen ? 'true' : 'false'}
        title={advOpen ? '收起高级搜索' : '高级搜索'}
        onClick={toggleAdv}
      >
        <SlidersHorizontal size={16} />
      </Button>
      <Button
        type="submit"
        variant="ghost"
        size="icon"
        className="size-10 flex-none rounded-full bg-accent p-0 text-white hover:bg-accent/90 hover:text-white active:bg-accent/80"
        aria-label="搜索"
        title="搜索"
      >
        <SearchIcon size={16} />
      </Button>
    </>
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
        <div className={cn('relative mx-auto box-border min-h-full max-w-[51.25rem] px-6', layoutAtTop && 'pb-16 pt-4')}>
          <div
            className={cn(
              'relative',
              layoutAtTop
                ? 'mb-3'
                : 'absolute left-6 right-6 top-1/2 -translate-y-1/2 max-[700px]:static max-[700px]:mt-[calc(50vh-1.6875rem)] max-[700px]:translate-y-0',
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
                          <div className="absolute bottom-[calc(100%+0.75rem)] left-0 right-0 max-[700px]:bottom-[calc(100%+0.5rem)]">
                            {tabs}
                          </div>
                        )
                      : (
                          <div className="mb-3">{tabs}</div>
                        )}
                    <form
                      className="relative flex h-[3.375rem] items-center gap-2 rounded-full border border-panel-border bg-panel px-2 pl-3 shadow-sm transition focus-within:border-accent-line"
                      onSubmit={submit}
                      role="search"
                    >
                      {searchFormInner}
                    </form>
                  </>
                )}
          </div>
          <div className={cn(
            layoutAtTop
              ? 'relative'
              : 'absolute left-0 right-0 top-[calc(50%+3.5rem)] px-6 max-[700px]:static max-[700px]:mt-6',
          )}
          >
            {/* 最近搜索：条目 = 词 + 筛选快照，点击完整还原筛选重搜（纯筛选无词条目显示筛选摘要） */}
            {history.length > 0
              ? (
                  <div className="mx-0.5 mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-sm text-faint">最近搜索</span>
                    {history.map((h: SearchHistoryEntry) => (
                      <Button
                        variant="outline"
                        key={`${h.word}\n${filtersKey(h.filters)}`}
                        type="button"
                        className="h-[1.5rem] cursor-pointer rounded-full border border-panel-border bg-transparent px-2.5 text-sm text-muted hover:border-accent-line hover:text-text"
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
                    <div className="mx-0.5 mb-1 mt-3 text-sm text-faint">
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
                          <div className="mx-0.5 mb-1 text-sm leading-[1.5] text-faint">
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
                                              ? `（${BADGE_LABEL[it.__citationSource] ?? it.__citationSource}）`
                                              : ''}`
                                          : ''
                                      const citeTitle
                                        = Object.keys(it.__citations).length > 1
                                          ? Object.entries(it.__citations)
                                              .map(([s, n]) => `${BADGE_LABEL[s] ?? s} ${n}`)
                                              .join('；')
                                          : undefined
                                      return (
                                        <li
                                          className="group relative rounded-md border-t border-hairline first:border-t-0 hover:bg-hover active:bg-active"
                                          key={it.__key}
                                        >
                                          <div
                                            className="flex w-full cursor-pointer flex-col gap-1 rounded-md border-0 bg-transparent p-[0.625rem] text-left font-pb hover:bg-transparent active:bg-transparent"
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
                                                          'inline-flex h-[1.125rem] items-center rounded px-1.5 text-xs font-medium leading-none ',
                                                          BADGE_CLS[it.__source] || '',
                                                        )}
                                                      >
                                                        {BADGE_LABEL[it.__source] ?? it.__source}
                                                      </span>
                                                      {it.__sources.length > 1
                                                        ? (
                                                            <span
                                                              className="inline-flex h-[1.125rem] items-center rounded bg-[#f0eeea] px-[0.3rem] text-xs font-medium leading-none text-muted"
                                                              title={it.__sources
                                                                .map(s => BADGE_LABEL[s] ?? s)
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
                                                (it.authors || []).slice(0, 3).join(', ')
                                                + ((it.authors || []).length > 3
                                                  ? ' 等'
                                                  : ''),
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
                                            variant="outline"
                                            type="button"
                                            className="h-[1.75rem] rounded-md px-2 text-sm"
                                            onClick={() => store.retry(viewIds)}
                                          >
                                            重试
                                          </Button>
                                        )
                                      : null}
                                  </div>
                                )}

                            {anyMore
                              ? (
                                  <div className="flex justify-center pb-0.5 pt-[0.625rem]">
                                    <Button
                                      variant="outline"
                                      type="button"
                                      className="h-[1.875rem] cursor-pointer rounded-md border border-panel-border bg-transparent px-[0.875rem] font-pb text-base text-muted hover:bg-hover active:bg-active disabled:cursor-default disabled:opacity-60"
                                      onClick={loadMore}
                                      disabled={loading}
                                    >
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
