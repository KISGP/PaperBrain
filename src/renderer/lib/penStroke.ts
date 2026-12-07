/**
 * @description 画笔笔迹工具层：设置持久化（localStorage）、笔型快照、轮廓生成（perfect-freehand getStroke → SVG path）与点距命中。
 * 坐标约定：存储/命中的几何均为归一化页坐标（x,y 各除以页宽/页高），线宽归一化到页宽；
 * 渲染时按当前页面尺寸换算为像素。消费方 = HighlightLayer（落库渲染）、PenLayer（实时轨迹）、LaserPointer（轮廓序列化）。
 */

import { type Annotation, type PenStrokeOptions } from '@shared/types'
import { getStroke } from 'perfect-freehand'

/**
 * @description 笔宽换算基准页宽（px）：归一化笔宽 × 该值 = 100% 缩放下的像素笔宽，滑条范围与预览同源。
 */
export const PEN_REF_PAGE_WIDTH = 800

/**
 * @description 笔宽滑条范围（100% 缩放下的像素值）：0~100 → 1~12px 线性映射。
 */
export const PEN_WIDTH_MIN_PX = 1
export const PEN_WIDTH_MAX_PX = 12

/**
 * @description 滑条值（0~1）→ 归一化笔宽。
 */
export function penWidthFromSlider(v: number): number {
  return (PEN_WIDTH_MIN_PX + (PEN_WIDTH_MAX_PX - PEN_WIDTH_MIN_PX) * Math.max(0, Math.min(1, v))) / PEN_REF_PAGE_WIDTH
}

/**
 * @description 归一化笔宽 → 滑条值（0~1）；越界值钳制到范围内。
 */
export function penWidthToSlider(w: number): number {
  const px = w * PEN_REF_PAGE_WIDTH
  return Math.max(0, Math.min(1, (px - PEN_WIDTH_MIN_PX) / (PEN_WIDTH_MAX_PX - PEN_WIDTH_MIN_PX)))
}

/**
 * @description 笔宽缺省值（页宽归一化，= 4px @ 800px 基准页宽）；旧数据/缺省回落用。
 */
export const DEFAULT_PEN_WIDTH = 4 / PEN_REF_PAGE_WIDTH

/**
 * @description 画笔设置（工具栏面板可调，localStorage 持久化，跟随设备）。
 */
export interface PenSettings {
  /** 当前笔色（画笔独立记忆，不与高亮共用） */
  color: string
  /** 当前笔宽（页宽归一化；滑条连续取值） */
  width: number
  /** 粗细变化幅度 0~1（0=恒宽；压力来源落笔时按设备自动推导，不在设置内） */
  thinning: number
  /** 轮廓圆化 0~1 */
  smoothing: number
  /** 输入平滑（跟手度）0~1 */
  streamline: number
  /** 起收渐尖段长（×笔宽倍数，0=不收尖） */
  taper: number
}

/**
 * @description 画笔默认设置：恒宽 + 均衡平滑，笔色默认红（明暗页主题下均可见）。
 */
export const DEFAULT_PEN_SETTINGS: PenSettings = {
  color: '#eb5757',
  width: DEFAULT_PEN_WIDTH,
  thinning: 0,
  smoothing: 0.5,
  streamline: 0.5,
  taper: 0,
}

/**
 * @description 笔型快照缺省值：恒宽（旧数据/缺省回落用）。
 */
export const DEFAULT_PEN_STROKE: PenStrokeOptions = {
  thinning: 0,
  simulatePressure: true,
  smoothing: 0.5,
  streamline: 0.5,
  taper: 0,
}

const PEN_LS_KEY = 'pb:pen'

/**
 * @description 从 localStorage 读画笔设置；缺失/损坏项逐键回落默认（存储内容按不可信输入处理）。
 */
export function loadPenSettings(): PenSettings {
  const merged: PenSettings = { ...DEFAULT_PEN_SETTINGS }
  try {
    const raw = localStorage.getItem(PEN_LS_KEY)
    if (!raw)
      return merged
    const o = JSON.parse(raw) as Record<string, unknown>
    if (typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color))
      merged.color = o.color
    if (typeof o.width === 'number' && o.width > 0 && o.width <= 0.05)
      merged.width = o.width
    for (const k of [
      'thinning',
      'smoothing',
      'streamline',
      'taper',
    ] as const) {
      if (typeof o[k] === 'number' && o[k] >= 0 && o[k] <= 1)
        merged[k] = o[k]
    }
  }
  catch {
    /* 解析失败回落默认 */
  }
  return merged
}

/**
 * @description 写画笔设置到 localStorage（静默失败：存储不可用时设置退化为会话内记忆）。
 */
export function savePenSettings(s: PenSettings): void {
  try {
    localStorage.setItem(PEN_LS_KEY, JSON.stringify(s))
  }
  catch {
    /* ignore */
  }
}

/**
 * @description 设置取笔型快照；simulatePressure 由落笔时的设备推导给出（鼠标/触屏=速度模拟，手写笔=笔尖压力）。
 */
export function penOptionsOf(s: PenSettings, simulatePressure: boolean): PenStrokeOptions {
  return {
    thinning: s.thinning,
    simulatePressure,
    smoothing: s.smoothing,
    streamline: s.streamline,
    taper: s.taper,
  }
}

/**
 * @description 笔型参数 → perfect-freehand 选项（taper 0~1 映射为最长 3 倍笔宽的渐尖段；
 *  压感幅度 0 时压力来源不生效，恒宽）。
 */
function pfOptions(sizePx: number, o: PenStrokeOptions, finished: boolean) {
  const taperLen = o.taper > 0
    ? o.taper * 3 * sizePx
    : 0
  return {
    size: sizePx,
    thinning: o.thinning,
    smoothing: o.smoothing,
    streamline: o.streamline,
    simulatePressure: o.simulatePressure && o.thinning > 0,
    start: taperLen > 0
      ? { taper: taperLen }
      : undefined,
    end: taperLen > 0
      ? { taper: taperLen }
      : undefined,
    last: finished,
  }
}

/**
 * @description 像素点列 + 像素笔宽 → 闭合填充轮廓的 SVG path d 串（同快照同点列必得同轮廓）。
 * @param points 笔迹点列（页面像素坐标 [x, y]，笔尖压力模式下第三位为压力 0~1；缺省按 0.5）。
 * @param sizePx 笔宽像素值（直径）。
 * @param o 笔型参数快照。
 * @param finished 是否收笔（收笔后末点原样参与轮廓，端帽更贴合落笔终点）。
 * @returns path d 串；点数不足以成面时返回空串。
 */
export function strokeD(points: number[][], sizePx: number, o: PenStrokeOptions, finished: boolean): string {
  if (points.length === 0 || sizePx <= 0)
    return ''
  const pts = points.map(p => (p.length > 2
    ? [p[0], p[1], p[2]]
    : [p[0], p[1], 0.5]))
  return getSvgPathFromStroke(getStroke(pts, pfOptions(sizePx, o, finished)))
}

/**
 * @description 归一化单笔点列按页面尺寸回投后生成填充轮廓（落库/实时渲染统一入口）。
 */
export function inkStrokeD(
  stroke: number[][],
  widthNorm: number,
  sw: number,
  sh: number,
  o: PenStrokeOptions,
  finished: boolean,
): string {
  const sizePx = widthNorm * sw
  if (stroke.length === 0 || sizePx <= 0)
    return ''
  return strokeD(
    stroke.map(p => (p.length > 2
      ? [p[0] * sw, p[1] * sh, p[2]]
      : [p[0] * sw, p[1] * sh])),
    sizePx,
    o,
    finished,
  )
}

/**
 * @description ink 批注点距命中：指针像素点到该页各笔画线段的距离 ≤ 半笔宽 + 边距 判命中。
 * @remarks 不用包围盒判定（大笔画包围盒会吞掉大面积空白导致误命中）；压力维度不参与。
 */
export function inkHitAt(
  a: Annotation,
  pageNumber: number,
  px: number,
  py: number,
  sw: number,
  sh: number,
): boolean {
  for (const s of a.segments ?? []) {
    if (s.page !== pageNumber || !s.points?.length)
      continue
    const strokeHalf = ((s.width ?? DEFAULT_PEN_WIDTH) * sw) / 2
    // 命中边距随笔宽钳制:小笔宽低倍缩放下固定 6px 会误吞相邻笔画,上限不超过半宽
    const half = strokeHalf + Math.min(6, strokeHalf)
    for (const stroke of s.points) {
      let prev: [number, number] | null = null
      for (const p of stroke) {
        const cx = p[0] * sw
        const cy = p[1] * sh
        if (prev && distToSegment(px, py, prev[0], prev[1], cx, cy) <= half)
          return true
        prev = [cx, cy]
      }
      if (!prev)
        continue
      // 单点笔画（点击成点）：点距判定
      if (stroke.length === 1) {
        const dx = px - prev[0]
        const dy = py - prev[1]
        if (dx * dx + dy * dy <= half * half)
          return true
      }
    }
  }
  return false
}

/**
 * @description 点到线段的最短距离（px）。
 */
function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  if (len2 === 0)
    return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

// 轮廓点集 → 平滑闭合 SVG path（中点二次贝塞尔），供激光笔与画笔共用。
/**
 * @description 轮廓点集序列化为平滑闭合的 SVG path d 串（中点二次贝塞尔）。
 * @param points 轮廓点集（仅取前两维）。
 * @param closed 闭合路径（轮廓恒为闭合多边形）。
 * @returns SVG path d 串；点数不足以成面时返回空串。
 */
export function getSvgPathFromStroke(
  points: Array<[number, number] | number[]>,
  closed = true,
): string {
  const len = points.length
  if (len < 4) {
    return ''
  }
  let a = points[0]
  let b = points[1]
  const c = points[2]
  let result = `M${a[0].toFixed(2)},${a[1].toFixed(2)} Q${b[0].toFixed(2)},${b[1].toFixed(2)} ${((b[0] + c[0]) / 2).toFixed(2)},${((b[1] + c[1]) / 2).toFixed(2)} T`
  for (let i = 2, max = len - 1; i < max; i++) {
    a = points[i]!
    b = points[i + 1]!
    result += `${((a[0] + b[0]) / 2).toFixed(2)},${((a[1] + b[1]) / 2).toFixed(2)} `
  }
  if (closed) {
    result += 'Z'
  }
  return result
}
