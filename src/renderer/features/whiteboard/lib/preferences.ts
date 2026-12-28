import { logger } from '@renderer/lib/logger'
import { type Viewport } from '@xyflow/react'
import { MAX_ZOOM, MIN_ZOOM } from './constants'
import { asRecord } from './guards'

/**
 * @description 读取保存的视口并校验坐标与缩放范围。
 */
export function getStoredViewport(key: string): Viewport | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    const viewport = asRecord(value)
    if (
      viewport
      && Number.isFinite(viewport.x)
      && Number.isFinite(viewport.y)
      && Number.isFinite(viewport.zoom)
      && Number(viewport.zoom) >= MIN_ZOOM
      && Number(viewport.zoom) <= MAX_ZOOM
    ) {
      return {
        x: Number(viewport.x),
        y: Number(viewport.y),
        zoom: Number(viewport.zoom),
      }
    }
  }
  catch (error) {
    logger().warn('[canvas] 无法恢复画布视口', error)
  }
  return null
}

/**
 * @description 读取布尔偏好，缺失时采用指定默认值。
 */
export function readBooleanPreference(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key)
    return value === null
      ? fallback
      : value === 'true'
  }
  catch (error) {
    logger().warn('[canvas] 无法读取白板吸附设置', error)
    return fallback
  }
}

/**
 * @description 保存白板布尔偏好并记录写入失败。
 */
export function writeBooleanPreference(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value))
  }
  catch (error) {
    logger().warn('[canvas] 无法保存白板吸附设置', error)
  }
}

/**
 * @description 只接受当前选项列表中仍然有效的偏好值。
 */
export function readEnumPreference<T extends string>(key: string, values: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return values.includes(value as T)
      ? value as T
      : fallback
  }
  catch (error) {
    logger().warn('[canvas] 无法读取白板显示设置', error)
    return fallback
  }
}

/**
 * @description 保存白板选项并记录写入失败。
 */
export function writeEnumPreference<T extends string>(key: string, value: T): void {
  try {
    localStorage.setItem(key, value)
  }
  catch (error) {
    logger().warn('[canvas] 无法保存白板显示设置', error)
  }
}
