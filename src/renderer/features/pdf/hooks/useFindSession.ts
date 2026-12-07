/**
 * @description 查找会话（阅读窗 PDF Ctrl+F）：输入防抖 → worker 分块渐进搜索（当前页向后锚定，浏览器同款）
 * → 活跃命中滚动定位；已渲染页用文本层 DOM 精确化命中框，占位页沿用 worker 近似框。
 */

import { findQuadsInDom } from '@renderer/features/pdf/lib/pdfDomLocate'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type FindMatch } from '@renderer/features/pdf/pdfWorker/pdfDocApi'
import { logger } from '@renderer/lib/logger'
import { type Rect } from '@renderer/lib/pageGeometry'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/** 输入防抖：停顿后才发起/重置搜索 */
const DEBOUNCE_MS = 200
/** 单次 worker 调用的页数：渐进出结果，且不长时间挤占 worker 的页面渲染调度 */
const CHUNK_PAGES = 10
/** 文本层未就绪时精确化的重试间隔与上限（到顶后停留在 worker 近似框） */
const REFINE_RETRY_MS = 300
const REFINE_RETRY_MAX = 20

/**
 * @description 查找会话 hook：浮条状态、渐进搜索编排、命中分页映射与滚动定位的单一归属。
 * @param args 查找会话输入参数。
 * @param args.client 当前 PDF 文档 worker 客户端。
 * @param args.pageCount PDF 总页数。
 * @param args.page 当前页，用作搜索结果排序的起始锚点。
 * @param args.renderPages 当前挂载的页集合（虚拟化窗口内），仅这些页做 DOM 精确化。
 * @param args.getPageSurface 页文本层表面（未渲染返回 null），复用 ReaderPdf 既有取面。
 * @param args.goToPos 将阅读位置滚动到指定页面和垂直比例。
 * @returns hitsByPage：页 → 逐命中 quads（未精确化页为 worker 近似框）；activePage/activeIndexInPage：
 *          当前命中所在页与页内序号（activePage=null 表示无当前命中）。
 */
export function useFindSession(args: {
  client: PdfDocClient | null
  pageCount: number
  page: number
  renderPages: number[]
  getPageSurface: (page: number) => { wrap: HTMLElement, container: HTMLElement } | null
  goToPos: (page: number, ratioY: number) => void
}) {
  const { client, pageCount, page, renderPages, getPageSurface, goToPos } = args
  const [open, setOpen] = useState(false)
  const [focusEpoch, setFocusEpoch] = useState(0)
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [effectiveQuery, setEffectiveQuery] = useState('')
  const [searchState, setSearchState] = useState(() => ({
    client,
    open,
    effectiveQuery,
    caseSensitive,
    matches: [] as FindMatch[],
    searching: false,
    active: 0,
    refined: new Map<number, Rect[][]>(),
    retryTick: 0,
  }))
  const isCurrentSearch = useCallback((state: typeof searchState): boolean => (
    state.client === client
    && state.open === open
    && state.effectiveQuery === effectiveQuery
    && state.caseSensitive === caseSensitive
  ), [
    client,
    open,
    effectiveQuery,
    caseSensitive,
  ])
  const normalizedQuery = effectiveQuery.replace(/\s+/g, ' ').trim()
  if (!isCurrentSearch(searchState)) {
    setSearchState({
      client,
      open,
      effectiveQuery,
      caseSensitive,
      matches: [],
      searching: Boolean(open && client && normalizedQuery),
      active: 0,
      refined: new Map(),
      retryTick: 0,
    })
  }
  const matches = searchState.matches
  const searching = searchState.searching
  const active = searchState.active
  const refined = searchState.refined
  const retryTick = searchState.retryTick

  /** 搜索会话号：query/大小写/开合变化时递增，在途分块结果据此作废 */
  const sessionRef = useRef(0)
  const pageRef = useRef(page)
  pageRef.current = page
  const pageCountRef = useRef(pageCount)
  pageCountRef.current = pageCount
  const openRef = useRef(open)
  openRef.current = open
  const matchesRef = useRef(matches)
  matchesRef.current = matches

  const openFind = useCallback(() => {
    setOpen(true)
    setFocusEpoch(v => v + 1)
  }, [])

  const closeFind = useCallback(() => {
    if (!openRef.current)
      return
    setOpen(false)
    // 关闭即清全部高亮：作废在途搜索并清命中/精确化状态（搜索词保留，重开即重搜）
    sessionRef.current += 1
  }, [])

  const goNext = useCallback(() => {
    const len = matchesRef.current.length
    if (!len)
      return
    setSearchState(current => ({
      ...current,
      active: (current.active + 1) % len,
    }))
  }, [])

  const goPrev = useCallback(() => {
    const len = matchesRef.current.length
    if (!len)
      return
    setSearchState(current => ({
      ...current,
      active: (current.active - 1 + len) % len,
    }))
  }, [])

  // 输入防抖：停顿后才作为生效搜索词
  useEffect(() => {
    const t = window.setTimeout(setEffectiveQuery, DEBOUNCE_MS, query)
    return () => window.clearTimeout(t)
  }, [query])

  // 搜索编排：锚定当前页向后分块推进，先到末页再回头补前段（命中列表顺序即浏览顺序）
  useEffect(() => {
    const sid = ++sessionRef.current
    if (!open || !client)
      return
    if (!normalizedQuery)
      return
    const q = normalizedQuery
    const anchor = Math.min(Math.max(1, pageRef.current), Math.max(1, pageCountRef.current))
    const total = Math.max(1, pageCountRef.current)
    void (async () => {
      const ranges: Array<[number, number]> = []
      for (let from = anchor; from <= total; from += CHUNK_PAGES) {
        ranges.push([
          from,
          Math.min(total, from + CHUNK_PAGES - 1),
        ])
      }
      for (let from = 1; from < anchor; from += CHUNK_PAGES) {
        ranges.push([
          from,
          Math.min(anchor - 1, from + CHUNK_PAGES - 1),
        ])
      }
      const acc: FindMatch[] = []
      for (const [from, to] of ranges) {
        let found: FindMatch[] = []
        try {
          found = await client.findRange(from, to, q, caseSensitive)
        }
        catch (e) {
          logger().warn(`查找失败 p${from}-${to}: ${e instanceof Error
            ? e.message
            : String(e)}`)
        }
        if (sessionRef.current !== sid)
          return
        acc.push(...found)
        setSearchState((current) => {
          if (!isCurrentSearch(current))
            return current
          return {
            ...current,
            matches: [...acc],
          }
        })
      }
      if (sessionRef.current !== sid)
        return
      setSearchState(current => isCurrentSearch(current)
        ? { ...current, searching: false }
        : current)
    })()
  }, [
    client,
    open,
    effectiveQuery,
    caseSensitive,
    isCurrentSearch,
    normalizedQuery,
  ])

  // 活跃命中变化滚动定位：targets 取元素引用（渐进追加不改已有元素，不重复触发滚动）
  const activeTarget = active >= 0 && active < matches.length
    ? matches[active]
    : null
  useEffect(() => {
    if (!open || !activeTarget)
      return
    const qs = activeTarget.quads
    const minY = qs.length
      ? Math.min(...qs.map(q => q.y))
      : 0
    goToPos(activeTarget.page, Math.max(0, minY))
  }, [open, activeTarget, goToPos])

  // 页 → 命中分组（含全局基偏移，供页内序号换算；插入序 = matches 序）
  const pageMatches = useMemo(() => {
    const m = new Map<number, { list: FindMatch[], base: number }>()
    for (let i = 0; i < matches.length; i++) {
      const mt = matches[i]
      const cur = m.get(mt.page)
      if (cur) {
        cur.list.push(mt)
      }
      else {
        m.set(mt.page, {
          list: [mt],
          base: i,
        })
      }
    }
    return m
  }, [matches])

  /** 页 → 逐命中 quads：精确化数量对齐时用 DOM 框，否则用 worker 近似框 */
  const hitsByPage = useMemo(() => {
    const out = new Map<number, Rect[][]>()
    for (const [p, info] of pageMatches) {
      const rf = refined.get(p)
      out.set(p, rf && rf.length === info.list.length
        ? rf
        : info.list.map(mt => mt.quads))
    }
    return out
  }, [pageMatches, refined])

  const activeInfo = useMemo(() => {
    const mt = matches[active]
    if (!mt)
      return null
    const info = pageMatches.get(mt.page)
    return {
      page: mt.page,
      index: info
        ? active - info.base
        : 0,
    }
  }, [matches, active, pageMatches])

  // 已渲染页的 DOM 精确化：文本层未就绪（容器空/数量不齐）限时重试，到顶停留在近似框
  useEffect(() => {
    if (!open || pageMatches.size === 0)
      return
    const next = new Map(refined)
    const pending: number[] = []
    let changed = false
    for (const [p, info] of pageMatches) {
      if (!renderPages.includes(p))
        continue
      if (next.get(p)?.length === info.list.length)
        continue
      const surface = getPageSurface(p)
      const quads = surface
        ? findQuadsInDom({
            wrap: surface.wrap,
            container: surface.container,
            query: effectiveQuery,
            caseSensitive,
          })
        : null
      if (quads && quads.length === info.list.length) {
        next.set(p, quads)
        changed = true
      }
      else {
        pending.push(p)
      }
    }
    if (changed) {
      // 精确框依赖已提交的文本层 DOM 测量结果。
      // eslint-disable-next-line react/set-state-in-effect -- DOM 测量必须在 effect 中完成。
      setSearchState(current => isCurrentSearch(current)
        ? { ...current, refined: next }
        : current)
    }
    if (pending.length > 0 && retryTick < REFINE_RETRY_MAX) {
      const t = window.setTimeout(() => {
        setSearchState(current => isCurrentSearch(current)
          ? { ...current, retryTick: current.retryTick + 1 }
          : current)
      }, REFINE_RETRY_MS)
      return () => window.clearTimeout(t)
    }
  }, [
    open,
    pageMatches,
    renderPages,
    refined,
    retryTick,
    effectiveQuery,
    caseSensitive,
    getPageSurface,
    client,
    isCurrentSearch,
  ])

  return {
    open,
    openFind,
    closeFind,
    focusEpoch,
    query,
    setQuery,
    caseSensitive,
    setCaseSensitive,
    total: matches.length,
    active,
    searching,
    goNext,
    goPrev,
    hitsByPage,
    activePage: activeInfo?.page ?? null,
    activeIndexInPage: activeInfo?.index ?? 0,
  }
}
