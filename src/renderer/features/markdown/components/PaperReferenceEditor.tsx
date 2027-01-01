import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { type PaperReferenceSuggestion, paperReferenceSuggestion } from '@renderer/features/markdown/tiptap/paperReferenceSuggestion'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { PaperReferenceEditor as skin } from '@renderer/themes/parts/markdown'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import Surface from '@renderer/themes/Surface'
import { authorsSummary } from '@shared/lib/paperOrder'
import { isPaperReferenceId, paperIdFromReference, paperReferenceHref, type PaperReferenceInfo } from '@shared/lib/paperReference'
import { type Paper } from '@shared/types'
import { type Editor } from '@tiptap/react'
import { BookOpen, List as ListIcon } from 'lucide-react'
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import { List, useDynamicRowHeight } from 'react-window'

const PAGE_SIZE = 30
const SEARCH_DELAY = 160
const CARD_CLOSE_DELAY = 180
const LISTBOX_ID = 'paper-reference-suggestions'

interface SearchResult {
  query: string
  rows: Paper[]
  total: number
  status: 'loading' | 'ready' | 'error'
  loadingMore?: boolean
  moreError?: boolean
}

interface ReferenceCard {
  id: string
  anchor: HTMLAnchorElement
  label: string
}

interface CardData {
  id: string
  paper: PaperReferenceInfo | null
  status: 'loading' | 'ready' | 'error'
}

type AnchorRect = Pick<DOMRect, 'left' | 'top' | 'bottom'>

interface SuggestionRowProps {
  rows: Paper[]
  activeIndex: number
  select: (index: number) => void
  insert: (paper: Paper) => void
}

function SuggestionRow({ index, style, rows, activeIndex, select, insert }: SuggestionRowProps & { index: number, style: CSSProperties }) {
  const paper = rows[index]
  return (
    <div style={style} className={skin.container}>
      <Button
        id={`${LISTBOX_ID}-${index}`}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={index === activeIndex}
        disabled={!isPaperReferenceId(paper.id)}
        variant="ghost"
        className={cn('h-auto w-full flex-col items-start text-left whitespace-normal', skin.action, index === activeIndex
          ? skin.ButtonBgActive
          : '')}
        onMouseEnter={() => select(index)}
        onClick={() => insert(paper)}
      >
        <span className={skin.label}>{paper.title || '未命名论文'}</span>
        <span className={cn('max-w-full', skin.hint)}>
          {[
            authorsSummary(paper.authors),
            paper.year,
          ].filter(Boolean).join(' · ')}
        </span>
      </Button>
    </div>
  )
}

function SuggestionList({ rows, activeIndex, select, insert, onEnd, height, scrollRequest }: SuggestionRowProps & {
  onEnd: () => void
  height: number
  scrollRequest: { index: number } | null
}) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const listRef = useRef<import('react-window').ListImperativeAPI>(null)
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: 64 })
  useLayoutEffect(() => {
    if (scrollRequest)
      listRef.current?.scrollToRow({ index: scrollRequest.index, align: 'smart' })
  }, [scrollRequest, viewport])
  return (
    <div id={LISTBOX_ID} role="listbox" aria-label="本地论文" style={{ height }}>
      <ScrollPane className="size-full" viewportRef={setViewport}>
        {viewport && (
          <List<SuggestionRowProps>
            listRef={listRef}
            scrollElement={viewport}
            rowComponent={SuggestionRow}
            rowCount={rows.length}
            rowHeight={rowHeight}
            rowProps={{ rows, activeIndex, select, insert }}
            overscanCount={4}
            onRowsRendered={({ stopIndex }) => {
              if (stopIndex >= rows.length - 5)
                onEnd()
            }}
          />
        )}
      </ScrollPane>
    </div>
  )
}

function suggestionKey(suggestion: PaperReferenceSuggestion): string {
  return `${suggestion.from}:${suggestion.query}`
}

function referenceAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof Element))
    return null
  const anchor = target.closest<HTMLAnchorElement>('a[href]')
  return anchor && paperIdFromReference(anchor.getAttribute('href'))
    ? anchor
    : null
}

function useFloatingPosition(getRect: (() => AnchorRect | null) | null, width: number, height: number) {
  const [position, setPosition] = useState<CSSProperties | null>(null)
  useLayoutEffect(() => {
    if (!getRect)
      return
    const update = () => {
      const rect = getRect()
      if (!rect || rect.bottom < 0 || rect.top > window.innerHeight) {
        setPosition(null)
        return
      }
      const gap = 4
      const margin = 8
      const availableBelow = window.innerHeight - rect.bottom - gap - margin
      const availableAbove = rect.top - gap - margin
      const above = availableBelow < height && availableAbove > availableBelow
      const actualWidth = Math.min(width, Math.max(0, window.innerWidth - margin * 2))
      const next: CSSProperties = {
        position: 'fixed',
        width: actualWidth,
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - actualWidth - margin)),
        maxHeight: Math.max(0, Math.min(height, above ? availableAbove : availableBelow)),
        ...(above
          ? { bottom: window.innerHeight - rect.top + gap }
          : { top: rect.bottom + gap }),
        zIndex: OVERLAY_Z.picker,
      }
      setPosition(previous => previous && Object.keys(next).every(
        key => previous[key as keyof CSSProperties] === next[key as keyof CSSProperties],
      ) && Object.keys(previous).length === Object.keys(next).length
        ? previous
        : next)
    }
    const frame = requestAnimationFrame(update)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [getRect, width, height])
  return getRect ? position : null
}

/**
 * @description 为阅读窗笔记提供本地论文候选与引用悬浮操作。
 */
export function PaperReferenceEditor({ editor, children }: { editor: Editor | null, children: ReactNode }) {
  const [suggestion, setSuggestion] = useState<PaperReferenceSuggestion | null>(null)
  const [result, setResult] = useState<SearchResult | null>(null)
  const [active, setActive] = useState({ query: '', index: 0 })
  const [scrollRequest, setScrollRequest] = useState<{ query: string, index: number } | null>(null)
  const [retry, setRetry] = useState(0)
  const [card, setCard] = useState<ReferenceCard | null>(null)
  const [cardData, setCardData] = useState<CardData | null>(null)
  const [actionPending, setActionPending] = useState(false)
  const dismissedRef = useRef<number | null>(null)
  const searchGenerationRef = useRef(0)
  const morePendingRef = useRef(false)
  const advanceAfterLoadRef = useRef(false)
  const actionLockRef = useRef(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!editor)
      return
    const refresh = () => {
      const next = editor.isFocused
        ? paperReferenceSuggestion(editor.state)
        : null
      if (!next) {
        dismissedRef.current = null
        setSuggestion(null)
      }
      else if (dismissedRef.current !== next.from) {
        dismissedRef.current = null
        setSuggestion(previous => previous && previous.from === next.from && previous.to === next.to
          && previous.query === next.query
          ? previous
          : next)
      }
    }
    const blur = () => {
      dismissedRef.current = null
      setSuggestion(null)
    }
    editor.on('transaction', refresh)
    editor.on('focus', refresh)
    editor.on('blur', blur)
    return () => {
      editor.off('transaction', refresh)
      editor.off('focus', refresh)
      editor.off('blur', blur)
    }
  }, [editor])

  const query = suggestion?.query ?? null
  useEffect(() => {
    const generation = ++searchGenerationRef.current
    morePendingRef.current = false
    advanceAfterLoadRef.current = false
    if (query === null)
      return
    const timer = window.setTimeout(() => {
      setResult({
        query,
        rows: [],
        total: 0,
        status: 'loading',
      })
      void window.api.papersQuery({
        referenceSearch: true,
        offset: 0,
        limit: PAGE_SIZE,
        sort: null,
        dir: 'asc',
        filter: { text: query.trim() || null },
      }).then((page) => {
        if (generation === searchGenerationRef.current) {
          setResult({
            query,
            rows: page.rows,
            total: page.total,
            status: 'ready',
          })
        }
      }).catch((error: unknown) => {
        if (generation !== searchGenerationRef.current)
          return
        logger().warn('[paper-reference] 搜索论文失败', error)
        setResult({
          query,
          rows: [],
          total: 0,
          status: 'error',
        })
      })
    }, query ? SEARCH_DELAY : 0)
    return () => {
      window.clearTimeout(timer)
      searchGenerationRef.current += 1
    }
  }, [query, retry])

  const loadMore = (advance = false) => {
    if (morePendingRef.current) {
      advanceAfterLoadRef.current ||= advance
      return
    }
    if (!result || result.query !== query || result.status !== 'ready')
      return
    const generation = searchGenerationRef.current
    const current = result
    morePendingRef.current = true
    advanceAfterLoadRef.current = advance
    setResult({ ...current, loadingMore: true, moreError: false })
    void window.api.papersQuery({
      referenceSearch: true,
      offset: current.rows.length,
      limit: PAGE_SIZE,
      sort: null,
      dir: 'asc',
      filter: { text: current.query.trim() || null },
    }).then((page) => {
      if (generation === searchGenerationRef.current) {
        if (advanceAfterLoadRef.current && page.rows.length) {
          setActive(previous => previous.query === current.query && previous.index === current.rows.length - 1
            ? { query: current.query, index: current.rows.length }
            : previous)
          setScrollRequest({ query: current.query, index: current.rows.length })
        }
        setResult({
          ...current,
          rows: [
            ...current.rows,
            ...page.rows,
          ],
          total: page.rows.length ? page.total : current.rows.length,
          loadingMore: false,
          moreError: false,
        })
      }
    }).catch((error: unknown) => {
      if (generation === searchGenerationRef.current) {
        logger().warn('[paper-reference] 加载更多论文失败', error)
        setResult({ ...current, loadingMore: false, moreError: true })
      }
    }).finally(() => {
      if (generation === searchGenerationRef.current)
        morePendingRef.current = false
    })
  }

  const currentResult = result?.query === query
    ? result
    : null
  const rows = currentResult?.rows ?? []
  const activeIndex = active.query === query
    ? Math.min(active.index, Math.max(0, rows.length - 1))
    : 0
  const suggestionsOpen = !!suggestion
  useEffect(() => {
    if (!editor || editor.isDestroyed || !suggestionsOpen)
      return
    const dom = editor.view.dom
    dom.setAttribute('aria-autocomplete', 'list')
    dom.setAttribute('aria-controls', LISTBOX_ID)
    if (rows.length)
      dom.setAttribute('aria-activedescendant', `${LISTBOX_ID}-${activeIndex}`)
    return () => {
      dom.removeAttribute('aria-autocomplete')
      dom.removeAttribute('aria-controls')
      dom.removeAttribute('aria-activedescendant')
    }
  }, [
    editor,
    suggestionsOpen,
    activeIndex,
    rows.length,
  ])

  const insert = (paper: Paper) => {
    if (!editor || !suggestion || !isPaperReferenceId(paper.id))
      return
    const latest = paperReferenceSuggestion(editor.state)
    if (!latest || suggestionKey(latest) !== suggestionKey(suggestion) || latest.to !== suggestion.to)
      return
    const title = paper.title?.replace(/\s+/g, ' ').trim() || '未命名论文'
    editor.chain().focus().insertContentAt(
      { from: latest.from, to: latest.to },
      [
        {
          type: 'text',
          text: title,
          marks: [
            {
              type: 'hyperlink',
              attrs: {
                href: paperReferenceHref(paper.id),
              },
            },
          ],
        },
        { type: 'text', text: ' ' },
      ],
    ).command(({ tr }) => {
      tr.setStoredMarks([])
      return true
    }).run()
    setSuggestion(null)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229)
      return
    if (suggestion) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismissedRef.current = suggestion.from
        setSuggestion(null)
      }
      else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'ArrowDown' && activeIndex === rows.length - 1 && currentResult && rows.length < currentResult.total) {
          loadMore(true)
          return
        }
        const delta = event.key === 'ArrowDown'
          ? 1
          : -1
        const index = (activeIndex + delta + rows.length) % rows.length
        setActive({ query: suggestion.query, index })
        setScrollRequest({ query: suggestion.query, index })
      }
      else if (event.key === 'Enter' && rows[activeIndex]) {
        event.preventDefault()
        event.stopPropagation()
        insert(rows[activeIndex])
      }
      return
    }
    if (event.key === 'Escape' && card) {
      event.preventDefault()
      event.stopPropagation()
      setCard(null)
    }
  }

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current)
      clearTimeout(closeTimerRef.current)
    closeTimerRef.current = null
  }, [])
  const scheduleClose = useCallback(() => {
    cancelClose()
    closeTimerRef.current = setTimeout(() => {
      setCard(null)
      closeTimerRef.current = null
    }, CARD_CLOSE_DELAY)
  }, [cancelClose])
  useEffect(() => {
    const close = () => {
      cancelClose()
      setCard(null)
    }
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('blur', close)
      cancelClose()
    }
  }, [cancelClose])

  const cardId = card?.id ?? null
  useEffect(() => {
    if (!editor || !card)
      return
    const closeRemovedAnchor = () => {
      if (!card.anchor.isConnected || paperIdFromReference(card.anchor.getAttribute('href')) !== card.id)
        setCard(null)
    }
    editor.on('transaction', closeRemovedAnchor)
    return () => {
      editor.off('transaction', closeRemovedAnchor)
    }
  }, [editor, card])
  useEffect(() => {
    if (!cardId)
      return
    let alive = true
    let sequence = 0
    const load = () => {
      const request = ++sequence
      void window.api.paperReferenceInfo(cardId).then((paper) => {
        if (alive && request === sequence)
          setCardData({ id: cardId, paper, status: 'ready' })
      }).catch((error: unknown) => {
        if (alive && request === sequence) {
          logger().warn('[paper-reference] 读取论文卡片失败', error)
          setCardData({ id: cardId, paper: null, status: 'error' })
        }
      })
    }
    load()
    const reload = () => {
      setCardData({ id: cardId, paper: null, status: 'loading' })
      load()
    }
    const stopAttachments = window.api.on('attachments-changed', ({ payload }) => {
      if (payload?.paperId === cardId)
        reload()
    })
    const stopPapers = window.api.on('papers-changed', ({ payload }) => {
      if (payload.deleted.includes(cardId))
        reload()
    })
    const stopServer = window.api.on('server-changed', reload)
    return () => {
      alive = false
      stopAttachments()
      stopPapers()
      stopServer()
    }
  }, [cardId])

  const showCard = (target: EventTarget | null) => {
    const anchor = referenceAnchor(target)
    const id = anchor && paperIdFromReference(anchor.getAttribute('href'))
    if (!anchor || !id)
      return
    cancelClose()
    if (card?.anchor === anchor)
      return
    if (card?.id !== id)
      setCardData(null)
    setCard(previous => previous?.anchor === anchor
      ? previous
      : { id, anchor, label: anchor.textContent || '未命名论文' })
  }
  const suggestionRect = useCallback(() => {
    if (!editor || !suggestion || editor.isDestroyed)
      return null
    try {
      return editor.view.coordsAtPos(suggestion.to)
    }
    catch (error) {
      logger().warn('[paper-reference] 获取光标位置失败', error)
      return null
    }
  }, [editor, suggestion])
  const cardRect = useCallback(() => {
    return card?.anchor.isConnected
      ? card.anchor.getBoundingClientRect()
      : null
  }, [card])
  const suggestionPosition = useFloatingPosition(suggestion ? suggestionRect : null, 360, 320)
  const cardPosition = useFloatingPosition(card ? cardRect : null, 340, 200)
  const data = cardData?.id === cardId
    ? cardData
    : null
  const file = data?.paper?.pdfFileName

  const runAction = (action: 'open' | 'reveal', id: string) => {
    if (actionLockRef.current)
      return
    actionLockRef.current = true
    setActionPending(true)
    const perform = async () => {
      if (action === 'open') {
        const latest = await window.api.paperReferenceInfo(id)
        const latestFile = latest.pdfFileName
        if (!latestFile) {
          setCardData(previous => previous?.id === id
            ? { id, paper: latest, status: 'ready' }
            : previous)
          return
        }
        await window.api.openReader(id, latestFile)
      }
      else {
        await window.api.showPaperInLibrary(id)
      }
      cancelClose()
      setCard(previous => previous?.id === id
        ? null
        : previous)
    }
    void perform().catch((error: unknown) => {
      logger().warn('[paper-reference] 打开论文引用失败', error)
      toast.error(error instanceof Error
        ? error.message
        : String(error))
    }).finally(() => {
      actionLockRef.current = false
      setActionPending(false)
    })
  }

  return (
    <>
      <div
        className="min-h-full"
        onKeyDownCapture={onKeyDown}
        onPointerOver={event => showCard(event.target)}
        onPointerOut={(event) => {
          const anchor = referenceAnchor(event.target)
          if (anchor && !(event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)))
            scheduleClose()
        }}
        onFocusCapture={event => showCard(event.target)}
        onBlurCapture={(event) => {
          if (referenceAnchor(event.target))
            scheduleClose()
        }}
        onClickCapture={(event) => {
          const anchor = referenceAnchor(event.target)
          const id = anchor && paperIdFromReference(anchor.getAttribute('href'))
          if (id) {
            event.preventDefault()
            event.stopPropagation()
            runAction('open', id)
          }
        }}
      >
        {children}
      </div>
      {suggestion && suggestionPosition
        ? createPortal(
            <div
              style={suggestionPosition}
              className={cn('flex flex-col overflow-hidden', skin.container2)}
              onMouseDown={event => event.preventDefault()}
            >
              <Surface variant="popover" />
              {rows.length > 0
                ? (
                    <SuggestionList
                      key={query}
                      rows={rows}
                      activeIndex={activeIndex}
                      scrollRequest={scrollRequest?.query === query
                        ? scrollRequest
                        : null}
                      select={index => setActive({ query: suggestion.query, index })}
                      insert={insert}
                      height={Math.min(Number(suggestionPosition.maxHeight) || 320, rows.length * 64)}
                      onEnd={() => {
                        if (currentResult?.status === 'ready' && !currentResult.moreError && rows.length < currentResult.total)
                          loadMore()
                      }}
                    />
                  )
                : (
                    <div id={LISTBOX_ID} role="listbox" aria-label="本地论文" className={skin.container3}>
                      {currentResult?.status === 'error'
                        ? (
                            <div className={cn('flex items-center', skin.secondary)}>
                              搜索失败
                              <Button variant="ghost" size="xs" onClick={() => setRetry(value => value + 1)}>重试</Button>
                            </div>
                          )
                        : (
                            <div className={skin.hint2}>
                              {currentResult?.status === 'ready'
                                ? '没有匹配的论文'
                                : '正在搜索…'}
                            </div>
                          )}
                    </div>
                  )}
              {currentResult?.moreError && (
                <Button variant="ghost" size="xs" className={skin.action2} onClick={() => loadMore()}>加载失败，重试</Button>
              )}
            </div>,
            document.body,
          )
        : null}
      {card && cardPosition
        ? createPortal(
            <div
              style={cardPosition}
              role="dialog"
              aria-label="论文引用"
              className={cn('overflow-y-auto', skin.container4)}
              onPointerEnter={cancelClose}
              onPointerLeave={scheduleClose}
              onFocus={cancelClose}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  scheduleClose()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setCard(null)
                }
              }}
            >
              <Surface variant="popover" />
              <div className={cn('wrap-break-word', skin.label2)}>{data?.paper?.title || card.label}</div>
              {data?.paper && authorsSummary(data.paper.authors)
                ? <div className={cn('wrap-break-word', skin.secondary2)}>{authorsSummary(data.paper.authors)}</div>
                : null}
              {data?.paper && (data.paper.year !== null || data.paper.venue)
                ? <div className={cn('wrap-break-word', skin.hint3)}>{[data.paper.year, data.paper.venue].filter(value => value !== null && value !== '').join(' · ')}</div>
                : null}
              {data?.status === 'error'
                ? <div className={skin.hint4}>无法读取论文信息</div>
                : null}
              <div className={cn('flex flex-wrap', skin.container5)}>
                <span className="inline-flex" title="打开论文">
                  <Button variant="ghost" size="icon-sm" aria-label="打开论文" disabled={!file || actionPending} onClick={() => runAction('open', card.id)}>
                    <BookOpen />
                  </Button>
                </span>
                <span className="inline-flex" title="在论文列表中显示">
                  <Button variant="ghost" size="icon-sm" aria-label="在论文列表中显示" disabled={!data?.paper || actionPending} onClick={() => runAction('reveal', card.id)}>
                    <ListIcon />
                  </Button>
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
