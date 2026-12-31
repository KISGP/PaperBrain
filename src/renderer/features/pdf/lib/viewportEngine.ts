/**
 * @description 视口引擎按阅读标签持有布局、缩放与位图缓存。容器尺寸连续变化时暂存位图，静默后批量提交。
 * 位图与文本层在按目标比例重建前通过 transform 对齐页面尺寸。
 */

import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PdfRenderResult } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { createStore } from 'zustand/vanilla'

/**
 * @description 相邻纸张之间固定的 CSS 像素间距。
 */
export const PDF_PAGE_GAP = 12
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

export type PageLayout = ReturnType<typeof buildLayout>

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
  /** 横向页面垂直居中的可用高度。 */
  containerH: number
  /** 容器尺寸仍在结算，首屏保持加载状态。 */
  layoutPending: boolean
  /** settled scale */
  scale: number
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
  gutterPages?: ReadonlySet<number>
  /** 限制预览窗口的缓存和高倍缩放时的单页显存占用。 */
  rasterLimits?: { buffer: number, pixels: number, side: number }
  /** 滚轮缩放与宿主工具栏使用相同的范围。 */
  wheelScale?: { min: number, max: number }
  /** 纵向单栏的页间距和上下留白。 */
  spacing?: { gap: number, padding: number }
  /** 悬浮工具栏下方的首个可读位置。 */
  toolbarInset?: number
}

/**
 * @description 首次生成 PDF 布局时使用的阅读位置和缩放设置。
 */
interface InitialView {
  page: number
  ratioY?: number
  scale?: number
}

/**
 * @description 页面表面元素：引擎是这些元素 transform 与位图上屏的唯一写手。
 */
export interface PageSurfaceEls {
  canvas: HTMLCanvasElement
  textLayer: HTMLElement
}

/**
 * @description 原始尺寸只在换文档、补测或切换模式时累加。页间距和边距始终以 CSS 像素计。
 */
function buildLayout(mode: ViewMode, sizes: ViewportInputs['pageSizes'], initialScale: number, gutterPages?: ReadonlySet<number>, spacing?: ViewportInputs['spacing'], toolbarInset = 0) {
  const horizontal = mode === 'horizontal'
  const gap = mode === 'vertical'
    ? spacing?.gap ?? PDF_PAGE_GAP
    : PDF_PAGE_GAP
  const padding = mode === 'vertical'
    ? spacing?.padding ?? PADY
    : PADY
  const topPadding = Math.max(padding, toolbarInset)
  const step = mode === 'dual'
    ? 2
    : 1
  const count = sizes.length
  const groups: Array<{ pages: number[], start: number, fixed: number, height: number, width: number }> = []
  let length = 0
  let gutters = 0
  let maxWidth = 0
  let maxHeight = 0
  for (let i = 0; i < count; i += step) {
    const first = sizes[i]
    const second = step === 2
      ? sizes[i + 1]
      : undefined
    const height = Math.max(first.h, second?.h ?? 0)
    const width = first.w + (second?.w ?? 0)
    const pages = second
      ? [i + 1, i + 2]
      : [i + 1]
    const gutter = horizontal && gutterPages?.has(i + 1)
      ? ANN_GUTTER_WIDTH
      : 0
    groups.push({
      pages,
      start: length,
      fixed: gutters + gutter,
      height,
      width,
    })
    gutters += 2 * gutter
    length += horizontal ? width : height
    maxWidth = Math.max(maxWidth, width)
    maxHeight = Math.max(maxHeight, height)
  }

  const atScale = (scale: number) => {
    const offset = (i: number) => (horizontal ? PADX : topPadding) + groups[i].fixed + groups[i].start * scale + i * gap
    const index = (page: number) => Math.floor((page - 1) / step)
    const row = (page: number) => {
      const i = index(page)
      const group = groups[i]
      return {
        pages: group.pages,
        offset: offset(i),
        height: group.height * scale,
      }
    }
    const width = (page: number) => sizes[page - 1].w * scale
    const at = (point: number) => {
      let lo = 0
      let hi = groups.length
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1
        if (offset(mid) <= point)
          lo = mid
        else hi = mid
      }
      return lo
    }
    const range = (start: number, extent: number, extra = 0) => {
      const pages: number[] = []
      const end = Math.min(groups.length - 1, at(start + extent) + extra)
      for (let i = Math.max(0, at(start) - extra); i <= end; i++)
        pages.push(...groups[i].pages)
      return pages
    }
    const extent = length * scale + Math.max(0, groups.length - 1) * gap
    const pair = step === 2 && count > 1
    const widest = maxWidth * scale + (pair ? PDF_PAGE_GAP : 0)
    const frame = (w: number, h: number, gutter: number) => {
      const inset = horizontal
        ? 0
        : Math.max(0, gutter * (pair ? 2 : 1) - Math.max(0, (w - widest) / 2))
      const contentW = horizontal
        ? extent + gutters + 2 * PADX
        : Math.max(w, widest) + 2 * inset
      const contentH = (horizontal
        ? maxHeight * scale
        : extent) + topPadding + padding
      const position = (page: number) => {
        const i = index(page)
        if (horizontal) {
          return {
            left: offset(i),
            top: Math.max(topPadding, (h - sizes[page - 1].h * scale + topPadding - padding) / 2),
          }
        }
        const group = groups[i]
        const paired = group.pages.length === 2
        const paper = group.width * scale + (paired ? PDF_PAGE_GAP : 0)
        const center = Math.max(0, (w - paper) / 2)
        const shift = paired && paper <= w
          ? gutter
          : 0
        const right = page !== group.pages[0]
          ? width(page - 1) + PDF_PAGE_GAP + 2 * gutter
          : 0
        return {
          left: inset + center - shift + right,
          top: offset(i),
        }
      }
      return { inset, contentW, contentH, position }
    }
    return {
      count,
      scale,
      horizontal,
      row,
      width,
      frame,
      range,
      rowAt: (point: number) => row(at(point) * step + 1),
    }
  }
  return {
    ...atScale(initialScale),
    atScale,
  }
}

const EMPTY_LAYOUT = buildLayout('vertical', [], 1)

/**
 * @description 横向视图以目标页中心定位。
 */
function centeredScrollLeft(page: number, layout: PageLayout, clientW: number): number {
  return Math.max(0, layout.row(page).offset + layout.width(page) / 2 - clientW / 2)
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
    containerH: 0,
    layoutPending: false,
    scale: 1.2,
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
  private restoreLayout: PageLayout | null = null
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
  private pendingMeasuredScroll: { layout: PageLayout, insetDelta: number, page: number, ratio: number, mode: ViewMode } | null = null
  private scrollRaf = 0

  /**
   * @description 挂载 pages 容器：接手 ResizeObserver、滚动与滚轮监听；重复调用以最后一次为准。
   */
  setContainer(el: HTMLElement | null): void {
    if (this.el === el)
      return
    this.cancelZoom()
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
   * @description 更新文档侧输入，页尺寸变化时按当前缩放比例重建布局。
   * @param inputs 文档尺寸、客户端与批注显示选项。
   * @param initialView 首次布局的阅读位置和缩放设置。
   * @remarks StrictMode 重跑 effect 时允许同一实例重新接收文档输入。
   */
  setInputs(inputs: ViewportInputs, initialView?: InitialView): void {
    // 工具栏与搜索框改变首行上边距时，抵消锚点恢复带来的二次偏移。
    const insetDelta = Math.max(PADY, inputs.toolbarInset ?? 0) - Math.max(PADY, this.inputs.toolbarInset ?? 0)
    const prev = this.inputs.gutterPages
    const guttersChanged = this.store.getState().layout.horizontal && prev !== inputs.gutterPages
      && (prev?.size !== inputs.gutterPages?.size || Array.from(prev ?? []).some(page => !inputs.gutterPages?.has(page)))
    const sizesChanged = inputs.pageSizes !== this.inputs.pageSizes || guttersChanged
      || inputs.toolbarInset !== this.inputs.toolbarInset
      || inputs.spacing?.gap !== this.inputs.spacing?.gap || inputs.spacing?.padding !== this.inputs.spacing?.padding
    const documentChanged = inputs.client !== this.inputs.client
    if (documentChanged || initialView)
      this.cancelZoom()
    this.inputs = inputs
    if (!sizesChanged && !initialView && !documentChanged) {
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
    if (initialView) {
      const s = this.store.getState()
      const page = Math.max(1, Math.min(initialView.page, inputs.pageCount))
      this.pageRef = page
      this.anchor = { page, ratio: initialView.ratioY ?? 0 }
      const containerW = this.el?.clientWidth ?? s.containerW
      const scale = initialView.scale ?? s.scale
      this.store.setState({
        page,
        scale,
        containerW,
        containerH: this.el?.clientHeight ?? 0,
      })
      this.relayout()
      return
    }
    const retained = sizesChanged && !documentChanged
      ? this.captureMeasuredScroll()
      : null
    this.relayout(!retained)
    this.pendingMeasuredScroll = retained && { ...retained, insetDelta, layout: this.store.getState().layout }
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
    if (retained.page > layout.count)
      return
    if (retained.mode === 'horizontal') {
      el.scrollLeft = layout.row(retained.page).offset + retained.ratio * layout.width(retained.page)
    }
    else {
      const row = layout.row(retained.page)
      if (row)
        el.scrollTop = row.offset + retained.ratio * row.height - retained.insetDelta
    }
  }

  /**
   * @description 记录尺寸补齐前的可见页以及视口相对页边缘的位置。
   */
  private captureMeasuredScroll(): { page: number, ratio: number, mode: ViewMode } | null {
    const el = this.el
    const { layout, viewMode } = this.store.getState()
    if (!el || !layout.count)
      return null
    if (viewMode === 'horizontal') {
      return {
        page: this.pageRef,
        ratio: (el.scrollLeft - layout.row(this.pageRef).offset) / Math.max(1, layout.width(this.pageRef)),
        mode: viewMode,
      }
    }
    const row = layout.rowAt(el.scrollTop)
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
    const cur = this.zoom?.target ?? this.store.getState().scale
    this.cancelZoom()
    const raw = typeof action === 'function'
      ? action(cur)
      : action
    const next = Math.max(SCALE_MIN, Math.min(SCALE_MAX, +raw.toFixed(3)))
    if (next === this.store.getState().scale)
      return
    this.commitScale(next)
  }

  /**
   * @description 按实时容器宽度和批注栏占用缩放当前页面布局。
   * @param inset 页面左右每侧的额外留白，单位为像素。
   */
  fitWidth(inset: number): void {
    const next = this.fitScaleFor('width', inset)
    if (next !== null)
      this.setScale(next)
  }

  /**
   * @description 按实时容器高度缩放当前页面。
   */
  fitHeight(): void {
    const next = this.fitScaleFor('height')
    if (next !== null)
      this.setScale(next)
  }

  /**
   * @description 切换视图形态，进入横向滚动时按当前可用高度缩放一次。
   */
  setViewMode(mode: ViewMode): void {
    this.cancelZoom()
    const s = this.store.getState()
    if (s.viewMode === mode)
      return
    if (mode !== 'vertical')
      this.anchor = { page: this.pageRef, ratio: 0 }
    this.store.setState({ viewMode: mode })
    if (mode === 'horizontal') {
      const next = this.fitScaleFor('height')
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
    this.goToPos(n, 0, this.inputs.toolbarInset || PADY, behavior)
  }

  /**
   * @description 跳转到指定页的页内纵向比例位置（ratioY: 0=页顶 1=页底）；横向模式整页可见，落页居中即可。
   * @param target 目标页码。
   * @param ratioY 页内纵向比例，0 为页顶，1 为页底。
   * @param verticalOffset 纵向模式下目标位置到视口顶部的留白。
   * @param behavior 首次定位使用 instant，手动导航默认平滑滚动。
   */
  goToPos(target: number, ratioY: number, verticalOffset = 80, behavior: ScrollBehavior = 'smooth'): void {
    this.cancelZoom()
    this.restoreLayout = null
    const el = this.el
    const t = Math.min(Math.max(1, target), this.inputs.pageCount || 1)
    this.anchor = { page: t, ratio: ratioY }
    this.setPageValue(t)
    if (!el)
      return
    const { layout } = this.store.getState()
    if (!layout.count)
      return
    const suppressMs = behavior === 'smooth'
      ? 700
      : LAYOUT_SUPPRESS_MS
    this.suppressScrollUntil = Date.now() + suppressMs
    if (this.store.getState().viewMode === 'horizontal') {
      el.scrollTo({
        left: centeredScrollLeft(t, layout, el.clientWidth),
        behavior,
      })
    }
    else {
      const row = layout.row(t)
      const rowH = row.height || 1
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
    if (!el || !layout.count)
      return null
    if (viewMode === 'horizontal')
      return { page: this.pageRef, ratioY: 0 }

    const top = el.scrollTop
    const row = layout.rowAt(top)

    return {
      page: row.pages[0],
      ratioY: Math.max(0, Math.min(1, (top - row.offset) / Math.max(1, row.height))),
    }
  }

  /**
   * @description 注册页面表面：引擎接管其 transform 与位图上屏；已有位图时立即重上屏（页重进虚拟化窗口免重渲染）。
   */
  registerSurface(page: number, els: PageSurfaceEls): void {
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
    this.cancelZoom()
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
  private fitScaleFor(axis: 'width' | 'height', inset = 0): number | null {
    const { pageSizes, annotationsVisible } = this.inputs
    const base = pageSizes[this.pageRef - 1]
    const el = this.el
    if (!base || !el || !el.clientWidth)
      return null
    const clampS = (v: number) => Math.max(SCALE_MIN, Math.min(SCALE_MAX, +v.toFixed(3)))
    if (axis === 'height') {
      // 使用不受水平滚动条显隐影响的高度。
      const ch = el.getBoundingClientRect().height
      return clampS((ch - 56 - Math.max(0, (this.inputs.toolbarInset ?? 0) - PADY)) / base.h)
    }
    const availableWidth = el.clientWidth - 2 * inset
    // 批注 gutter 预留：批注可见即按固定宽预留，单栏每页左右各一条（2g）；双栏两页各左右两条（4g）——
    // 预留必须按「有批注页渲染出的 gutter 总宽」算，少预留会让行溢出出现横向滚动
    let g = 0
    if (annotationsVisible) {
      // 守卫：容器放不下「最小可读页 + 两侧 gutter」时不预留，页面保持可读宽度，溢出交横向滚动
      const MIN_PAGE = 520
      if (availableWidth - 2 * ANN_GUTTER_WIDTH >= MIN_PAGE)
        g = ANN_GUTTER_WIDTH
    }
    const { viewMode, layout } = this.store.getState()
    if (viewMode === 'dual') {
      const row = layout.count
        ? layout.row(this.pageRef)
        : null
      if (row?.pages.length === 2) {
        const [left, right] = row.pages
        const width = pageSizes[left - 1].w + pageSizes[right - 1].w
        return clampS((availableWidth - PDF_PAGE_GAP - 4 * g) / Math.max(1, width))
      }
    }
    return clampS((availableWidth - 2 * g) / base.w)
  }

  /**
   * @description 按当前 settled 状态重建布局并提交：anchor 恢复滚动位置 + 虚拟化重算 + 栅格排程。
   */
  private relayout(restoreScroll = true): void {
    const s = this.store.getState()
    const layout = buildLayout(s.viewMode, this.inputs.pageSizes, s.scale, this.inputs.gutterPages, this.inputs.spacing, this.inputs.toolbarInset)
    this.restoreLayout = restoreScroll && s.layout.count
      ? layout
      : null
    this.store.setState({ layout })
    this.recomputeVirtualization()
    this.scheduleRasters()
  }

  /**
   * @description 提交缩放与布局，取消过期栅格后重新安排首绘，并按缩放方向延迟对齐已有位图。
   */
  private commitScale(next: number): void {
    const s = this.store.getState()
    const prev = s.scale
    const layout = s.layout.horizontal === (s.viewMode === 'horizontal')
      ? {
          ...s.layout.atScale(next),
          atScale: s.layout.atScale,
        }
      : buildLayout(s.viewMode, this.inputs.pageSizes, next, this.inputs.gutterPages, this.inputs.spacing, this.inputs.toolbarInset)
    this.restoreLayout = this.pendingZoom ? null : layout
    this.store.setState({ scale: next, layout })
    this.recomputeVirtualization()
    this.cancelStaleRasters()
    this.applySurfaceTransforms()
    this.scheduleRasters()
    this.scheduleAlign(next > prev
      ? RASTER_DEBOUNCE_MS
      : IDLE_ALIGN_QUIET_MS)
  }

  /**
   * @description 等虚拟容器尺寸生效后恢复位置，避免旧滚动范围截断新坐标。
   */
  private restoreScrollForLayout(): void {
    const el = this.el
    const layout = this.store.getState().layout
    if (!el || !layout.count)
      return
    const page = Math.min(Math.max(1, this.pageRef), layout.count)
    this.suppressScrollUntil = Date.now() + LAYOUT_SUPPRESS_MS
    if (this.store.getState().viewMode === 'horizontal') {
      el.scrollLeft = centeredScrollLeft(page, layout, el.clientWidth)
    }
    else {
      const row = layout.row(page)
      const target = row.offset + this.anchor.ratio * row.height
      el.scrollTop = Math.max(0, target - (this.anchor.ratio === 0
        ? this.inputs.toolbarInset ?? 0
        : 0))
    }
  }

  // ---------- 内部：虚拟化 ----------

  /**
   * @description 虚拟化窗口重算：可见页集合 ∪ 最近渲染页，按离当前页远近保留 BUFFER 页。
   */
  private recomputeVirtualization(preview: number[] = []): void {
    const s = this.store.getState()
    const n = this.inputs.pageSizes.length
    if (!n)
      return
    const { layout } = s
    if (!layout.count)
      return
    const el = this.el
    const start = layout.horizontal
      ? this.pendingZoom?.left ?? el?.scrollLeft
      : this.pendingZoom?.top ?? el?.scrollTop
    const size = layout.horizontal ? el?.clientWidth : el?.clientHeight
    const visible = layout.range(start ?? 0, size ?? 0, 1)
    const required = new Set([
      ...visible,
      ...preview,
      ...this.openingPages.filter(p => p >= 1 && p <= n),
      ...layout.row(Math.min(n, Math.max(1, s.page))).pages,
    ])
    const prev = s.renderPages.filter(p => p >= 1 && p <= n)
    for (const p of prev.sort((a, b) => Math.abs(a - s.page) - Math.abs(b - s.page))) {
      if (required.size >= (this.inputs.rasterLimits?.buffer ?? BUFFER))
        break
      required.add(p)
    }
    const next = [...required].sort((a, b) => a - b)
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
      if (!keep.has(p)) {
        bitmaps[p].bitmap?.close()
        delete bitmaps[p]
        dropped = true
      }
    }
    if (dropped)
      this.store.setState({ bitmaps })
    if (!this.pendingZoom)
      this.scheduleRasters()
  }

  // ---------- 内部：测量扰动与两相位结算 ----------

  /**
   * @description 容器尺寸变化时暂存栅格结果，静默后提交容器尺寸与位图。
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
    if (this.settleTimer)
      window.clearTimeout(this.settleTimer)
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0
      this.settle()
    }, SETTLE_QUIET_MS)
  }

  /**
   * @description 离散布局切换后立即采用最终视口，避免按旧宽度缩放和排队重绘。
   */
  syncContainerSize(): void {
    if (!this.el)
      return
    this.onResize()
    if (this.settleTimer) {
      window.clearTimeout(this.settleTimer)
      this.settleTimer = 0
      this.settle()
    }
  }

  /**
   * @description 批量提交暂存栅格与容器宽度，结束尺寸结算。
   */
  private settle(): void {
    this.phase = 'settled'
    this.commitStaged()
    this.store.setState({ containerW: this.lastW, containerH: this.lastH, layoutPending: false })
    this.recomputeVirtualization()
  }

  /**
   * @description 批量上屏尺寸结算期间暂存的栅格结果，丢弃过期比例的位图。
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
   * @description settled 桥接：位图按位图档位（k = settledScale / drawnScale）、文本层按构建档位。
   *  （k = settledScale / 构建档位）缩放填满新尺寸 wrap，各自对齐重栅格完成后收敛为 1。
   */
  private applySurfaceTransforms(): void {
    const s = this.store.getState()
    for (const [page, els] of this.surfaces) {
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
      if (this.zoom || this.pendingZoom)
        return
      this.recomputeVirtualization()
      if (Date.now() < this.suppressScrollUntil)
        return
      this.computeCur()
    })
  }

  readonly previewScale = createStore<number | null>(() => null)
  private zoom: { page: number, x: number, y: number, u: number, v: number, target: number } | null = null
  private zoomFrame = 0
  private zoomTimer = 0
  private gutter = 0
  private pendingZoom: { left: number, top: number } | null = null

  private clearPreview(): void {
    this.el?.querySelectorAll<HTMLElement>('[data-pdf-slot]').forEach((slot) => {
      slot.style.transform = ''
    })
    this.previewScale.setState(null)
  }

  private cancelZoom(): void {
    if (!this.zoom && !this.pendingZoom)
      return
    cancelAnimationFrame(this.zoomFrame)
    window.clearTimeout(this.zoomTimer)
    this.zoomFrame = 0
    this.zoom = null
    this.pendingZoom = null
    this.clearPreview()
  }

  /**
   * @description 页面槽位挂载后同步预览，或在新文档尺寸生效后一次性恢复指针锚点。
   */
  syncPageSlots(layout: PageLayout, gutter: number): void {
    const el = this.el
    if (!el || this.store.getState().layout !== layout)
      return
    this.gutter = gutter
    if (this.restoreLayout === layout) {
      this.restoreLayout = null
      this.restoreScrollForLayout()
    }
    if (this.pendingZoom) {
      const { left, top } = this.pendingZoom
      this.pendingZoom = null
      this.clearPreview()
      el.scrollLeft = left
      el.scrollTop = top
      this.computeCur()
    }
    else if (this.zoom) {
      this.paintZoom()
      return
    }
    this.recomputeVirtualization()
  }

  private projectZoom() {
    const el = this.el
    const z = this.zoom
    const { layout, containerW, containerH } = this.store.getState()
    if (!z || !el || z.page > layout.count)
      return
    const target = layout.atScale(z.target)
    const frame = target.frame(containerW, containerH, this.gutter)
    const pos = frame.position(z.page)
    const left = Math.max(0, Math.min(frame.contentW - el.clientWidth, pos.left + z.u * z.target - z.x))
    const top = Math.max(0, Math.min(frame.contentH - el.clientHeight, pos.top + z.v * z.target - z.y))
    return { frame, left, top, target }
  }

  private paintZoom = (): void => {
    const el = this.el
    const projection = this.projectZoom()
    if (!el || !projection)
      return
    const { frame, left, top, target } = projection
    const { layout, containerW, containerH } = this.store.getState()
    const base = layout.frame(containerW, containerH, this.gutter)
    const dx = el.scrollLeft - left
    const dy = el.scrollTop - top
    const k = target.scale / layout.scale
    const pages = target.horizontal
      ? target.range(left, el.clientWidth, 1)
      : target.range(top, el.clientHeight, 1)
    this.recomputeVirtualization(pages)
    el.querySelectorAll<HTMLElement>('[data-pdf-slot]').forEach((slot) => {
      const page = Number(slot.dataset.pdfSlot)
      if (page > layout.count)
        return
      const from = base.position(page)
      const to = frame.position(page)
      slot.style.transform = `translate(${to.left - from.left + dx}px,${to.top - from.top + dy}px) scale(${k})`
    })
    this.previewScale.setState(target.scale)
  }

  private finishZoom = (): void => {
    cancelAnimationFrame(this.zoomFrame)
    this.zoomFrame = 0
    const projection = this.projectZoom()
    if (!projection || projection.target.scale === this.store.getState().scale) {
      this.cancelZoom()
      this.scheduleRasters()
      return
    }
    this.zoom = null
    this.pendingZoom = { left: projection.left, top: projection.top }
    this.commitScale(projection.target.scale)
  }

  private onWheel = (e: WheelEvent): void => {
    if (e.ctrlKey) {
      e.preventDefault()
      const el = this.el
      const { layout, containerW, containerH } = this.store.getState()
      if (!el || !layout.count || !e.deltaY || this.pendingZoom)
        return
      if (!this.zoom) {
        const rect = el.getBoundingClientRect()
        const x = e.clientX - rect.left
        const y = e.clientY - rect.top
        const px = x + el.scrollLeft
        const py = y + el.scrollTop
        const frame = layout.frame(containerW, containerH, this.gutter)
        const pages = layout.rowAt(layout.horizontal ? px : py).pages
        const page = pages[1] && px >= frame.position(pages[1]).left
          ? pages[1]
          : pages[0]
        const pos = frame.position(page)
        this.zoom = {
          page,
          x,
          y,
          u: (px - pos.left) / layout.scale,
          v: (py - pos.top) / layout.scale,
          target: layout.scale,
        }
      }
      // 行滚轮约三行一格，像素滚轮约一百像素一格，保留触控板的小数增量。
      const unit = e.deltaMode === 1
        ? 100 / 3
        : e.deltaMode === 2
          ? 100
          : 1
      const delta = Math.max(-100, Math.min(100, e.deltaY * unit))
      const limits = this.inputs.wheelScale
      this.zoom.target = Math.max(limits?.min ?? SCALE_MIN, Math.min(limits?.max ?? SCALE_MAX, this.zoom.target * 1.1 ** (-delta / 100)))
      if (!this.zoomFrame) {
        this.zoomFrame = requestAnimationFrame(() => {
          this.zoomFrame = 0
          this.paintZoom()
        })
      }
      window.clearTimeout(this.zoomTimer)
      this.zoomTimer = window.setTimeout(this.finishZoom, 120)
      return
    }
    if (this.zoom)
      this.finishZoom()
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
    const { layout } = this.store.getState()
    if (!layout.count)
      return
    const point = layout.horizontal
      ? el.scrollLeft + el.clientWidth / 2
      : el.scrollTop + Math.min(el.clientHeight * 0.35, 220)
    const row = layout.rowAt(point)
    const cur = row.pages[0]
    this.anchor = {
      page: cur,
      ratio: layout.horizontal
        ? 0
        : Math.max(0, Math.min(1, (el.scrollTop - row.offset) / (row.height || 1))),
    }
    if (cur !== this.pageRef)
      this.setPageValue(cur)
  }

  /**
   * @description 提交当前页并更新虚拟化窗口与栅格排程。
   */
  private setPageValue(np: number): void {
    if (np === this.pageRef)
      return
    this.pageRef = np
    this.store.setState({ page: np })
    this.recomputeVirtualization()
    this.scheduleRasters()
  }

  // ---------- 内部：栅格调度与位图 ----------

  private dpr(page: number, scale: number): number {
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const limits = this.inputs.rasterLimits
    if (!limits)
      return ratio
    const { w, h } = this.inputs.pageSizes[page - 1]
    return Math.min(ratio, Math.sqrt(limits.pixels / (w * h)) / scale, limits.side / (Math.max(w, h) * scale))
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
    if (!s.renderPages.includes(page) || (this.zoom && s.bitmaps[page]?.bitmap))
      return
    const client = this.inputs.client
    if (!client)
      return
    const scale = s.scale
    const epoch = this.docEpoch
    this.inFlight.set(page, scale)
    client
      .render(page, scale, this.dpr(page, scale), `page:${page}`)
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
        if (!this.el || scale !== current.scale || !current.renderPages.includes(page)) {
          res.bitmap.close()
          return
        }
        if (this.phase === 'interactive') {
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
        const current = this.store.getState()
        if (!this.el || scale !== current.scale || !current.renderPages.includes(page))
          return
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
