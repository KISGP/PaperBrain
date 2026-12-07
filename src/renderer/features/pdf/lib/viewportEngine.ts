/**
 * @description 视口引擎：阅读器 PDF 两相位视口架构的承载者（每标签一个实例）。settled 相位持有布局表、scale、虚拟化窗口与位图缓存，一次提交、React 切片订阅；
 * interactive 相位在容器宽连续变化期间冻结 settled，wrap 以 CSS transform 连续缩放对齐宽度——零 React 提交、零重栅格零解码；宽度静默 SETTLE_QUIET_MS 后一次结算
 * （gsap overwrite 终止补间时 onComplete 不触发，静默判定天然覆盖该边界）。位图与 scale 解耦（transform-first）：显示唯一化为 k 桥接，重栅格只剩新页首渲染与空闲对齐两类时机，interactive 期栅格只入暂存、settle 批量提交。
 */

import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PdfRenderResult } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { createStore } from 'zustand/vanilla'

/**
 * @description 页面排布间距 / 留白（与容器 gap-3 / py-6 一致；横向模式 px-6 对应 PADX）。
 */
const GAP = 12
const PADY = 24
const PADX = 24
/**
 * @description 已渲染页缓存上限（类似 pdf.js 的 BUFFER_SIZE）：多留几页，快速滚动/回看不至重新渲染。
 */
const BUFFER = 10
/**
 * @description 宽度静默判定窗口：最后一次宽度变化后静默该时长即结算。
 */
const SETTLE_QUIET_MS = 130
/**
 * @description 放大方向对齐去抖：上采样显示发糊不可持久，settle / 缩放 tick 后快去抖排队对齐。
 */
const RASTER_DEBOUNCE_MS = 160
/**
 * @description 缩小方向空闲对齐静默窗：settle 后静默该时长才排队对齐（连点期间被反复重置，零重排）。
 */
const IDLE_ALIGN_QUIET_MS = 2000
/**
 * @description 对齐偏差阈值：位图档位与 settled scale 的相对偏差超过该值才排对齐栅格。
 */
const ALIGN_EPSILON = 0.02
/**
 * @description 布局重排后的滚动抑制窗口（ms）：抑制换页回写与 anchor 恢复互相打架。
 */
const LAYOUT_SUPPRESS_MS = 100
/**
 * @description scale 边界（工具栏输入在其内部钳制 0.4~4；滚轮缩放允许更宽范围）。
 */
const SCALE_MIN = 0.2
const SCALE_MAX = 6

/**
 * @description 批注 gutter 固定宽度：卡列显隐只跟随批注开关，宽度不随剩余空间收窄。
 */
export const ANN_GUTTER_WIDTH = 200

/**
 * @description 视图形态：vertical=纵向单栏（默认）；dual=纵向双栏（1-2/3-4 简单配对成行）；horizontal=横向滚动单行。
 */
export type ViewMode = 'vertical' | 'dual' | 'horizontal'
export type FitMode = 'none' | 'width' | 'height'

/**
 * @description 页面排布表：纵向单栏每页一行；双栏配对成行；横向按列排（colOffsets 为页左缘 X）。
 */
export interface PageLayout {
  heights: number[]
  widths: number[]
  offsets: number[]
  rows: Array<{ pages: number[], offset: number, height: number }>
  colOffsets: number[]
  contentH: number
}

/**
 * @description 单页位图状态：PageView 按页订阅；bitmap 暂存使页短暂离开虚拟化窗口后重进免重渲染。
 */
export interface PageBitmapState {
  /** 位图本体（渲染完成；画布重挂载时可即时重上屏；页离开虚拟化窗口时关闭） */
  bitmap: ImageBitmap | null
  /** 位图渲染所用 scale（表面桥接比例 = settledScale / drawnScale） */
  drawnScale: number
  /** 位图 CSS 尺寸（未乘 dpr） */
  w: number
  h: number
  /** 递增序号：位图到达/失败都推进，驱动 PageView 与文本层更新 */
  version: number
  failed?: string
}

/**
 * @description 引擎发布的已结算排版、页位图与尺寸结算状态。
 */
export interface ViewportState {
  /** settled 容器宽（pages 容器 clientWidth；interactive 期间保持结算值） */
  containerW: number
  /** 容器尺寸仍在结算，首屏保持加载状态。 */
  layoutPending: boolean
  /** settled scale */
  scale: number
  fitMode: FitMode
  viewMode: ViewMode
  /** 当前页（1 基） */
  page: number
  /** 虚拟化窗口：参与渲染的页集合（升序） */
  renderPages: number[]
  layout: PageLayout
  /** 每页位图状态（缺页 = 未渲染过） */
  bitmaps: Record<number, PageBitmapState>
}

/**
 * @description 引擎输入：文档侧数据与 fit 策略参数（只在 fit 计算时读取）。
 */
export interface ViewportInputs {
  pageSizes: { w: number, h: number }[]
  pageCount: number
  client: PdfDocClient | null
  annotationsVisible: boolean
}

/**
 * @description 首次生成 PDF 布局时使用的阅读位置和缩放设置。
 */
interface InitialView {
  page: number
  ratioY?: number
  scale?: number
  fitMode?: FitMode
}

/**
 * @description 页面表面元素：引擎是这些元素 transform 与位图上屏的唯一写手。
 */
export interface PageSurfaceEls {
  wrap: HTMLElement
  canvas: HTMLCanvasElement
  textLayer: HTMLElement
}

const EMPTY_LAYOUT: PageLayout = {
  heights: [],
  widths: [],
  offsets: [],
  rows: [],
  colOffsets: [],
  contentH: 0,
}

/**
 * @description 页 → 所在行（双栏；纵向每页自成一行）。rows 空时回退自身一行。
 */
function rowOfPage(n: number, rows: Array<{ pages: number[] }>): number {
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].pages.includes(n))
      return i
  }
  return Math.max(0, n - 1)
}

/**
 * @description 返回视口顶部所在的纵向行，页间距归入前一行。
 */
function rowAtTop(rows: PageLayout['rows'], top: number): PageLayout['rows'][number] {
  let row = rows[0]
  for (let i = 1; i < rows.length && rows[i].offset <= top; i++)
    row = rows[i]
  return row
}

/**
 * @description 横向落页定位：目标页（0 基 idx）页中心对齐视口中点所需的 scrollLeft（中点判定下落页即当前页）。
 */
function centeredScrollLeft(idx: number, colOffsets: number[], widths: number[], clientW: number): number {
  return Math.max(0, (colOffsets[idx] ?? 0) + (widths[idx] ?? 0) / 2 - clientW / 2)
}

/**
 * @description 布局表构建（纯函数）：纵向单栏每页一行；双栏 1-2/3-4 配对（行高取较大者、行内顶对齐）。
 *  横向单行按列排，contentH 为最高页。
 */
function buildLayout(viewMode: ViewMode, pageSizes: { w: number, h: number }[], scale: number): PageLayout {
  const heights = pageSizes.map(s => Math.round(s.h * scale))
  const widths = pageSizes.map(s => Math.round(s.w * scale))
  if (viewMode === 'dual') {
    const rows: Array<{ pages: number[], offset: number, height: number }> = []
    let y = PADY
    for (let i = 0; i < heights.length; i += 2) {
      // 右页存在条件是 i+2 <= 总页数（含「第 2 页恰为最后一页」），仅末行奇数页时无右页
      const pages = [
        i + 1,
        ...(i + 2 <= heights.length
          ? [i + 2]
          : []),
      ]
      const h = Math.max(...pages.map(p => heights[p - 1]))
      rows.push({ pages, offset: y, height: h })
      y += h + GAP
    }
    const offsets = Array.from({ length: heights.length }, () => 0)
    for (const r of rows) {
      for (const p of r.pages) offsets[p - 1] = r.offset
    }
    return {
      heights,
      widths,
      offsets,
      rows,
      colOffsets: [],
      contentH: 0,
    }
  }
  if (viewMode === 'horizontal') {
    const colOffsets: number[] = []
    let x = PADX
    for (let i = 0; i < widths.length; i++) {
      colOffsets.push(x)
      x += widths[i] + GAP
    }
    const contentH = heights.length
      ? Math.max(...heights)
      : 0
    return {
      heights,
      widths,
      offsets: [],
      rows: [],
      colOffsets,
      contentH,
    }
  }
  const offsets: number[] = []
  const rows: Array<{ pages: number[], offset: number, height: number }> = []
  let y = PADY
  for (let i = 0; i < heights.length; i++) {
    offsets.push(y)
    rows.push({
      pages: [i + 1],
      offset: y,
      height: heights[i],
    })
    y += heights[i] + GAP
  }
  return {
    heights,
    widths,
    offsets,
    rows,
    colOffsets: [],
    contentH: 0,
  }
}

/**
 * @description 收编测量、settle 判定、fit 策略、布局表、虚拟化窗口、渲染调度与位图缓存。
 * React 组件经 store 按切片订阅 settled 状态，表面元素的 transform 与位图上屏由引擎独占写入。
 * @remarks 线程模型：引擎全程运行于渲染进程主线程，与 doc worker 的串行渲染队列通过。
 * PdfDocClient 的 key 取消语义协作（引擎只负责调度，worker 仍是串行执行者）。
 */
export class PdfViewportEngine {
  /** 订阅源：React 经 useViewport 按切片订阅；引擎内部经 getState/setState 读写 */
  readonly store = createStore<ViewportState>(() => ({
    containerW: 0,
    layoutPending: false,
    scale: 1.2,
    fitMode: 'none',
    viewMode: 'vertical',
    page: 1,
    renderPages: [],
    layout: EMPTY_LAYOUT,
    bitmaps: {},
  }))

  private inputs: ViewportInputs = {
    pageSizes: [],
    pageCount: 0,
    client: null,
    annotationsVisible: true,
  }

  private el: HTMLElement | null = null
  private ro: ResizeObserver | null = null
  /** 当前页镜像（滚动高频读取，避免走 store） */
  private pageRef = 1
  /** 滚动锚点：布局重排时按「页 + 页内比例」恢复视口位置 */
  private anchor: { page: number, ratio: number } = { page: 1, ratio: 0 }
  /** 换页回写抑制截止时间戳（goPage/goToPos 平滑滚动与布局恢复期间不计当前页） */
  private suppressScrollUntil = 0
  private prevLayout: PageLayout = EMPTY_LAYOUT
  /** interactive 期间最近一次容器宽（结算值来源） */
  private lastW = 0
  private lastH = 0
  private settleTimer = 0
  /** 空闲对齐定时器：settle / 缩放 tick 后按方向（放大快去抖 / 缩小长静默）重置 */
  private alignTimer = 0
  /** 两相位显式状态：interactive=容器宽连续变化期间（settle 定时未决） */
  private phase: 'settled' | 'interactive' = 'settled'
  /** interactive 期暂存的栅格结果：settle 一次批量提交（同页顶掉旧档，scale 过期即弃） */
  private staged: Array<{ page: number, scale: number, res: PdfRenderResult }> = []
  /** 各页文本层构建档位：文本层桥接 transform 的分母（构建完成时由文本层钩子上报） */
  private textScales = new Map<number, number>()
  /** 已排定的栅格请求：page → 定时器与目标 scale（scale 变化时重排） */
  private pendingRaster = new Map<number, { timer: number, scale: number }>()
  /** 在途栅格请求：page → 请求所用 scale（settle 后据此取消过期请求，避免 worker 空转） */
  private inFlight = new Map<number, number>()
  /** 光栅代际令牌：文档重接线时自增，过期请求的结果按代际丢弃 */
  private docEpoch = 0
  /** 页面表面注册表：transform 与位图上屏的唯一写手 */
  private surfaces = new Map<number, PageSurfaceEls>()
  private openingPages: number[] = []
  private pendingMeasuredScroll: { layout: PageLayout, page: number, ratio: number, mode: ViewMode } | null = null
  private scrollRaf = 0

  /**
   * @description 挂载 pages 容器：接手 ResizeObserver、滚动与滚轮监听；重复调用以最后一次为准。
   */
  setContainer(el: HTMLElement | null): void {
    if (this.el === el)
      return
    if (this.ro) {
      this.ro.disconnect()
      this.ro = null
    }
    if (this.el) {
      this.el.removeEventListener('scroll', this.onScroll)
      this.el.removeEventListener('wheel', this.onWheel)
    }
    this.el = el
    if (!el)
      return
    this.ro = new ResizeObserver(() => this.onResize())
    this.ro.observe(el)
    el.addEventListener('scroll', this.onScroll, { passive: true })
    el.addEventListener('wheel', this.onWheel, { passive: false })
    this.onResize()
  }

  /**
   * @description 更新文档侧输入：页尺寸变化重建布局并在 fit 模式下重算 scale；其余变更只影响下一次 fit 计算。
   * @param inputs 文档尺寸、客户端与批注显示选项。
   * @param initialView 首次布局的阅读位置和缩放设置。
   * @remarks StrictMode 重跑 effect 时允许同一实例重新接收文档输入。
   */
  setInputs(inputs: ViewportInputs, initialView?: InitialView): void {
    const sizesChanged = inputs.pageSizes !== this.inputs.pageSizes
    const documentChanged = inputs.client !== this.inputs.client
    this.inputs = inputs
    if (!sizesChanged && !initialView) {
      this.scheduleRasters()
      return
    }
    if (documentChanged) {
      // 旧文档的光栅资产整体作废：位图关闭、在途与已排请求清空，过期结果由代际令牌拦截
      this.docEpoch += 1
      for (const e of this.staged) e.res.bitmap.close()
      this.staged = []
      const bitmaps = this.store.getState().bitmaps
      for (const key of Object.keys(bitmaps)) bitmaps[+key].bitmap?.close()
      this.inFlight.clear()
      for (const [, pend] of this.pendingRaster) window.clearTimeout(pend.timer)
      this.pendingRaster.clear()
      this.store.setState({ bitmaps: {} })
    }
    const s = this.store.getState()
    if (initialView) {
      const page = Math.min(initialView.page, inputs.pageCount)
      this.pageRef = page
      this.anchor = { page, ratio: initialView.ratioY ?? 0 }
      const containerW = this.el?.clientWidth ?? s.containerW
      const fitMode = initialView.fitMode ?? s.fitMode
      const fitScale = fitMode === 'none'
        ? null
        : this.fitScaleFor(fitMode, containerW)
      const scale = fitScale ?? initialView.scale ?? s.scale
      this.store.setState({ page, scale, fitMode, containerW })
      this.relayout()
      return
    }
    const retained = sizesChanged && !documentChanged
      ? this.captureMeasuredScroll()
      : null
    const next = s.fitMode === 'none'
      ? null
      : this.fitScaleFor(s.fitMode, s.containerW)
    if (next !== null && next !== s.scale)
      this.commitScale(next, !retained)
    else this.relayout(!retained)
    this.pendingMeasuredScroll = retained && { ...retained, layout: this.store.getState().layout }
  }

  /**
   * @description 将首屏可见页加入渲染窗口，首次显示后恢复常规窗口选择。
   */
  setOpeningPages(pages: number[]): void {
    if (pages.length === this.openingPages.length && pages.every((page, i) => page === this.openingPages[i]))
      return
    this.openingPages = pages
    if (pages.length)
      this.recomputeVirtualization()
  }

  /**
   * @description 在 React 提交新页尺寸后恢复可见页的屏内位置。
   */
  applyMeasuredScroll(layout: PageLayout): void {
    const retained = this.pendingMeasuredScroll
    const el = this.el
    const state = this.store.getState()
    if (!retained || !el || layout !== state.layout)
      return
    this.pendingMeasuredScroll = null
    if (layout !== retained.layout || retained.mode !== state.viewMode)
      return
    this.suppressScrollUntil = Date.now() + LAYOUT_SUPPRESS_MS
    const idx = retained.page - 1
    if (retained.mode === 'horizontal') {
      el.scrollLeft = layout.colOffsets[idx] + retained.ratio * layout.widths[idx]
    }
    else {
      const row = layout.rows[rowOfPage(retained.page, layout.rows)]
      if (row)
        el.scrollTop = row.offset + retained.ratio * row.height
    }
  }

  /**
   * @description 记录尺寸补齐前的可见页以及视口相对页边缘的位置。
   */
  private captureMeasuredScroll(): { page: number, ratio: number, mode: ViewMode } | null {
    const el = this.el
    const { layout, viewMode } = this.store.getState()
    if (!el || !layout.heights.length)
      return null
    if (viewMode === 'horizontal') {
      const idx = this.pageRef - 1
      return {
        page: this.pageRef,
        ratio: (el.scrollLeft - layout.colOffsets[idx]) / Math.max(1, layout.widths[idx]),
        mode: viewMode,
      }
    }
    const row = rowAtTop(layout.rows, el.scrollTop)
    return {
      page: row.pages[0],
      ratio: (el.scrollTop - row.offset) / Math.max(1, row.height),
      mode: viewMode,
    }
  }

  /**
   * @description 设置 scale（数字或 updater，与 setState 同形）：布局即时提交，栅格按去抖窗口重排。
   */
  setScale(action: number | ((prev: number) => number)): void {
    const cur = this.store.getState().scale
    const raw = typeof action === 'function'
      ? action(cur)
      : action
    const next = Math.max(SCALE_MIN, Math.min(SCALE_MAX, +raw.toFixed(3)))
    if (next === cur)
      return
    this.commitScale(next)
  }

  /**
   * @description 设置 fit 模式：进入 width/height 立即按当前容器宽重算 scale 提交。
   */
  setFitMode(mode: FitMode): void {
    const s = this.store.getState()
    if (s.fitMode === mode)
      return
    if (mode === 'none') {
      this.store.setState({ fitMode: mode })
      return
    }
    this.store.setState({ fitMode: mode })
    const next = this.fitScaleFor(mode, s.containerW)
    if (next !== null && next !== s.scale)
      this.commitScale(next)
  }

  /**
   * @description 切换视图形态：横向强制 fit-height；双栏在 fit-width 下按两页宽之和重算。
   */
  setViewMode(mode: ViewMode): void {
    const s = this.store.getState()
    if (s.viewMode === mode)
      return
    if (mode !== 'vertical')
      this.anchor = { page: this.pageRef, ratio: 0 }
    if (mode === 'horizontal') {
      this.store.setState({ viewMode: mode, fitMode: 'height' })
      const next = this.fitScaleFor('height', s.containerW)
      if (next !== null && next !== s.scale)
        this.commitScale(next)
      else this.relayout()
      return
    }
    this.store.setState({ viewMode: mode })
    if (mode === 'dual' && s.fitMode === 'width') {
      const next = this.fitScaleFor('width', s.containerW)
      if (next !== null && next !== s.scale) {
        this.commitScale(next)
        return
      }
    }
    this.relayout()
  }

  /**
   * @description 跳页时将横向页面居中，或将纵向行顶对齐。
   * @param n 目标页码，超出范围时取最接近的有效页。
   * @param behavior 首次定位使用 instant，手动跳页默认平滑滚动。
   */
  goPage(n: number, behavior: ScrollBehavior = 'smooth'): void {
    this.goToPos(n, 0, PADY, behavior)
  }

  /**
   * @description 跳转到指定页的页内纵向比例位置（ratioY: 0=页顶 1=页底）；横向模式整页可见，落页居中即可。
   * @param target 目标页码。
   * @param ratioY 页内纵向比例，0 为页顶，1 为页底。
   * @param verticalOffset 纵向模式下目标位置到视口顶部的留白。
   * @param behavior 首次定位使用 instant，手动导航默认平滑滚动。
   */
  goToPos(target: number, ratioY: number, verticalOffset = 80, behavior: ScrollBehavior = 'smooth'): void {
    const el = this.el
    const t = Math.min(Math.max(1, target), this.inputs.pageCount || 1)
    this.anchor = { page: t, ratio: ratioY }
    this.setPageValue(t)
    if (!el)
      return
    const { rows, colOffsets, widths, heights } = this.store.getState().layout
    const suppressMs = behavior === 'smooth'
      ? 700
      : LAYOUT_SUPPRESS_MS
    this.suppressScrollUntil = Date.now() + suppressMs
    if (this.store.getState().viewMode === 'horizontal') {
      el.scrollTo({
        left: centeredScrollLeft(t - 1, colOffsets, widths, el.clientWidth),
        behavior,
      })
    }
    else {
      const row = rows[rowOfPage(t, rows)]
      const rowH = row?.height || heights[t - 1] || 1
      const y = (row?.offset ?? 0) + Math.round(ratioY * rowH)
      el.scrollTo({
        top: Math.max(0, y - verticalOffset),
        behavior,
      })
    }
  }

  /**
   * @description 按视口顶部计算纵向阅读位置，使页码与页内比例使用同一坐标。
   * @returns 页码与页内比例；视口或布局未就绪时返回 null。
   */
  getReadingPosition(): { page: number, ratioY: number } | null {
    const el = this.el
    const { layout, viewMode } = this.store.getState()
    if (!el || !layout.heights.length)
      return null
    if (viewMode === 'horizontal')
      return { page: this.pageRef, ratioY: 0 }

    const top = el.scrollTop
    const row = rowAtTop(layout.rows, top)

    return {
      page: row.pages[0],
      ratioY: Math.max(0, Math.min(1, (top - row.offset) / Math.max(1, row.height))),
    }
  }

  /**
   * @description 注册页面表面：引擎接管其 transform 与位图上屏；已有位图时立即重上屏（页重进虚拟化窗口免重渲染）。
   */
  registerSurface(page: number, els: PageSurfaceEls): void {
    els.wrap.style.transformOrigin = '50% 0'
    els.canvas.style.transformOrigin = '0 0'
    this.surfaces.set(page, els)
    const s = this.store.getState()
    const bmp = s.bitmaps[page]
    if (bmp?.bitmap) {
      this.paintBitmap(page, els, bmp)
    }
    else {
      const ps = this.inputs.pageSizes[page - 1]
      if (ps) {
        // 首绘铺出目标尺寸的透明画布：wrap 衬底色透出，避免默认 300×150 灰块
        els.canvas.style.width = `${ps.w * s.scale}px`
        els.canvas.style.height = `${ps.h * s.scale}px`
      }
    }
    this.applySurfaceTransforms()
    this.scheduleRasters()
  }

  /**
   * @description 注销页面表面：取消该页排定与在途的栅格请求并清除构建档位。
   */
  unregisterSurface(page: number): void {
    this.surfaces.delete(page)
    this.textScales.delete(page)
    const pend = this.pendingRaster.get(page)
    if (pend) {
      window.clearTimeout(pend.timer)
      this.pendingRaster.delete(page)
    }
    if (this.inFlight.has(page)) {
      this.inputs.client?.cancel(`page:${page}`)
      this.inFlight.delete(page)
    }
  }

  /**
   * @description 销毁引擎：断开观测与监听、清空全部定时器、暂存栅格、构建档位与表面注册；可重新。
   *  setInputs/setContainer 接线复用（StrictMode 卸载-重挂模拟）；doc client 生命周期归调用方，此处不触碰。
   */
  destroy(): void {
    if (this.settleTimer)
      window.clearTimeout(this.settleTimer)
    if (this.alignTimer)
      window.clearTimeout(this.alignTimer)
    for (const pend of this.pendingRaster.values()) window.clearTimeout(pend.timer)
    this.pendingRaster.clear()
    for (const e of this.staged) e.res.bitmap.close()
    this.staged = []
    this.textScales.clear()
    if (this.scrollRaf)
      cancelAnimationFrame(this.scrollRaf)
    if (this.ro) {
      this.ro.disconnect()
      this.ro = null
    }
    if (this.el) {
      this.el.removeEventListener('scroll', this.onScroll)
      this.el.removeEventListener('wheel', this.onWheel)
    }
    // el/ro 置空：destroy 后 setContainer(同一元素) 走完整重挂路径（ref 回调在 StrictMode 重挂模拟中不重跑）
    this.el = null
    this.surfaces.clear()
  }

  // ---------- 内部：fit 与布局 ----------

  /**
   * @description fit scale 计算（width：基准页宽 + 批注 gutter 预留；height：可视高 - 工具余量；双栏按两页宽之和）。
   */
  private fitScaleFor(mode: FitMode, containerW: number): number | null {
    const { pageSizes, annotationsVisible } = this.inputs
    const base = pageSizes[this.pageRef - 1]
    if (!base || !containerW || !this.el)
      return null
    const clampS = (v: number) => Math.max(SCALE_MIN, Math.min(SCALE_MAX, +v.toFixed(3)))
    if (mode === 'height') {
      // 用 border-box 高度（含 padding，且不受滚动条出现/消失影响）来算，避免「适应高度」时
      // 因水平滚动条忽隐忽现导致 clientHeight 反复变化 → scale 来回抖 → 最后一刻抽搐。
      const ch = this.el.getBoundingClientRect().height
      return clampS((ch - 56) / base.h)
    }
    // 批注 gutter 预留：批注可见即按固定宽预留，单栏每页左右各一条（2g）；双栏两页各左右两条（4g）——
    // 预留必须按「有批注页渲染出的 gutter 总宽」算，少预留会让行溢出出现横向滚动
    let g = 0
    if (annotationsVisible) {
      // 守卫：容器放不下「最小可读页 + 两侧 gutter」时不预留，页面保持可读宽度，溢出交横向滚动
      const MIN_PAGE = 520
      if (containerW - 40 - 2 * ANN_GUTTER_WIDTH >= MIN_PAGE)
        g = ANN_GUTTER_WIDTH
    }
    if (this.store.getState().viewMode === 'dual') {
      const i = this.pageRef - 1
      const b = i + 1 < pageSizes.length
        ? pageSizes[i + 1].w
        : 0
      return clampS((containerW - 40 - GAP - 4 * g) / Math.max(1, base.w + b))
    }
    return clampS((containerW - 40 - 2 * g) / base.w)
  }

  /**
   * @description 按当前 settled 状态重建布局并提交：anchor 恢复滚动位置 + 虚拟化重算 + 栅格排程。
   */
  private relayout(restoreScroll = true): void {
    const s = this.store.getState()
    const layout = buildLayout(s.viewMode, this.inputs.pageSizes, s.scale)
    this.prevLayout = s.layout
    this.store.setState({ layout })
    if (restoreScroll)
      this.restoreScrollForLayout()
    this.recomputeVirtualization()
    this.scheduleRasters()
  }

  /**
   * @description 提交缩放与布局，取消过期栅格后重新安排首绘，并按缩放方向延迟对齐已有位图。
   */
  private commitScale(next: number, restoreScroll = true): void {
    const s = this.store.getState()
    const prev = s.scale
    const layout = buildLayout(s.viewMode, this.inputs.pageSizes, next)
    this.prevLayout = s.layout
    this.store.setState({ scale: next, layout })
    if (restoreScroll)
      this.restoreScrollForLayout()
    this.recomputeVirtualization()
    this.cancelStaleRasters()
    this.applySurfaceTransforms()
    this.scheduleRasters()
    this.scheduleAlign(next > prev
      ? RASTER_DEBOUNCE_MS
      : IDLE_ALIGN_QUIET_MS)
  }

  /**
   * @description 布局重排后的滚动恢复：保持「当前页」不跳变，按形态恢复滚动位置（旧布局有内容且真变化才动作）。
   */
  private restoreScrollForLayout(): void {
    const el = this.el
    const prev = this.prevLayout
    const layout = this.store.getState().layout
    if (!el || !prev.heights.length || !layout.heights.length)
      return
    const changed
      = prev.heights.length !== layout.heights.length
        || prev.heights.some((h, i) => h !== layout.heights[i])
        || prev.rows.length !== layout.rows.length
        || prev.colOffsets.length !== layout.colOffsets.length
        || prev.colOffsets.some((x, i) => x !== layout.colOffsets[i])
    if (!changed)
      return
    const idx = Math.min(Math.max(0, this.pageRef - 1), layout.heights.length - 1)
    this.suppressScrollUntil = Date.now() + LAYOUT_SUPPRESS_MS
    if (this.store.getState().viewMode === 'horizontal') {
      el.scrollLeft = centeredScrollLeft(idx, layout.colOffsets, layout.widths, el.clientWidth)
    }
    else {
      const row = layout.rows[rowOfPage(idx + 1, layout.rows)]
      const ratio = this.anchor.ratio || 0
      const target = (row?.offset ?? layout.offsets[idx]) + ratio * (row?.height ?? layout.heights[idx])
      el.scrollTop = Math.max(0, target)
    }
  }

  // ---------- 内部：虚拟化 ----------

  /**
   * @description 虚拟化窗口重算：可见页集合 ∪ 最近渲染页，按离当前页远近保留 BUFFER 页。
   */
  private recomputeVirtualization(): void {
    const s = this.store.getState()
    const n = this.inputs.pageSizes.length
    if (!n)
      return
    const { rows } = s.layout
    let visible: number[]
    if (s.viewMode === 'dual' && rows.length) {
      const r = rowOfPage(s.page, rows)
      visible = [
        ...rows[Math.max(0, r - 1)].pages,
        ...rows[r].pages,
        ...rows[Math.min(rows.length - 1, r + 1)].pages,
      ]
    }
    else if (s.viewMode === 'horizontal') {
      visible = [
        s.page - 2,
        s.page - 1,
        s.page,
        s.page + 1,
        s.page + 2,
      ].filter(p => p >= 1 && p <= n)
    }
    else {
      visible = [s.page - 1, s.page, s.page + 1].filter(p => p >= 1 && p <= n)
    }
    const prev = s.renderPages.filter(p => p >= 1 && p <= n)
    const opening = new Set(this.openingPages)
    const uniq = [
      ...new Set([
        ...visible,
        ...prev,
        ...opening,
      ]),
    ]
    uniq.sort((a, b) => Number(opening.has(b)) - Number(opening.has(a))
      || Math.abs(a - s.page) - Math.abs(b - s.page) || a - b)
    const next = uniq.slice(0, Math.max(BUFFER, opening.size)).sort((a, b) => a - b)
    const same
      = next.length === s.renderPages.length && next.every((v, i) => v === s.renderPages[i])
    if (same)
      return
    this.store.setState({ renderPages: next })
    // 离开窗口的页关闭位图（内存上界 = BUFFER + 在途）
    const keep = new Set(next)
    const bitmaps = {
      ...this.store.getState().bitmaps,
    }
    let dropped = false
    for (const key of Object.keys(bitmaps)) {
      const p = +key
      if (!keep.has(p) && bitmaps[p].bitmap) {
        bitmaps[p].bitmap?.close()
        bitmaps[p] = { ...bitmaps[p], bitmap: null }
        dropped = true
      }
    }
    if (dropped)
      this.store.setState({ bitmaps })
    this.scheduleRasters()
  }

  // ---------- 内部：测量扰动与两相位结算 ----------

  /**
   * @description 容器尺寸扰动入口：进入 interactive（fit 模式下桥接连续缩放），静默后一次结算。
   *  fit-width 看宽度、fit-height 看高度（getBoundingClientRect 取 current 高，含 padding）；
   *  fit-none 下宽度变化只结算 gutter（容器宽），页面尺寸不随视口变化。
   */
  private onResize = (): void => {
    if (!this.el)
      return
    const w = this.el.clientWidth
    const h = this.el.clientHeight
    const s = this.store.getState()
    const widthChanged = Math.abs(w - this.lastW) >= 0.5
    if (!widthChanged && h === this.lastH)
      return
    this.lastW = w
    this.lastH = h
    if (!s.layoutPending)
      this.store.setState({ layoutPending: true })
    this.phase = 'interactive'
    if (s.fitMode === 'width') {
      const target = this.fitScaleFor('width', w)
      if (target !== null)
        this.applyInteractiveBridge(target)
    }
    else if (s.fitMode === 'height') {
      const target = this.fitScaleFor('height', w)
      if (target !== null)
        this.applyInteractiveBridge(target)
    }
    if (this.settleTimer)
      window.clearTimeout(this.settleTimer)
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0
      this.settle()
    }, SETTLE_QUIET_MS)
  }

  /**
   * @description interactive → settled 结算：批量提交暂存栅格；提交容器宽；fit 模式下按新尺寸重算 scale（一次提交）。
   */
  private settle(): void {
    this.phase = 'settled'
    this.commitStaged()
    const s = this.store.getState()
    const widthChanged = this.lastW !== s.containerW
    if (widthChanged)
      this.store.setState({ containerW: this.lastW })
    const next = s.fitMode !== 'none' && (widthChanged || s.fitMode === 'height')
      ? this.fitScaleFor(s.fitMode, this.lastW)
      : null
    if (next !== null && next !== s.scale)
      this.commitScale(next)
    else if (widthChanged || s.fitMode !== 'none')
      this.applySurfaceTransforms()
    this.store.setState({ layoutPending: false })
  }

  /**
   * @description 批量提交 interactive 期暂存的栅格结果：一次 store 提交 + 批量上屏（scale 过期即弃）。
   *  提交发生在 scale 结算之前——先上屏手头位图（桥接显示），偏差交给空闲对齐收敛。
   */
  private commitStaged(): void {
    if (!this.staged.length)
      return
    const staged = this.staged
    this.staged = []
    const s = this.store.getState()
    const bitmaps = { ...s.bitmaps }
    const replacedBitmaps: ImageBitmap[] = []
    let dirty = false
    for (const { page, scale, res } of staged) {
      if (scale !== s.scale || !s.renderPages.includes(page)) {
        res.bitmap.close()
        continue
      }
      const prev = bitmaps[page]
      if (prev?.bitmap)
        replacedBitmaps.push(prev.bitmap)
      const bmp: PageBitmapState = {
        bitmap: res.bitmap,
        drawnScale: scale,
        w: res.cssWidth,
        h: res.cssHeight,
        version: (prev?.version ?? 0) + 1,
      }
      bitmaps[page] = bmp
      const els = this.surfaces.get(page)
      if (els)
        this.paintBitmap(page, els, bmp)
      dirty = true
    }
    if (!dirty)
      return
    this.store.setState({ bitmaps })
    for (const bitmap of replacedBitmaps)
      bitmap.close()
    this.applySurfaceTransforms()
  }

  /**
   * @description interactive 桥接：wrap 以 scale(f) 连续缩放对齐可用宽度（内容基准与 wrap 同尺，居中缩放无跳位）。
   */
  private applyInteractiveBridge(target: number): void {
    const settled = this.store.getState().scale
    for (const els of this.surfaces.values()) {
      const f = target / settled
      els.wrap.style.transform = Math.abs(f - 1) < 0.0005
        ? ''
        : `scale(${f.toFixed(4)})`
    }
  }

  /**
   * @description settled 桥接：位图按位图档位（k = settledScale / drawnScale）、文本层按构建档位。
   *  （k = settledScale / 构建档位）缩放填满新尺寸 wrap，各自对齐重栅格完成后收敛为 1。
   */
  private applySurfaceTransforms(): void {
    const s = this.store.getState()
    for (const [page, els] of this.surfaces) {
      els.wrap.style.transform = ''
      const bmp = s.bitmaps[page]
      if (!bmp?.bitmap) {
        els.canvas.style.transform = ''
        els.textLayer.style.transform = ''
        continue
      }
      const k = s.scale / bmp.drawnScale
      els.canvas.style.transform = Math.abs(k - 1) < 0.0005
        ? ''
        : `scale(${k.toFixed(4)})`
      const kt = s.scale / (this.textScales.get(page) ?? bmp.drawnScale)
      els.textLayer.style.transform = Math.abs(kt - 1) < 0.0005
        ? ''
        : `scale(${kt.toFixed(4)})`
    }
  }

  /**
   * @description 上报文本层构建档位：文本层桥接 transform 按 settled / 构建档位计算（构建完成时由文本层钩子调用）。
   */
  setTextBuildScale(page: number, scale: number): void {
    this.textScales.set(page, scale)
    this.applySurfaceTransforms()
  }

  // ---------- 内部：滚动与当前页 ----------

  private onScroll = (): void => {
    if (this.scrollRaf)
      return
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0
      if (Date.now() < this.suppressScrollUntil)
        return
      this.computeCur()
    })
  }

  private onWheel = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      this.setScale(s => (e.deltaY < 0
        ? s * 1.1
        : s / 1.1))
      return
    }
    if (this.store.getState().viewMode !== 'horizontal')
      return
    // 滚轮即横滚：纵向滚距映射到 scrollLeft（deltaX 通道原样叠加，触控板横滑一致）
    e.preventDefault()
    if (this.el)
      this.el.scrollLeft += e.deltaY + e.deltaX
  }

  /**
   * @description 滚动换页判定：只维护「当前页」（跨页边界才提交），不做每帧 scroll 量状态。
   *  锚点按形态分派：纵向/双栏看 scrollTop（双栏行内取左页），横向看 scrollLeft（中点判定）。
   */
  private computeCur(): void {
    const el = this.el
    if (!el)
      return
    const { heights, offsets, rows, colOffsets } = this.store.getState().layout
    if (this.store.getState().viewMode === 'horizontal') {
      const n = colOffsets.length
      if (!n)
        return
      const anchorX = el.scrollLeft + el.clientWidth / 2
      let idx = 0
      for (let i = 0; i < n; i++) {
        if (colOffsets[i] <= anchorX)
          idx = i
        else break
      }
      const cur = idx + 1
      this.anchor = { page: cur, ratio: 0 }
      if (cur !== this.pageRef)
        this.setPageValue(cur)
      return
    }
    const n = heights.length
    if (!n)
      return
    const anchorY = el.scrollTop + Math.min(el.clientHeight * 0.35, 220)
    if (this.store.getState().viewMode === 'dual' && rows.length) {
      let r = 0
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].offset <= anchorY)
          r = i
        else break
      }
      const cur = rows[r].pages[0]
      this.anchor = { page: cur, ratio: 0 }
      if (cur !== this.pageRef)
        this.setPageValue(cur)
      return
    }
    let idx = 0
    for (let i = 0; i < n; i++) {
      if (offsets[i] <= anchorY)
        idx = i
      else break
    }
    const cur = idx + 1
    this.anchor = {
      page: cur,
      ratio: Math.max(0, Math.min(1, (el.scrollTop - offsets[idx]) / (heights[idx] || 1))),
    }
    if (cur !== this.pageRef)
      this.setPageValue(cur)
  }

  /**
   * @description 当前页提交：虚拟化重算 + fit 模式下基准页尺寸变化的重算 + 新可见页栅格排程。
   */
  private setPageValue(np: number): void {
    if (np === this.pageRef)
      return
    this.pageRef = np
    const s = this.store.getState()
    this.store.setState({ page: np })
    this.recomputeVirtualization()
    if (s.fitMode !== 'none') {
      const next = this.fitScaleFor(s.fitMode, s.containerW)
      if (next !== null && next !== s.scale)
        this.commitScale(next)
    }
    this.scheduleRasters()
  }

  // ---------- 内部：栅格调度与位图 ----------

  private dpr(): number {
    return Math.min(window.devicePixelRatio || 1, 2)
  }

  /**
   * @description 为缺少位图的页面排程，优先绘制首屏可见页与当前页。
   *  位图档位与 settled 的偏差不在此处理，对齐重栅格由空闲对齐调度器管。
   */
  private scheduleRasters(): void {
    const s = this.store.getState()
    if (!this.inputs.client)
      return
    const pages = [...s.renderPages].sort((a, b) => Math.abs(a - s.page) - Math.abs(b - s.page) || a - b)
    for (const p of pages) {
      if (s.bitmaps[p]?.bitmap)
        continue
      const fast = p === s.page || this.openingPages.includes(p)
        || (s.viewMode === 'horizontal' && Math.abs(p - s.page) === 1)
      this.queueRaster(p, s.scale, fast ? 10 : 180)
    }
  }

  /**
   * @description 空闲对齐排程：重置静默定时，delay 后对窗口内「位图档位与 settled 相对偏差超阈值」的页排队重栅格。
   *  （放大方向 delay=快去抖、缩小方向 delay=长静默；同档已对齐的页天然跳过）。
   */
  private scheduleAlign(delay: number): void {
    if (this.alignTimer)
      window.clearTimeout(this.alignTimer)
    this.alignTimer = window.setTimeout(() => {
      this.alignTimer = 0
      const s = this.store.getState()
      if (!this.inputs.client)
        return
      const pages = [...s.renderPages].sort((a, b) => Math.abs(a - s.page) - Math.abs(b - s.page) || a - b)
      for (const p of pages) {
        const bmp = s.bitmaps[p]
        if (!bmp?.bitmap)
          continue
        if (Math.abs(s.scale / bmp.drawnScale - 1) <= ALIGN_EPSILON)
          continue
        this.queueRaster(p, s.scale, p === s.page
          ? 10
          : 180)
      }
    }, delay)
  }

  /**
   * @description 排队单页栅格请求：去重（同 scale 已排/在途不重排），换档时顶掉旧排队。
   */
  private queueRaster(p: number, scale: number, delay: number): void {
    if (this.inFlight.get(p) === scale)
      return
    const pend = this.pendingRaster.get(p)
    if (pend) {
      if (pend.scale === scale)
        return
      window.clearTimeout(pend.timer)
    }
    const timer = window.setTimeout(() => {
      this.pendingRaster.delete(p)
      this.requestRaster(p)
    }, delay)
    this.pendingRaster.set(p, { timer, scale })
  }

  /**
   * @description scale 变化后取消在途与已排的过期请求：worker 队列只服务最新 scale，杜绝缩放期的重绘洪泛。
   */
  private cancelStaleRasters(): void {
    const s = this.store.getState()
    for (const [p, sc] of this.inFlight) {
      if (sc !== s.scale) {
        this.inputs.client?.cancel(`page:${p}`)
        this.inFlight.delete(p)
      }
    }
    for (const [p, pend] of this.pendingRaster) {
      if (pend.scale !== s.scale) {
        window.clearTimeout(pend.timer)
        this.pendingRaster.delete(p)
      }
    }
  }

  /**
   * @description 发起单页栅格：settled 态位图与 CSS 尺寸同帧上屏（原子切换语义）；interactive 态只入暂存，
   *  settle 批量提交（结果 scale 滞后时保持 k 桥接）。
   */
  private requestRaster(page: number): void {
    const s = this.store.getState()
    const client = this.inputs.client
    if (!client)
      return
    const scale = s.scale
    const epoch = this.docEpoch
    this.inFlight.set(page, scale)
    client
      .render(page, scale, this.dpr(), `page:${page}`)
      .then((res) => {
        if (epoch !== this.docEpoch) {
          res?.bitmap.close()
          return
        }
        if (this.inFlight.get(page) === scale)
          this.inFlight.delete(page)
        if (!res)
          return
        const current = this.store.getState()
        if (!this.el || !current.renderPages.includes(page)) {
          res.bitmap.close()
          return
        }
        if (this.phase === 'interactive') {
          // 相位门控：动画期不入 store 不上屏；途中缩放 tick 已换档的过期结果直接丢弃
          if (scale !== current.scale) {
            res.bitmap.close()
            return
          }
          this.staged = this.staged.filter((e) => {
            if (e.page !== page)
              return true
            e.res.bitmap.close()
            return false
          })
          this.staged.push({ page, scale, res })
          return
        }
        const prev = this.store.getState().bitmaps[page]
        const bmp: PageBitmapState = {
          bitmap: res.bitmap,
          drawnScale: scale,
          w: res.cssWidth,
          h: res.cssHeight,
          version: (prev?.version ?? 0) + 1,
        }
        this.store.setState({
          bitmaps: {
            ...this.store.getState().bitmaps,
            [page]: bmp,
          },
        })
        prev?.bitmap?.close()
        const els = this.surfaces.get(page)
        if (els)
          this.paintBitmap(page, els, bmp)
        this.applySurfaceTransforms()
      })
      .catch((err: unknown) => {
        if (epoch !== this.docEpoch)
          return
        if (this.inFlight.get(page) === scale)
          this.inFlight.delete(page)
        const prev = this.store.getState().bitmaps[page]
        this.store.setState({
          bitmaps: {
            ...this.store.getState().bitmaps,
            [page]: {
              bitmap: null,
              drawnScale: scale,
              w: 0,
              h: 0,
              version: (prev?.version ?? 0) + 1,
              failed: err instanceof Error
                ? err.message
                : String(err),
            },
          },
        })
        prev?.bitmap?.close()
      })
  }

  /**
   * @description 位图上屏：像素尺寸、CSS 尺寸（drawnScale 基准）与像素同帧写入；drawImage 不消费源位图，
   *  store 持有的位图保持可用——页重挂载的免重渲染快路径依赖这一点
   *  （transferFromImageBitmap 会转移源位图置 detached，上屏一次后快路径必抛 InvalidStateError）。
   */
  private paintBitmap(page: number, els: PageSurfaceEls, bmp: PageBitmapState): void {
    if (!bmp.bitmap)
      return
    try {
      els.canvas.width = bmp.bitmap.width
      els.canvas.height = bmp.bitmap.height
      els.canvas.style.width = `${bmp.w}px`
      els.canvas.style.height = `${bmp.h}px`
      const ctx = els.canvas.getContext('2d')
      if (ctx)
        ctx.drawImage(bmp.bitmap, 0, 0)
    }
    catch {
      // 位图已关闭等竞态：状态回收，重新排栅格兜底
      const prev = this.store.getState().bitmaps[page]
      if (prev?.bitmap === bmp.bitmap) {
        this.store.setState({
          bitmaps: {
            ...this.store.getState().bitmaps,
            [page]: { ...prev, bitmap: null },
          },
        })
        this.scheduleRasters()
      }
    }
  }
}
