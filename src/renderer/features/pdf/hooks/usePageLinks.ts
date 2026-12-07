/**
 * @description 链接热点域：注释解析（错峰 220ms）、300ms 去抖 hover 气泡、引用位图、几何命中与热点翻转。
 */

import type { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import type { LinkInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import type { LinkBubble } from '@renderer/lib/pageGeometry'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { logger } from '@renderer/lib/logger'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type PageLink = LinkInfo & { citationNum?: string }

function collectCitationLinks(container: HTMLDivElement, wrap: HTMLDivElement): PageLink[] {
  const textNodes: Array<{ node: Text, start: number, end: number }> = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent ?? ''
    if (!value)
      continue
    const start = text.length
    text += value
    textNodes.push({ node: node as Text, start, end: text.length })
  }

  const wrapRect = wrap.getBoundingClientRect()
  if (!text || wrapRect.width <= 0 || wrapRect.height <= 0)
    return []
  const groups = /\[\s*\d{1,3}[a-z]?\s*(?:[,;–—-]\s*\d{1,3}[a-z]?\s*)*\]/gi
  const numbers = /\d{1,3}[a-z]?/gi
  const out: PageLink[] = []
  for (let group = groups.exec(text); group; group = groups.exec(text)) {
    numbers.lastIndex = 0
    for (let number = numbers.exec(group[0]); number; number = numbers.exec(group[0])) {
      const start = group.index + number.index
      const end = start + number[0].length
      const startNode = textNodes.find(entry => start >= entry.start && start < entry.end)
      const endNode = textNodes.find(entry => end > entry.start && end <= entry.end)
      if (!startNode || !endNode)
        continue
      const range = document.createRange()
      range.setStart(startNode.node, start - startNode.start)
      range.setEnd(endNode.node, end - endNode.start)
      for (const rect of Array.from(range.getClientRects())) {
        const left = Math.max(wrapRect.left, rect.left)
        const top = Math.max(wrapRect.top, rect.top)
        const right = Math.min(wrapRect.right, rect.right)
        const bottom = Math.min(wrapRect.bottom, rect.bottom)
        if (right <= left || bottom <= top)
          continue
        out.push({
          citationNum: number[0].toLowerCase(),
          rect: {
            x: (left - wrapRect.left) / wrapRect.width,
            y: (top - wrapRect.top) / wrapRect.height,
            w: (right - left) / wrapRect.width,
            h: (bottom - top) / wrapRect.height,
          },
        })
      }
    }
  }
  return out
}

/**
 * @description 管理 PDF 原生链接与正文数字引用的 hover 热区。
 * @param opts 当前 PDF 页、文本层及跳转和文献查询依赖。
 * @returns 热区、气泡状态与页面鼠标事件处理器。
 */
export default function usePageLinks(opts: {
  client: PdfDocClient
  pageNumber: number
  priority?: boolean
  onJumpDest: (page: number, ratioY: number) => void
  wrapRef: { current: HTMLDivElement | null }
  // PDF.js 文本层，用于逐编号生成几何热区。
  textLayerRef: { current: HTMLDivElement | null }
  /** 引用条目查询用：论文 + 附件文件名（缺省则不查库，保持原裁图气泡） */
  paperId?: string
  fileName?: string
}) {
  const { client, pageNumber, priority, onJumpDest, wrapRef, textLayerRef, paperId, fileName } = opts

  /** PDF 原生链接注释（每页解析一次）。 */
  const [annotationResult, setAnnotationResult] = useState<{
    client: PdfDocClient
    pageNumber: number
    links: LinkInfo[]
  } | null>(null)
  const annotationLinks = useMemo(
    () => annotationResult?.client === client && annotationResult.pageNumber === pageNumber
      ? annotationResult.links
      : [],
    [annotationResult, client, pageNumber],
  )
  const [citationLinks, setCitationLinks] = useState<PageLink[]>([])
  const links = useMemo<PageLink[]>(() => [
    ...citationLinks,
    ...annotationLinks,
  ], [citationLinks, annotationLinks])
  /** 链接 hover 气泡（300ms 去抖；null=隐藏） */
  const [bubble, setBubble] = useState<LinkBubble | null>(null)
  const hoverTimerRef = useRef(0)
  const hideTimerRef = useRef(0)
  /** 热点上按下时的位置（判定「按下后拖动」不算点击，拖选不受影响） */
  const linkDownRef = useRef<{ x: number, y: number } | null>(null)
  /** hover 解析序号：快速切换热点时丢弃过期异步结果 */
  const hoverSeqRef = useRef(0)
  /** 当前气泡引用（卸载/换页时 revoke 位图 blob URL） */
  const bubbleRef = useRef<LinkBubble | null>(null)
  bubbleRef.current = bubble
  /**
   * @description 热点 DOM 引用 + 当前几何命中的热点下标：热点平时全部 pointer-events:none（mousemove 不逐热点。
   *  参与 DOM 命中测试——性能 trace 中 HitTest 1.87s/4656 次的主因），由容器 mousemove 用已存 rect
   *  数组做数学包含判断，命中的热点翻为 auto（恢复 pointer 光标与按下拦截语义）。
   */
  const hotspotElementsRef = useRef<(HTMLDivElement | null)[]>([])
  const activeHotspotRef = useRef<number | null>(null)

  const dismissBubble = () => {
    setBubble((prev) => {
      if (prev?.imgUrl)
        URL.revokeObjectURL(prev.imgUrl)
      return null
    })
  }

  const hideBubble = () => {
    window.clearTimeout(hoverTimerRef.current)
    window.clearTimeout(hideTimerRef.current)
    hoverSeqRef.current++
    dismissBubble()
  }

  // 链接注释解析：worker 内读取 getAnnotations 并把 rect 归一化 0..1、dest 解析成目标页；
  // 主线程只存归一化几何与链接目标。
  useEffect(() => {
    let alive = true
    let staggerTimer = 0
    hotspotElementsRef.current = []
    activeHotspotRef.current = null
    void (async () => {
      // 离屏页错峰：链接层构建让位当前页位图（滚动期挂载尖峰），当前页 priority 无延迟
      if (!priority) {
        await new Promise<void>((r) => {
          staggerTimer = window.setTimeout(r, 220)
        })
        if (!alive)
          return
      }
      const out = await client.links(pageNumber)
      if (alive) {
        setAnnotationResult({ client, pageNumber, links: out })
      }
    })().catch((error: unknown) => {
      if (!alive)
        return
      setAnnotationResult({ client, pageNumber, links: [] })
      logger().warn(`PDF 第 ${pageNumber} 页链接解析失败`, error)
    })
    return () => {
      alive = false
      if (staggerTimer)
        window.clearTimeout(staggerTimer)
    }
    // eslint-disable-next-line react/exhaustive-deps
  }, [client, pageNumber])

  useEffect(() => {
    const container = textLayerRef.current
    if (!container)
      return
    let alive = true
    let scanTimer = 0
    setCitationLinks([])
    const scheduleScan = () => {
      window.clearTimeout(scanTimer)
      scanTimer = window.setTimeout(() => {
        if (!alive || !container.textContent?.trim())
          return
        const wrap = wrapRef.current
        if (!wrap)
          return
        setCitationLinks(collectCitationLinks(container, wrap))
      }, 80)
    }
    const observer = new MutationObserver(scheduleScan)
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    scheduleScan()
    return () => {
      alive = false
      observer.disconnect()
      window.clearTimeout(scanTimer)
    }
  }, [pageNumber, textLayerRef, wrapRef])

  // 卸载/页面切换清掉气泡与定时器（含 revoke 位图 blob URL）
  const invalidateHover = useCallback(() => {
    hoverSeqRef.current++
  }, [])

  useEffect(() => {
    return () => {
      invalidateHover()
      window.clearTimeout(hoverTimerRef.current)
      window.clearTimeout(hideTimerRef.current)
      const b = bubbleRef.current
      if (b?.imgUrl)
        URL.revokeObjectURL(b.imgUrl)
    }
  }, [pageNumber, invalidateHover])

  const relPoint = (e: React.MouseEvent) => {
    const r = wrapRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }

  /**
   * @description hover 热区：外链显示 URL；正文数字引用优先显示 V3 原文，缺失时回退 PDF 目标页裁图。
   *  PDF 内链通过编号定位文末条目，无法定位时显示状态气泡。
   */
  const onLinkEnter = (lk: PageLink) => {
    window.clearTimeout(hoverTimerRef.current)
    window.clearTimeout(hideTimerRef.current)
    const seq = ++hoverSeqRef.current
    hoverTimerRef.current = window.setTimeout(() => {
      void (async () => {
        window.clearTimeout(hideTimerRef.current)
        if (lk.url) {
          setBubble({
            rect: lk.rect,
            kind: 'url',
            url: lk.url,
            lines: [lk.url],
          })
          return
        }
        setBubble({
          rect: lk.rect,
          kind: 'status',
          lines: ['正在查找引用目标…'],
        })
        try {
          let num = lk.citationNum
          let ref: { raw: string } | null = null
          let status: string | undefined
          let queriedNum: string | undefined
          const queryReference = async (number: string) => {
            queriedNum = number
            if (!paperId || !fileName) {
              status = '当前附件无法查询 V3 文献记录。'
              return null
            }
            try {
              return await window.api.getReference(paperId, fileName, number)
            }
            catch (error) {
              status = 'V3 文献查询失败。'
              logger().warn(`PDF 引用编号 ${number} 的条目查询失败`, error)
              return null
            }
          }
          if (num)
            ref = await queryReference(num)
          if (seq !== hoverSeqRef.current)
            return
          if (num) {
            if (ref?.raw) {
              setBubble({
                rect: lk.rect,
                kind: 'dest',
                num,
                lines: [ref.raw],
              })
            }
            else {
              setBubble({
                rect: lk.rect,
                kind: 'status',
                num,
                lines: [status ?? `未找到与 V3 编号 ${num} 匹配的文献原文。`],
              })
            }
            return
          }
          const res = await client.citation(pageNumber, lk.rect, lk.dest ?? null, num)
          if (seq !== hoverSeqRef.current)
            return
          num = num ?? res.num ?? undefined
          if (!ref && num && num !== queriedNum) {
            ref = await queryReference(num)
            if (seq !== hoverSeqRef.current)
              return
          }
          if (num) {
            if (ref?.raw) {
              const refTarget = res.target ?? (lk.dest
                ? { page: lk.dest.page, ratioY: lk.dest.ratioY ?? 0 }
                : null)
              setBubble({
                rect: lk.rect,
                kind: 'dest',
                page: refTarget?.page,
                ratioY: refTarget?.ratioY,
                num,
                lines: [ref.raw],
              })
            }
            else {
              setBubble({
                rect: lk.rect,
                kind: 'status',
                num,
                lines: [status ?? `未找到与 V3 编号 ${num} 匹配的文献原文。`],
              })
            }
            return
          }
          if (!num && !status) {
            status = '未识别引用编号，显示 PDF 页面预览。'
          }
          const target = res.target ?? (lk.dest
            ? { page: lk.dest.page, ratioY: lk.dest.ratioY ?? 0 }
            : null)
          if (!target) {
            setBubble({
              rect: lk.rect,
              kind: 'status',
              lines: [status ?? `无法定位引用编号 ${num ?? '（未识别）'} 对应的 PDF 条目。`],
            })
            return
          }
          // 裁剪窗：条目行放窗口 40% 处（页顶/页底 clamp）
          const WIN = 0.3
          const top = Math.max(0, Math.min(1 - WIN, target.ratioY - WIN * 0.4))
          const blob = await client.crop(target.page, 1500, top, WIN)
          if (seq !== hoverSeqRef.current)
            return
          const imgUrl = URL.createObjectURL(blob)
          setBubble((prev) => {
            if (prev?.imgUrl)
              URL.revokeObjectURL(prev.imgUrl)
            return {
              rect: lk.rect,
              kind: 'dest',
              page: target.page,
              ratioY: target.ratioY,
              num,
              lines: [],
              imgUrl,
              markerRatio: (target.ratioY - top) / WIN,
              status,
            }
          })
        }
        catch (error) {
          if (seq !== hoverSeqRef.current)
            return
          const reason = error instanceof Error
            ? error.message
            : String(error)
          logger().warn(`PDF 第 ${pageNumber} 页引用预览失败`, error)
          setBubble({
            rect: lk.rect,
            kind: 'status',
            lines: [`引用预览失败：${reason}`],
          })
        }
      })()
    }, 300)
  }
  const onLinkLeave = () => {
    window.clearTimeout(hoverTimerRef.current)
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      hoverSeqRef.current++
      // 淡出后必须走 dismissBubble（revoke 位图 blob）：置 null 会把整页裁剪 PNG 留在内存里累积。
      dismissBubble()
    }, 400)
  }
  const onBubbleEnter = () => window.clearTimeout(hideTimerRef.current)
  const onBubbleLeave = () => {
    window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      hoverSeqRef.current++
      dismissBubble()
    }, 300)
  }

  /**
   * @description 热点点击：选区非空或按下后拖动 >4px 不触发；外链走系统浏览器（非 http(s) 忽略），
   *  内链解析 dest 后 goToPos。
   */
  const onLinkClick = (lk: LinkInfo, e: ReactMouseEvent) => {
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed)
      return
    const d = linkDownRef.current
    linkDownRef.current = null
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4)
      return
    hideBubble()
    if (lk.url) {
      if (/^https?:\/\//i.test(lk.url))
        void window.api.openExternal(lk.url)
      return
    }
    // dest 已由 worker 解析成目标页（无坐标 dest 跳页顶）
    if (lk.dest)
      onJumpDest(lk.dest.page, lk.dest.ratioY ?? 0)
  }

  /**
   * @description 几何命中：归一化点 → 热点下标（-1 = 无）。热点数至多几十个，线性比对远低于。
   *  浏览器对「文本层 span 群 + 热点 div 群」的逐节点命中测试（pdf.js viewer 同思路：
   *  用 caretPositionFromPoint 坐标换算代替 DOM 命中）。
   */
  const linkAt = (nx: number, ny: number): number => {
    for (let i = 0; i < links.length; i++) {
      const r = links[i].rect
      if (nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h)
        return i
    }
    return -1
  }

  /**
   * @description 翻转活动热点：原生链接启用指针拦截；文本识别引用保持穿透以允许选字。
   *  其余热点恢复透明穿透。命令式切换，不触发 React 重渲染。
   */
  const setHotspotActive = (idx: number | null) => {
    const prev = activeHotspotRef.current
    if (prev === idx)
      return
    if (prev != null) {
      const el = hotspotElementsRef.current[prev]
      if (el) {
        el.style.pointerEvents = 'none'
        el.style.backgroundColor = ''
      }
    }
    if (idx != null) {
      const el = hotspotElementsRef.current[idx]
      if (el) {
        el.style.pointerEvents = links[idx].citationNum ? 'none' : 'auto'
        el.style.backgroundColor
          = 'color-mix(in srgb, var(--color-accent) 8%, transparent)'
      }
    }
    activeHotspotRef.current = idx
  }

  useEffect(() => {
    activeHotspotRef.current = null
    for (const el of hotspotElementsRef.current) {
      if (!el)
        continue
      el.style.pointerEvents = 'none'
      el.style.backgroundColor = ''
    }
  }, [links])

  /**
   * @description 容器级热点事件（热点层本身 pointer-events:none，事件从文本层冒泡而来）：
   *  mousemove 几何命中驱动 hover；PDF 原生链接阻止从链接文字起拖选，文本引用保持可选；
   *  点击沿用 onLinkClick 的守卫。
   */
  const onWrapMouseMove = (e: ReactMouseEvent) => {
    const target = e.target
    if (target instanceof Element && target.closest('[data-link-preview]')) {
      window.clearTimeout(hideTimerRef.current)
      return
    }
    const p = relPoint(e)
    const idx = linkAt(p.x, p.y)
    if (idx === activeHotspotRef.current) {
      if (idx >= 0)
        window.clearTimeout(hideTimerRef.current)
      return
    }
    if (idx < 0 && activeHotspotRef.current == null)
      return
    if (idx >= 0) {
      setHotspotActive(idx)
      onLinkEnter(links[idx])
    }
    else {
      setHotspotActive(null)
      onLinkLeave()
    }
  }
  const onWrapMouseDown = (e: ReactMouseEvent) => {
    const p = relPoint(e)
    const idx = linkAt(p.x, p.y)
    if (idx < 0 || links[idx].citationNum)
      return
    e.preventDefault()
    linkDownRef.current = { x: e.clientX, y: e.clientY }
    hideBubble()
  }
  const onWrapMouseLeave = () => {
    setHotspotActive(null)
    onLinkLeave()
  }
  const onWrapClick = (e: ReactMouseEvent) => {
    const idx = activeHotspotRef.current
    if (idx == null)
      return
    if (links[idx].citationNum) {
      const point = relPoint(e)
      const annotation = annotationLinks.find((link) => {
        const r = link.rect
        return point.x >= r.x && point.x <= r.x + r.w && point.y >= r.y && point.y <= r.y + r.h
      })
      if (annotation)
        onLinkClick(annotation, e)
      return
    }
    onLinkClick(links[idx], e)
  }

  return {
    links,
    bubble,
    setBubble,
    hotspotRefs: hotspotElementsRef,
    activeHotspot: activeHotspotRef,
    setHotspotActive,
    relPoint,
    onWrapMouseMove,
    onWrapMouseDown,
    onWrapMouseLeave,
    onBubbleEnter,
    onBubbleLeave,
    onWrapClick,
    hideBubble,
  }
}
