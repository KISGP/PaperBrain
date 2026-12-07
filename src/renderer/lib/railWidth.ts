import { usedRootFontSize } from '@renderer/lib/rootFontSize'

/**
 * @description Rail 展开宽度的最小值（rem），拖拽时不得窄于该值。
 */
export const RAIL_WIDTH_MIN = '12.5rem'

/**
 * @description Rail 展开宽度的最大值（rem），拖拽时不得宽于该值。
 */
export const RAIL_WIDTH_MAX = '36rem'

/**
 * @description Rail 收起态宽度（rem），与图标列和导航内边距对齐。
 */
export const RAIL_WIDTH_COLLAPSED = '3rem'

const MIN_REM = 12.5
const MAX_REM = 36

/**
 * @description 将设置中的 rail 宽度解析为规范化的 rem 字符串。
 * @param value 支持数字或带 `rem` 的字符串。
 * @returns 夹取到 12.5–36rem，非法值回退默认宽度。
 */
export function readRailWidth(value: unknown): string {
  let rem = MIN_REM
  if (typeof value === 'number' && Number.isFinite(value)) {
    rem = value
  }
  else if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(?:rem\s*)?$/.exec(value)
    if (match)
      rem = Number(match[1])
  }
  const clamped = Math.min(MAX_REM, Math.max(MIN_REM, rem))
  return `${Number(clamped.toFixed(2))}rem`
}

/**
 * @description 将 rem 值换算为实际生效根字号下的像素值（不夹取）。
 * @param value 带 `rem` 的字符串。
 * @returns 像素值。
 * @remarks 基点取探针实测的使用值根字号（含系统文字缩放），与 CSS rem 解析一致；
 * getComputedStyle(html).fontSize 不含缩放，不得用作换算基点。
 */
export function remToPx(value: string): number {
  return Number.parseFloat(value) * usedRootFontSize()
}

/**
 * @description 将 rail 宽度换算为实际生效根字号下的像素值。
 * @param value 支持夹取范围的 rem 宽度字符串。
 * @returns 像素值。
 */
export function railWidthToPx(value: string): number {
  return remToPx(readRailWidth(value))
}

/**
 * @description 将像素宽度换算并夹取为 rail 宽度字符串（12.5–36rem）。
 * @param px 像素宽度。
 * @returns 规范化 rem 字符串。
 */
export function pxToRailWidth(px: number): string {
  return readRailWidth(px / usedRootFontSize())
}
