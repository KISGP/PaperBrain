/**
 * @description 画笔涂写层：annMode=ink 激活时的页面区指针接管与笔迹采集。
 * 交互对齐激光笔的接管方式：捕获阶段拦截按下/点击（防选择、防链接跳转），右键放行（笔迹右键菜单可用），
 * 滚轮与滚动条零干预。轨迹经归一化采样存入笔画点集，实时渲染走 rAF 直写 path d（页面矩形逐帧回投，滚动不掉位）。
 * 聚合提交：落笔间隔 <1s 的连续多笔归同一条批注（segments 单段多笔画，按页/色/宽/笔型签名分组）；
 * 提交时把当时笔型参数快照进 segment（渲染确定性重放，改设置不重画旧笔迹）。
 * 提交后笔迹留在实时层，待批注落库渲染（HighlightLayer）后移除，避免闪烁。
 */

import { penOptionsOf, type PenSettings, strokeD } from '@renderer/lib/penStroke'
import { type Annotation, type AnnotationSegment, type PenStrokeOptions } from '@shared/types'
import { type RefObject, useCallback, useEffect, useReducer, useRef } from 'react'

/**
 * @description 聚合断开阈值：落笔间隔超过该毫秒数即提交当前组、下次落笔开新组。
 */
const AGGREGATE_GAP_MS = 1000

/**
 * @description 采样最小间距（当前缩放下的屏幕像素）：更密的移动点直接丢弃，控制存储与轮廓规模。
 */
const MIN_SAMPLE_DIST = 2

/**
 * @description 实时层中的笔画条目：pts 为归一化 [x, y]（笔尖压力模式额外带第三位压力）点列；
 *  id 为提交所得批注 id（null=未提交）；color/width/pen 为落笔时的设置快照。
 */
interface PenEntry {
  key: number
  id: string | null
  page: number
  color: string
  width: number
  pen: PenStrokeOptions
  pts: number[][]
  finished: boolean
}

/**
 * @description 条目分组签名：页/色/宽/笔型一致才归入同一条批注。
 */
function entrySig(e: PenEntry): string {
  return JSON.stringify([e.page, e.color, e.width, e.pen])
}

/**
 * @description 画笔涂写层。
 */
export default function PenLayer({
  containerRef,
  settings,
  annotations,
  onCreate,
  onAnnotationCreated,
}: {
  containerRef: RefObject<HTMLDivElement | null>
  settings: PenSettings
  annotations: Annotation[]
  onCreate: (segment: AnnotationSegment, color: string) => Promise<Annotation | null>
  onAnnotationCreated: (annotation: Annotation) => void
}) {
  const [, forceRender] = useReducer((version: number) => version + 1, 0)
  const entriesRef = useRef<PenEntry[]>([])
  const pathElsRef = useRef(new Map<number, SVGPathElement>())
  const keySeqRef = useRef(0)
  const pressingRef = useRef(false)
  const activeEntryRef = useRef<PenEntry | null>(null)
  const commitTimerRef = useRef<number | null>(null)
  const onCreateRef = useRef(onCreate)
  onCreateRef.current = onCreate
  const onAnnotationCreatedRef = useRef(onAnnotationCreated)
  onAnnotationCreatedRef.current = onAnnotationCreated
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  /** rAF 唤醒器由 mount effect 注入（设置预览从组件层唤起） */
  const wakeRef = useRef<() => void>(() => {})

  const bump = () => forceRender()

  const dropEntries = useCallback((gone: PenEntry[]) => {
    const ids = new Set(gone)
    entriesRef.current = entriesRef.current.filter(e => !ids.has(e))
    bump()
  }, [])

  /** 提交未提交条目：按签名切段逐组落库（一签名一条批注、一段多笔画） */
  const commitGroup = useCallback(() => {
    if (commitTimerRef.current !== null) {
      clearTimeout(commitTimerRef.current)
      commitTimerRef.current = null
    }
    const pending = entriesRef.current.filter(e => e.id === null && e.finished && e.pts.length)
    if (!pending.length)
      return
    const runs: PenEntry[][] = []
    for (const e of pending) {
      const last = runs[runs.length - 1]
      if (last && entrySig(last[0]) === entrySig(e))
        last.push(e)
      else runs.push([e])
    }
    for (const run of runs) {
      const first = run[0]
      const seg: AnnotationSegment = {
        page: first.page,
        points: run.map(e => e.pts),
        width: first.width,
        pen: first.pen,
      }
      void onCreateRef.current(seg, first.color)
        .then((a) => {
          if (a) {
            for (const e of run) e.id = a.id
            onAnnotationCreatedRef.current(a)
          }
          else {
            dropEntries(run)
          }
        })
        .catch(() => dropEntries(run))
    }
  }, [dropEntries])

  // 设置变更：未提交条目按新设置更新（实时预览），已提交条目保持落库快照不动；
  // simulatePressure 是各笔落笔时的设备推导值，预览不覆写
  const prevSettingsRef = useRef(settings)
  useEffect(() => {
    if (prevSettingsRef.current !== settings) {
      prevSettingsRef.current = settings
      let changed = false
      for (const e of entriesRef.current) {
        if (e.id !== null)
          continue
        e.color = settings.color
        e.width = settings.width
        e.pen = penOptionsOf(settings, e.pen.simulatePressure)
        changed = true
      }
      if (changed)
        wakeRef.current()
    }
  }, [settings])

  // 已提交条目的 id 出现在批注列表即移除（HighlightLayer 已接管渲染）
  useEffect(() => {
    if (!annotations.length)
      return
    const ids = new Set(annotations.map(a => a.id))
    const stale = entriesRef.current.filter(e => e.id !== null && ids.has(e.id))
    if (stale.length)
      dropEntries(stale)
  }, [annotations, dropEntries])

  useEffect(() => {
    const container = containerRef.current
    if (!container)
      return

    let raf = 0
    let running = false

    /**
     * @description 页码取页元素（windowing 下仅已挂载页存在）。
     */
    const pageElOf = (n: number): HTMLElement | null =>
      container.querySelector<HTMLElement>(`[data-page="${n}"]`)

    /**
     * @description 指针所在页码：逐已挂载页矩形包含判定；页间缝隙返回 null。
     */
    const pageAt = (cx: number, cy: number): number | null => {
      for (const el of container.querySelectorAll<HTMLElement>('[data-page]')) {
        const r = el.getBoundingClientRect()
        if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
          return Number(el.dataset.page)
        }
      }
      return null
    }

    const drawn = new WeakMap<SVGPathElement, string>()
    const draw = () => {
      const rects = new Map<number, DOMRect>()
      for (const e of entriesRef.current) {
        const el = pathElsRef.current.get(e.key)
        if (!el)
          continue
        let rect = rects.get(e.page)
        if (!rect) {
          rect = pageElOf(e.page)?.getBoundingClientRect()
          if (!rect || rect.width <= 0 || rect.height <= 0)
            continue
          rects.set(e.page, rect)
        }
        const geometry = [
          rect.left,
          rect.top,
          rect.width,
          rect.height,
          e.pts.length,
          e.finished,
        ].join(',')
        if (drawn.get(el) === geometry)
          continue
        drawn.set(el, geometry)
        // 实时层是 fixed 全视口 SVG（视口坐标系）：归一化先回投页内像素，再加页面矩形的视口偏移；
        // 与落库渲染（HighlightLayer 页内坐标）同源，落库交接位置不变
        const d = strokeD(
          e.pts.map(p =>
            p.length > 2
              ? [p[0] * rect.width + rect.left, p[1] * rect.height + rect.top, p[2]]
              : [p[0] * rect.width + rect.left, p[1] * rect.height + rect.top],
          ),
          e.width * rect.width,
          e.pen,
          e.finished,
        )
        if (d)
          el.setAttribute('d', d)
        else el.removeAttribute('d')
      }
      // 按住中恒续帧；松手后仍有条目（等落库接管或丢弃）时续帧，全空停表
      if (pressingRef.current || entriesRef.current.length > 0) {
        raf = requestAnimationFrame(draw)
      }
      else {
        running = false
      }
    }

    /** 确保动画循环在跑（按下/松手续段时唤起，无内容时由 draw 自行停表）；设置预览从 effect 唤起 */
    const wake = () => {
      if (!running) {
        running = true
        raf = requestAnimationFrame(draw)
      }
    }
    wakeRef.current = wake

    const onPointerDown = (e: PointerEvent) => {
      if (e.target === container)
        return
      if (e.target instanceof Element && e.target.closest('[data-pen-ignore]'))
        return
      // 右键放行:笔迹右键菜单可用;仅左键进入涂写态
      if (e.button !== 0)
        return
      e.preventDefault()
      e.stopPropagation()
      const page = pageAt(e.clientX, e.clientY)
      if (page === null)
        return
      const pageEl = pageElOf(page)
      const rect = pageEl?.getBoundingClientRect()
      if (!pageEl || !rect || rect.width <= 0 || rect.height <= 0)
        return
      if (commitTimerRef.current !== null) {
        clearTimeout(commitTimerRef.current)
        commitTimerRef.current = null
      }
      const s = settingsRef.current
      // 压力来源按设备推导：手写笔（pointerType=pen）用笔尖真压感，鼠标/触屏用书写速度模拟
      const useDevicePressure = e.pointerType === 'pen' && s.thinning > 0
      const entry: PenEntry = {
        key: ++keySeqRef.current,
        id: null,
        page,
        color: s.color,
        width: s.width,
        pen: penOptionsOf(s, !useDevicePressure),
        pts: [
          useDevicePressure
            ? [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height, e.pressure]
            : [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height],
        ],
        finished: false,
      }
      entriesRef.current = [...entriesRef.current, entry]
      activeEntryRef.current = entry
      pressingRef.current = true
      bump()
      try {
        container.setPointerCapture(e.pointerId)
      }
      catch {
        /* pointer 已释放等异常不阻塞出轨迹 */
      }
      wake()
    }

    const onPointerMove = (e: PointerEvent) => {
      const entry = activeEntryRef.current
      if (!pressingRef.current || !entry)
        return
      e.preventDefault()
      e.stopPropagation()
      const pageEl = pageElOf(entry.page)
      const rect = pageEl?.getBoundingClientRect()
      if (!pageEl || !rect || rect.width <= 0 || rect.height <= 0)
        return
      // 越界点钳回页内:拖出页面的段以边界坐标入库,避免落库后被页内 viewBox 裁掉造成笔迹凭空消失
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
      const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
      const last = entry.pts[entry.pts.length - 1]
      const dx = (nx - last[0]) * rect.width
      const dy = (ny - last[1]) * rect.height
      if (dx * dx + dy * dy < MIN_SAMPLE_DIST * MIN_SAMPLE_DIST)
        return
      // 压感幅度>0 且手写笔落笔时逐点记录笔尖压力；其余模式点列不带压力维度（速度模拟重放）
      const useDevicePressure
        = e.pointerType === 'pen' && settingsRef.current.thinning > 0
      entry.pts.push(useDevicePressure
        ? [nx, ny, e.pressure]
        : [nx, ny])
      wake()
    }

    const endStroke = () => {
      if (!pressingRef.current)
        return
      pressingRef.current = false
      const entry = activeEntryRef.current
      activeEntryRef.current = null
      if (entry) {
        entry.finished = true
        commitTimerRef.current = window.setTimeout(commitGroup, AGGREGATE_GAP_MS)
        wake()
      }
    }

    /**
     * @description 点击系事件拦截：涂写态下页面区不触发链接跳转、批注浮条与选择语义。
     *  contextmenu 不拦（笔迹右键菜单可用）；目标为容器自身（滚动条/缝隙）时放行。
     */
    const onBlock = (e: Event) => {
      if (e.target === container)
        return
      if (e.target instanceof Element && e.target.closest('[data-pen-ignore]'))
        return
      e.preventDefault()
      e.stopPropagation()
    }

    // 光标：容器加类 + 全局规则 .pb-pen-active 强制十字光标
    container.classList.add('pb-pen-active')

    container.addEventListener('pointerdown', onPointerDown, true)
    container.addEventListener('pointermove', onPointerMove, true)
    container.addEventListener('pointerup', endStroke, true)
    container.addEventListener('pointercancel', endStroke, true)
    container.addEventListener('mousedown', onBlock, true)
    container.addEventListener('click', onBlock, true)
    container.addEventListener('auxclick', onBlock, true)
    container.addEventListener('dblclick', onBlock, true)
    window.addEventListener('pointerup', endStroke)
    window.addEventListener('pointercancel', endStroke)
    return () => {
      container.classList.remove('pb-pen-active')
      container.removeEventListener('pointerdown', onPointerDown, true)
      container.removeEventListener('pointermove', onPointerMove, true)
      container.removeEventListener('pointerup', endStroke, true)
      container.removeEventListener('pointercancel', endStroke, true)
      container.removeEventListener('mousedown', onBlock, true)
      container.removeEventListener('click', onBlock, true)
      container.removeEventListener('auxclick', onBlock, true)
      container.removeEventListener('dblclick', onBlock, true)
      window.removeEventListener('pointerup', endStroke)
      window.removeEventListener('pointercancel', endStroke)
      cancelAnimationFrame(raf)
      // 卸载即冲刷未提交组（退出画笔态/切换文档），异步落库不阻塞卸载
      commitGroup()
    }
  }, [containerRef, commitGroup])

  // 实时层压住页面内容与批注卡、让位于查找栏(z-40):绘制中不遮查找栏
  return (
    <svg className="pointer-events-none fixed inset-0 z-35 size-full">
      {entriesRef.current.map(e => (
        <path
          key={e.key}
          ref={(el) => {
            if (el)
              pathElsRef.current.set(e.key, el)
            else pathElsRef.current.delete(e.key)
          }}
          fill={e.color}
        />
      ))}
    </svg>
  )
}
