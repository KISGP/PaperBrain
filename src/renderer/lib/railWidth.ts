import { usedRootFontSize } from '@renderer/lib/rootFontSize'
import { normalizeRailWidth } from '@shared/lib/settingsMeta'

/** 侧栏收起宽度，单位为 rem。 */
export const RAIL_WIDTH_COLLAPSED = 3

/**
 * @description 将 rem 值换算为实际生效根字号下的像素值（不夹取）。
 * @param value 以 rem 为单位的数值。
 * @returns 像素值。
 * @remarks 基点取探针实测的使用值根字号（含系统文字缩放），与 CSS rem 解析一致；
 * getComputedStyle(html).fontSize 不含缩放，不得用作换算基点。
 */
export function remToPx(value: number): number {
  return value * usedRootFontSize()
}

/**
 * @description 将拖拽后的像素宽度换算为侧栏展开宽度。
 * @param px 像素宽度。
 * @returns 规范化宽度，单位为 rem。
 */
export function pxToRailWidth(px: number): number {
  return normalizeRailWidth(px / usedRootFontSize())
}
