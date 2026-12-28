import { type BorderStyle, type CanvasBackgroundStyle, type CanvasLineType, type CanvasSide } from '@renderer/features/whiteboard/types'
import { SIDE_NAMES } from './constants'

/**
 * @description 将非数组对象收窄为可读取字段的记录。
 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

/**
 * @description 校验连线端点所在的卡片边。
 */
export function isCanvasSide(value: unknown): value is CanvasSide {
  return typeof value === 'string' && SIDE_NAMES.includes(value as CanvasSide)
}

/**
 * @description 校验节点边框样式。
 */
export function isBorderStyle(value: unknown): value is BorderStyle {
  return value === 'none' || value === 'solid' || value === 'dashed'
}

/**
 * @description 校验画布背景选项。
 */
export function isCanvasBackgroundStyle(value: unknown): value is CanvasBackgroundStyle {
  return value === 'dots' || value === 'grid' || value === 'none'
}

/**
 * @description 校验连线绘制方式。
 */
export function isCanvasLineType(value: unknown): value is CanvasLineType {
  return value === 'curve' || value === 'straight' || value === 'orthogonal'
}
