import type { PdfDocClient } from '../pdfWorker/pdfClient'
import type { FindMatch } from '../pdfWorker/pdfDocApi'
import type { Rect } from '@/lib/pageGeometry'
// 查找会话（阅读窗 PDF Ctrl+F）：输入防抖 → worker 分块渐进搜索（当前页向后锚定，浏览器同款）
// → 活跃命中滚动定位；已渲染页用文本层 DOM 精确化命中框，占位页沿用 worker 近似框。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { logger } from '@/lib/logger'
import { findQuadsInDom } from '../lib/pdfDomLocate'

/** 输入防抖：停顿后才发起/重置搜索 */
const DEBOUNCE_MS = 200
/** 单次 worker 调用的页数：渐进出结果，且不长时间挤占 worker 的页面渲染调度 */
const CHUNK_PAGES = 10
/** 文本层未就绪时精确化的重试间隔与上限（到顶后停留在 worker 近似框） */
const REFINE_RETRY_MS = 300
const REFINE_RETRY_MAX = 20

/**
 * @description 查找会话 hook：浮条状态、渐进搜索编排、命中分页映射与滚动定位的单一归属。
 * @param renderPages 当前挂载的页集合（虚拟化窗口内），仅这些页做 DOM 精确化。
 * @param getPageSurface 页文本层表面（未渲染返回 null），复用 ReaderPdf 既有取面。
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
  /** 命中列表（顺序 = 浏览顺序：锚点页向后到末页，再回头补前段） */
  const [matches, setMatches] = useState<FindMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState(0)
  /** 页 → DOM 精确化 quads（与该页命中数逐一对齐时替换近似框） */
  const [refined, setRefined] = useState<Map<number, Rect[][]>>(new Map())
  const [retryTick, setRetryTick] = useState(0)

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
    setMatches([])
    setSearching(false)
    setRefined(new Map())
    setRetryTick(0)
  }, [])

  const goNext = useCallback(() => {
    const len = matchesRef.current.length
    if (!len)
      return
    setActive(a => (a + 1) % len)
  }, [])

  const goPrev = useCallback(() => {
    const len = matchesRef.current.length
    if (!len)
      return
    setActive(a => (a - 1 + len) % len)
  }, [])

  // 输入防抖：停顿后才作为生效搜索词
  const [effectiveQuery, setEffectiveQuery] = useState('')
  useEffect(() => {
    const t = window.setTimeout(setEffectiveQuery, DEBOUNCE_MS, query)
    return () => window.clearTimeout(t)
  }, [query])

  // 搜索编排：锚定当前页向后分块推进，先到末页再回头补前段（命中列表顺序即浏览顺序）
  useEffect(() => {
    if (!open || !client)
      return
    const q = effectiveQuery.replace(/\s+/g, ' ').trim()
    const sid = ++sessionRef.current
    if (!q) {
      setMatches([])
      setSearching(false)
      setActive(0)
      setRefined(new Map())
      setRetryTick(0)
      return
    }
    const anchor = Math.min(Math.max(1, pageRef.current), Math.max(1, pageCountRef.current))
    const total = Math.max(1, pageCountRef.current)
    setMatches([])
    setActive(0)
    setSearching(true)
    setRefined(new Map())
    setRetryTick(0)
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
        setMatches([...acc])
      }
      if (sessionRef.current !== sid)
        return
      setSearching(false)
    })()
  }, [
    client,
    open,
    effectiveQuery,
    caseSensitive,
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
    if (changed)
      setRefined(next)
    if (pending.length > 0 && retryTick < REFINE_RETRY_MAX) {
      const t = window.setTimeout(() => setRetryTick(v => v + 1), REFINE_RETRY_MS)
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
