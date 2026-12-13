/**
 * @description Markdown 图片粘贴模式的渲染层单点：一次配置读取 + 一条设置事件订阅，供所有编辑器实例共享。
 */

import { logger } from '@renderer/lib/logger'
import { DEFAULT_MD_IMAGE_PASTE_MODE, normalizeMdImagePasteMode } from '@shared/lib/markdownImages'
import { type MdImagePasteMode } from '@shared/types'
import { useSyncExternalStore } from 'react'

let current: MdImagePasteMode = DEFAULT_MD_IMAGE_PASTE_MODE
let started = false
const listeners = new Set<() => void>()

/**
 * @description 通知所有订阅者模式已变化。
 * @param next 新模式。
 */
function publish(next: MdImagePasteMode): void {
  if (next === current)
    return
  current = next
  for (const listener of listeners)
    listener()
}

/**
 * @description 启动首次配置读取与设置事件订阅；模块生命周期内只执行一次。
 * @remarks 事件先到达时以事件值为准，后到的配置不再覆盖。
 */
function start(): void {
  if (started)
    return
  started = true
  let changed = false
  window.api.on('md-image-paste-mode-changed', ({ payload }) => {
    changed = true
    publish(payload.mode)
  })
  void window.api.getConfig().then((settings) => {
    if (!changed)
      publish(normalizeMdImagePasteMode(settings?.mdImagePasteMode))
  }).catch((error: unknown) => {
    logger().warn('[md-image-paste] 读取图片粘贴设置失败，使用 Base64', error)
  })
}

/**
 * @description 订阅粘贴模式变化。
 * @param listener 变化回调。
 * @returns 退订函数。
 */
function subscribe(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * @description 当前 Markdown 图片粘贴模式。
 * @returns 设置值；读取完成前为 Base64。
 */
export function useMdImagePasteMode(): MdImagePasteMode {
  return useSyncExternalStore(subscribe, () => current)
}
